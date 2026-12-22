"""Optional Linux user scopes for measuring only the fixture processes we start."""
import os
from pathlib import Path

SCOPE = ["systemd-run", "--user", "--scope", "--collect", "--quiet",
         "--property=MemoryAccounting=yes", "--"]


class Scope:
    def __init__(self, pid):
        path = Path(f"/proc/{pid}/cgroup").read_text().strip()
        assert path.startswith("0::/") and path.endswith(".scope")
        self.root = Path("/sys/fs/cgroup") / path[4:]
        assert self.root.name.startswith("run-")
        assert str(pid) in (self.root/"cgroup.procs").read_text().split()
        self.pss = {}
        self.started = self.usage()

    def usage(self):
        return int(dict(line.split() for line in
                        (self.root/"cpu.stat").read_text().splitlines())["usage_usec"])

    def sample(self):
        for pid in (self.root/"cgroup.procs").read_text().split():
            try:
                info = Path("/proc") / pid
                name = (info/"comm").read_text().strip()
                value = next(int(l.split()[1]) for l in (info/"smaps_rollup").read_text().splitlines()
                             if l.startswith("Pss:"))
            except (FileNotFoundError, ProcessLookupError, StopIteration):
                continue
            key = (pid, name)
            self.pss[key] = max(value, self.pss.get(key, 0))

    def result(self, seconds):
        return dict(cpu_percent=round((self.usage()-self.started)/10000/seconds, 4),
                    memory_peak_bytes=int((self.root/"memory.peak").read_text()),
                    sampled_pss_peak_KiB=[(name, v) for (_,name),v in self.pss.items()])


class Monitor:
    """Keep smaps traversal off the PTY reader. Only follow fixture process trees."""
    def __init__(self, compare_scope=False):
        import subprocess as sp
        import sys
        option = "--compare-scope" if compare_scope else "--observe"
        self.child = sp.Popen([sys.executable, "-u", str(Path(__file__).resolve()), option],
                              stdin=sp.PIPE, stdout=sp.PIPE, text=True)

    def watch(self, service, client=0):
        print(service, client, file=self.child.stdin, flush=True)

    def finish(self):
        import json
        self.child.stdin.close()
        stats = json.load(self.child.stdout)
        self.child.stdout.close()
        assert self.child.wait(timeout=5)==0
        return stats


class CpuIntervals:
    """Time a process tree across reaping without charging a child's life to one tick."""
    def __init__(self, hz=None):
        self.previous = None
        self.unstable = self.regressed = 0
        self.elapsed = self.charged = 0
        self.hz = hz or os.sysconf("SC_CLK_TCK")

    def sample(self, pid, now, ticks, stable):
        if self.previous and self.previous[0] != pid:
            self.previous = None
        # If a child exits between reading its parent and its own smaps,
        # cutime+cstime may still exclude it. Span the gap using the last
        # coherent reading. Never set the baseline to a partial sum.
        if not stable:
            self.unstable += 1
            return None
        if not self.previous:
            self.previous = (pid,now,ticks)
            return None
        _,start,old = self.previous
        if ticks < old:
            self.regressed += 1
            return None
        interval = now - start
        if interval < .05:
            return None
        self.previous = (pid,now,ticks)
        cost = (ticks-old)/self.hz
        self.elapsed += interval
        self.charged += cost
        return 100*cost/interval

    def totals(self):
        return dict(cpu_s=self.charged, elapsed_s=self.elapsed,
                    incomplete_trees=self.unstable, counter_regressions=self.regressed)


def observe(compare_scope=False):
    import collections
    import json
    import os
    import select
    import sys
    import time
    from benchmark import quantiles

    histories = {role:collections.defaultdict(list) for role in ("service","client")}
    names = {role:collections.defaultdict(int) for role in histories}
    def tree(pid, role):
        proc = Path("/proc") / str(pid)
        def counters():
            return (proc/"stat").read_text().rsplit(")",1)[1].split()
        stat = counters()
        ticks = sum(map(int,stat[11:15]))
        stable = True
        info = {line.split()[0]:int(line.split()[1]) for line in (proc/"smaps_rollup").read_text().splitlines()
                if line.startswith(("Private_Clean:", "Private_Dirty:", "Pss:"))}
        private = info["Private_Clean:"] + info["Private_Dirty:"]
        pss = info["Pss:"]
        name = (proc/"comm").read_text().strip()
        names[role][name] = max(names[role][name],pss)
        for listing in (proc/"task").glob("*/children"):
            try:
                children = listing.read_text().split()
            except (FileNotFoundError,ProcessLookupError):
                continue
            for child in children:
                try:
                    m,p,t,complete = tree(int(child),role)
                except (FileNotFoundError,ProcessLookupError,KeyError):
                    stable = False
                    continue
                stable = stable and complete
                private += m
                pss += p
                ticks += t
        # Child CPU moved to the parent's reaped counters during traversal.
        # Retain the memory observations, defer CPU to the next complete sum.
        return private,pss,ticks,stable and stat[13:15] == counters()[13:15]
    pair = [0,0]
    cpu = {role:CpuIntervals() for role in histories}
    reference = CpuIntervals(1_000_000)
    scope = None
    pending = b""
    while True:
        if select.select([0],[],[],.1)[0]:
            data = os.read(0,4096)
            if not data:break
            pending += data
            while b"\n" in pending:
                line,pending = pending.split(b"\n",1)
                pair = list(map(int,line.split()))
        for role,pid in zip(histories,pair):
            if not pid:continue
            try:
                m,p,t,stable = tree(pid,role)
            except (FileNotFoundError, ProcessLookupError,KeyError):
                continue
            series = histories[role]
            series["private_KiB"].append(m)
            series["pss_KiB"].append(p)
            if compare_scope and role == "service":
                if scope is None:
                    scope = Scope(pid)
                charged = scope.usage()
            now = time.monotonic()
            value = cpu[role].sample(pid,now,t,stable)
            if value is not None:
                series["cpu_percent"].append(value)
            if compare_scope and role == "service":
                group = reference.sample(pid,now,charged,True)
                if group is not None:
                    series["cgroup_percent"].append(group)
    print(json.dumps({role:{**{k:quantiles(v) for k,v in values.items()},
                              "cpu_accounting":cpu[role].totals(),
                              **({"cgroup_accounting":reference.totals()}
                                 if compare_scope and role == "service" else {}),
                              "process_pss_peak_KiB":names[role]} for role,values in histories.items()}))


if __name__ == "__main__":
    import sys
    assert sys.argv[1:] in (["--observe"],["--compare-scope"])
    observe(sys.argv[1] == "--compare-scope")
