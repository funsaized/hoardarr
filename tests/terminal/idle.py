"""One disposable service per measurement. Sample private pages and CPU for the whole process tree."""
import collections
import json
import os
import select
import sys
import time

from benchmark import metrics, quantiles
from resources import Scope, SCOPE
from shared import Library, Take, clock
from faults import dial, wire, request, get
from pathlib import Path


def container_counters():
    # Only report the enclosing scope if it is private to the harness.
    # Includes PID 1 and the test driver. Only separate containers can use
    # this as a conservative upper bound for their individual process trees.
    root = Path("/sys/fs/cgroup")
    try:
        pids = (root / "cgroup.procs").read_text().split()
        if "1" not in pids or str(os.getpid()) not in pids or "0" in pids:
            return None
        stats = dict(line.split() for line in (root / "cpu.stat").read_text().splitlines())
        return int(stats["usage_usec"]), int((root / "memory.peak").read_text())
    except (OSError, ValueError, KeyError):
        return None


def service_counters(pid, scope, proc=Path("/proc")):
    """Take diagnostics outside the timed loop. Scope totals remain the gate."""
    parent = proc / str(pid)
    stat = (parent / "stat").read_text().rsplit(")", 1)[1].split()
    clocks = dict(line.split() for line in (scope.root / "cpu.stat").read_text().splitlines())
    cpu = (proc / "stat").read_text().splitlines()[0].split()
    pressure = {}
    for resource in ("cpu", "io", "memory"):
        file = proc / "pressure" / resource
        if file.is_file():
            pressure[resource] = int(file.read_text().splitlines()[0].split("total=")[1])
    return dict(parent=(parent / "comm").read_text().strip(), start=int(stat[19]),
                parent_ticks=[int(field) for field in stat[11:13]],
                scope_us=[int(clocks[k]) for k in ("user_usec", "system_usec", "usage_usec")],
                pressure_us=pressure, steal_ticks=int(cpu[8]), cpus=os.cpu_count())


def attribution(first, last, seconds, hz=None):
    """Separate the main service process from all children, including reaped readers."""
    hz = hz or os.sysconf("SC_CLK_TCK")
    assert first["start"] == last["start"] and first["parent"] == last["parent"]
    assert seconds > 0 and hz > 0
    own = [(b-a)/hz for a,b in zip(first["parent_ticks"],last["parent_ticks"],strict=True)]
    user,system,total = [(b-a)/1e6 for a,b in zip(first["scope_us"],last["scope_us"],strict=True)]
    assert min(*own,user,system,total) >= 0
    return dict(first=first,last=last,hz=hz,
                parent_cpu_s=sum(own), children_cpu_s=total-sum(own),
                user_cpu_s=user,system_cpu_s=system,
                steal_s=(last["steal_ticks"]-first["steal_ticks"])/hz,
                some_pressure_s={k:(last["pressure_us"][k]-v)/1e6
                                 for k,v in first["pressure_us"].items()},
                parent_percent=100*sum(own)/seconds, children_percent=100*(total-sum(own))/seconds)


def sample_processes(processes, clients, seconds, reads, opening, traffic, scoped=False):
    start_reads = reads()
    before = [p.bytes for p in clients]
    scopes = [Scope(pid) for pid in processes] if scoped else []
    assert len({s.root for s in scopes}) == len(scopes)
    pss = [{} for _ in processes]
    breakdown = [dict() for _ in processes]
    def sample_trees():
        result = []
        for pid, peaks, part in zip(processes,pss,breakdown):
            details = []
            ticks, private = metrics(pid,None if scoped else peaks,details)
            part.setdefault("start",details)
            part["end"] = details
            if private > part.get("peak_KiB",-1):
                part.update(peak=details,peak_KiB=private)
            result.append((ticks,private))
        return result
    initial = sample_trees()
    counters = None if scoped or os.getpid()!=1 else container_counters()
    private = [[m] for t, m in initial]
    cpu = [[] for _ in processes]
    usage = [s.started for s in scopes]
    last = [t for t, _ in initial]
    peak = [m for t, m in initial]
    stale = [0 for p in clients]
    if scopes:
        starting = service_counters(processes[0],scopes[0])
    began = previous = clock()
    readers = {p.fd:p for p in clients}
    while clock() - began < seconds:
        end = min(previous + 1, began + seconds)
        while clock() < end:
            for fd in select.select(list(readers),[],[],max(0,end-clock()))[0]:
                assert readers[fd].pump(0)
        for i,p in enumerate(clients):
            if "Current" not in p.vt.text():
                stale[i] += 1
        for scope in scopes:
            scope.sample()
        final = sample_trees()
        now = clock()
        for i,(t,m) in enumerate(final):
            private[i].append(m)
            ticks = (t-last[i])/os.sysconf("SC_CLK_TCK")
            if scopes:
                new = scopes[i].usage()
                ticks = (new-usage[i])/1e6
                usage[i] = new
            cpu[i].append(100*ticks/(now-previous))
            last[i]=t
        previous = now
        peak = [max(x, m) for x, (_, m) in zip(peak, final)]
    elapsed = clock() - began
    groups = [s.result(elapsed) for s in scopes]
    split = attribution(starting,service_counters(processes[0],scopes[0]),elapsed) if scopes else None
    combined = None
    if counters and (end_counters := container_counters()):
        combined = dict(cpu_percent=round((end_counters[0]-counters[0])/10000/elapsed, 4),
                        memory_peak_bytes=end_counters[1])
    for p in clients:
        p.hold(.1)
        assert "Current" in p.vt.text()
    return dict(scopes=groups, viewers=len(clients), seconds=elapsed, opening_ms=opening, opening_bytes=traffic,
                container_including_driver=combined,service_attribution=split,
                accounting="cgroup-v2" if scoped else "proc-trees-including-reaped-children",
                pss_peak_KiB=None if scoped else [[(n,v) for (_,n),v in t.items()] for t in pss],
                private_KiB=list(map(quantiles, private)), cpu_intervals_percent=list(map(quantiles,cpu)),
                samples_not_current=stale,
                idle_bytes=[p.bytes-b for p,b in zip(clients,before)],
                cpu_percent=[round(100*(y[0]-x[0])/os.sysconf("SC_CLK_TCK")/elapsed,3)
                             for x,y in zip(initial, final)],
                sampled_private_peak_KiB=peak, memory_breakdown_KiB=breakdown, reads=reads()-start_reads,
                private_growth_KiB=[y[1]-x[1] for x,y in zip(initial,final)])


def check_warmup(packet, trace):
    """A strict warm-up must produce a current page, even with no viewers."""
    if packet.get("kind") == "page" and packet.get("freshness") == "current":
        return
    from continuity import timing_tail
    kind = packet.get("kind")
    label = kind if kind in ("unavailable", "page", "delta") else "unexpected"
    # Keep only the event types and numeric timings when the disposable
    # service goes away. Never log a key, page, query or catalog payload.
    recent = timing_tail(trace, 0) if trace is not None else []
    raise AssertionError(f"Idle warm-up returned {label} without a current page: "
                         + json.dumps(recent, separators=(",",":")))


def idle(lib, viewers, seconds, scoped=False):
    if scoped == "containers":
        from compose_viewers import service
        return service(lib, viewers, seconds)
    if scoped:
        lib.deno = SCOPE + lib.deno
    lib.start()
    with dial(lib) as sock, sock.makefile("rb") as stream:
        # Wait for the cold seed before measuring idle, including slower CLIs.
        sock.settimeout(60)
        sock.sendall(wire(op="subscribe") + request("Winter"))
        assert get(stream)["kind"] == "ready"
        check_warmup(get(stream), getattr(lib, "trace", None))
    processes = [lib.server.pid]
    clients = []
    opening, traffic = [], []
    try:
        for _ in range(viewers):
            p = Take()
            clients.append(p)
            start = clock()
            before = p.bytes
            prefix = f"XDG_RUNTIME_DIR=/run/user/{os.getuid()} " + " ".join(SCOPE) + " " if scoped else ""
            os.write(p.fd, (prefix + lib.launch(flags="--ssh") + "\r").encode())
            p.wait("Archive 2")
            p.wait("a Ask about")
            p.wait("Current")
            opening.append(round(1000 * (clock() - start), 2))
            traffic.append(p.bytes - before)
            processes.append(os.tcgetpgrp(p.fd))
        time.sleep(5)
        for p in clients:
            p.hold(.1)
        def reads():
            if hasattr(lib, "reads"):
                return lib.reads()
            return collections.Counter((lib.root / "reads").read_text().splitlines())
        return sample_processes(processes, clients, seconds, reads, opening, traffic, scoped)
    finally:
        for p in clients:
            p.key("\x04", .08)
            p.shell()
            p.close()


if __name__ == "__main__":
    size, viewers, seconds = map(int, sys.argv[1:4])
    reader = "paged" if "paged" in sys.argv[4:] else "session"
    with Library(size, reader) as lib:
        print(json.dumps(dict(size=size, reader=lib.reader, **idle(lib, viewers, seconds, "--scope" in sys.argv[4:]))))
