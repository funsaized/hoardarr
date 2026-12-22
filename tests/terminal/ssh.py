"""OpenSSH to a single-use libssh test peer over pipes. No IP network or user login."""
import collections
import contextlib
import json
import math
import os
from pathlib import Path
import resource
import select
import shlex
import socket
import subprocess
import sys
import tempfile

from benchmark import quantiles
from shared import Library, Take, clock
from take import ROOT


class Edits:
    """Account for each prefix, even if the PTY advances by two edits in one read."""
    def __init__(self):
        self.sent = []
        self.prefixes = []
        self.times = []
        self.skipped = []
        self.draft = ""

    def key(self, now):
        i = len(self.sent)
        key = "\x15" if i and i % 40 == 0 else chr(97+i%26)
        self.draft = "" if key == "\x15" else self.draft + key
        self.prefixes.append("› " + self.draft + "▌")
        self.sent.append(now)
        return key

    def observe(self, text, now, chunk):
        first = len(self.times)
        if first == len(self.sent):
            return
        # Never attribute an echo from a later clear-and-retype cycle
        # to a timed-out edit. No transmission here is a successful paint.
        if now - self.sent[first] > 2:
            raise TimeoutError(f"No SSH echo for edit {first+1}")
        for i in range(first, len(self.sent)):
            if self.prefixes[i] not in text:
                continue
            for missing in range(first,i):
                # A correct longer prefix proves the shorter one was typed,
                # but cannot prove that it was painted. Fail either way.
                self.times.append(math.inf)
                self.skipped.append(dict(edit=missing+1, next_visible=i+1,
                    confirmed_input=missing//40 == i//40, cursors=chunk.count("▌"),
                    pty_bytes=len(chunk.encode()),
                    interval_ms=round(1000*(self.sent[missing+1]-self.sent[missing]),3)))
            self.times.append((now-self.sent[i])*1000)
            return

    def summary(self):
        def finite(value):
            return value if math.isfinite(value) else "Infinity"
        gaps = [(b-a)*1000 for a,b in zip(self.sent,self.sent[1:])]
        return dict(echo_ms={k:finite(v) for k,v in quantiles(self.times).items()} if self.times else {},
                    echo_samples_ms=[finite(round(v,3)) for v in self.times],
                    send_interval_ms=quantiles(gaps) if gaps else {},
                    skipped=self.skipped,dropped_frames=len(self.skipped),
                    missed_inputs=sum(not s["confirmed_input"] for s in self.skipped),
                    timeouts=len(self.sent)-len(self.times))


def forward(fd, data):
    while data:
        n = os.write(fd, data)
        if not n:
            raise BrokenPipeError("SSH relay stopped making progress")
        data = data[n:]


class RelayTiming:
    """Attribute slow links without recording, replaying or retiming any traffic."""
    def __init__(self, folder):
        self.stream = (folder / "relay-stalls.jsonl").open("x")
        self.last = self.sample()

    @staticmethod
    def sample():
        usage = resource.getrusage(resource.RUSAGE_SELF)
        return (clock(),usage.ru_utime + usage.ru_stime,usage.ru_nvcsw,usage.ru_nivcsw,
                usage.ru_majflt,usage.ru_inblock,usage.ru_oublock)

    def note(self, name, budget=0):
        end = self.sample()
        elapsed,cpu,blocked,forced,major,reads,writes = (
            b-a for a,b in zip(self.last,end,strict=True))
        if elapsed-budget > .01:
            event = dict(start=self.last[0],stage=name,seconds=elapsed,budget=budget,
                         cpu=cpu,voluntary=blocked,involuntary=forced,
                         major_faults=major,reads=reads,writes=writes)
            print(json.dumps(event),file=self.stream,flush=True)
        self.last=end

    def close(self):
        self.stream.close()


@contextlib.contextmanager
def measurement_log(folder):
    """Isolate observer I/O from the store under test. Leave all PTYs and inputs unchanged."""
    # A synchronous timing-log write can stall the encrypted proxy for
    # over a second on a busy volume. Only the synthetic probe puts its
    # observer timestamps on tmpfs. Never relocate app data or checkpoints.
    link=folder/"timing"
    shm=Path("/dev/shm")
    if not shm.is_dir() or not os.access(shm,os.W_OK):
        link.mkdir(mode=0o700)
        yield "fixture volume"
        return
    with tempfile.TemporaryDirectory(dir=shm,prefix="hoardarr-ssh-") as directory:
        link.symlink_to(directory,target_is_directory=True)
        try:
            yield "/dev/shm"
        finally:
            link.unlink()


def relay(folder, rtt, mode):
    """Shape encrypted traffic in both directions, including packet overhead."""
    wire, peer = socket.socketpair()
    rates = (128, 512) if rtt == 80 else (64, 64)

    pipe = wire.fileno()
    directions = {0: (pipe, rates[0], "up"), pipe: (1, rates[1], "down")}
    pending = {src: collections.deque() for src in directions}
    installed = mode in ("owner", "tour", "still")
    trace=folder/"timing" if (folder/"measure-peer").exists() else folder
    with (folder/"peer.log").open("wb") as log, (trace/"wire.jsonl").open("x") as stats, \
            (trace/"wire-forward.jsonl").open("x") as forwarded:
        process = subprocess.Popen(
            ["./peer", str(peer.fileno()), mode], cwd=folder, pass_fds=[peer.fileno()],
            stdin=subprocess.DEVNULL, stdout=log, stderr=log,
            env={"HOME":str(folder), "PATH":os.environ["PATH"], "TERM":"xterm-256color",
                 "LANG":"C.UTF-8", "DEMO_TERMINAL":str(folder.parent/"control/bin/hoardarr-terminal" if installed else ROOT/"terminal/hoardarr"),
                 "DEMO_SOCKET":str(folder.parent if installed else folder.parent/"read.sock"),
                 **({"DEMO_MEASURE_PEER":"1"} if (folder/"measure-peer").exists() else {})})
        peer.close()
        diagnostic = RelayTiming(trace) if mode in ("direct", "tmux") else None
        try:
            while True:
                now = clock()
                if (mode == "episode" or installed) and (folder/"disconnect").exists():
                    return
                due = [q[0][0] for q in pending.values() if q]
                readable = [fd for fd,q in pending.items() if len(q) < 32]
                wait = max(0,min(due)-now) if due else 1
                if diagnostic:
                    diagnostic.note("schedule")
                ready = select.select(readable,[],[],wait)[0]
                if diagnostic:
                    diagnostic.note("select",wait)
                for fd in ready:
                    chunk = os.read(fd, 4096)
                    if diagnostic:
                        diagnostic.note("receive")
                    if not chunk:
                        if fd==pipe:
                            # Drain remaining packets carrying exit status.
                            for at,data,_ in pending[pipe]:
                                select.select([],[],[],max(0,at-clock()))
                                forward(1, data)
                        return
                    _,rate,label = directions[fd]
                    q = pending[fd]
                    now = clock()
                    print(json.dumps((now,label,len(chunk))),file=stats,flush=True)
                    if diagnostic:
                        diagnostic.note("log-receipt")
                    at = max(q[-1][0] if q else now,now+rtt/2000) + len(chunk)/(rate*1024)
                    q.append((at,chunk,now))
                for fd,q in pending.items():
                    while q and q[0][0]<=clock():
                        due_at,data,received = q.popleft()
                        forward(directions[fd][0], data)
                        if diagnostic:
                            diagnostic.note("forward")
                        if not installed and mode in ("tmux", "direct"):
                            print(json.dumps([received,due_at,clock(),directions[fd][2],len(data)]),
                                  file=forwarded,flush=True)
                            diagnostic.note("log-forward")
        finally:
            wire.close()
            if diagnostic:
                diagnostic.close()
            process.wait(timeout=5)


def demo_command(folder, rtt, mode):
    proxy = shlex.join(["python3",str(Path(__file__).resolve()),"relay",str(folder),str(rtt),mode])
    options = ["BatchMode=yes","IdentityAgent=none","IdentityFile=none","PubkeyAuthentication=no",
               "PasswordAuthentication=no","KbdInteractiveAuthentication=no","UpdateHostKeys=no",
               "StrictHostKeyChecking=yes","GlobalKnownHostsFile=/dev/null",
               "UserKnownHostsFile="+str(folder/"known_hosts"),"ProxyCommand="+proxy]
    args = ["ssh","-F","none","-tt","-e","none","-o","LogLevel=ERROR"]
    return shlex.join(args+["-o"+v for v in options]+["fixture@fixture.invalid","demo"])


def exercise(size, folder, rtt, mode, count, idle):
    logdir=folder/"timing" if (folder/"measure-peer").exists() else folder
    class Probe(Take):
        chunk = ""
        def record(self, kind, data):
            if kind == "o":
                self.chunk = data
    p=Probe()
    edits=Edits()
    try:
        p.key(demo_command(folder, rtt, mode)+"\r",.05)
        p.wait("Current",10)
        p.wait("Archive 2")
        p.wait("a Ask about")
        opened=clock()
        launched=float((folder/"started").read_text())
        p.hold(.5)
        idle_start=clock()
        p.hold(idle)
        idle_end=clock()
        assert "Current" in p.vt.text()
        p.key("a",.35)
        p.wait("▌")
        initial=p.bytes
        start=clock()
        # At most a handful of edits in flight. Identify every prefix independently.
        while len(edits.times)<count:
            now=clock()
            if len(edits.sent)<count and now>=start+len(edits.sent)/20:
                os.write(p.fd,edits.key(clock()).encode())
            if len(edits.times)<len(edits.sent):
                screen=p.vt.text()
                edits.observe(screen,clock(),p.chunk)
                if len(edits.times)==count:
                    break
            due=start+len(edits.sent)/20 if len(edits.sent)<count else now+.5
            assert p.pump(min(.5,max(0,due-clock())))
        end=clock()
        active=p.bytes-initial
        assert edits.prefixes[-1] in p.vt.text()
        p.key("\x04",.1)
        p.shell()
        traffic=[json.loads(line) for line in (logdir/"wire.jsonl").read_text().splitlines()]
        throughput={direction:round(sum(size for t,d,size in traffic if start<=t<=end and d==direction)
                                    /(end-start),1) for direction in ("up","down")}
        def volume(begin,finish):
            return {side:sum(b for t,d,b in traffic if begin<=t<finish and d==side)
                    for side in ("up","down")}
        timing = {}
        if (folder/"measure-peer").exists():
            from ssh_pressure import capture
            timing = capture(logdir, edits, end)
            matched=int((folder/"peer.matched").read_text())
            assert matched==count==len(edits.sent)
            timing.update(matched_at_pty=matched)
        return dict(size=size,mode=mode,rtt_ms=rtt,down_KiB_s=512 if rtt==80 else 64, **timing,
                    up_KiB_s=128 if rtt==80 else 64,**edits.summary(),
                    active_wire_bytes_s=throughput,active_pty_bytes_s=round(active/(end-start),1),
                    elapsed_s=round(end-start,3),opening_ms=round((opened-launched)*1000,3),
                    opening_wire_bytes=volume(launched,idle_start),idle_s=round(idle_end-idle_start,3),
                    idle_wire_bytes=volume(idle_start,idle_end))
    except BaseException:
        trace = {}
        if edits.sent and (logdir/"peer.times").is_file():
            from ssh_pressure import trace_window
            trace = trace_window(logdir, edits, clock())
            trace["screen"] = p.vt.text()
            trace["next_edit"] = len(edits.times)+1
        print(json.dumps(dict(failed="ssh",elapsed="Infinity",rtt_ms=rtt,mode=mode,
                              completed=edits.summary(),**trace)),file=sys.stderr,flush=True)
        if (folder/"peer.log").exists():
            print((folder/"peer.log").read_text()[-1000:],file=sys.stderr)
        raise
    finally:
        p.close()


def measure(lib,size,count,idle, *, peer=None, competitors=None):
    from recovery import check
    lib.start()
    for rtt in [80,160]:
        for mode in ["direct","tmux"]:
            with tempfile.TemporaryDirectory(dir=lib.root) as temp:
                folder=Path(temp)
                if peer is None:
                    subprocess.run(["cc","-Wall","-Wextra","-Werror",str(Path(__file__).with_name("ssh_peer.c")),
                                    "-o",str(folder/"peer"),"-lssh","-lutil"],check=True)
                else:
                    (folder/"peer").symlink_to(peer.resolve(strict=True))
                # Measure the complete warm opening, including all animation.
                assert check(lib)["items"][0]["key"]=="m-1"
                (folder/"measure-peer").touch(exist_ok=False)
                if competitors is not None:
                    from stability import pressure
                    before = pressure()
                    reads = lib.reads() if hasattr(lib, 'reads') else None
                with measurement_log(folder) as volume:
                    result=exercise(size,folder,rtt,mode,count,idle)
                    result["observer_volume"]=volume
                if competitors is not None:
                    result.update(competitors=competitors, cpus=sorted(os.sched_getaffinity(0)),
                                  delta={k:v-before[k] for k,v in pressure().items()},
                                  reads=lib.reads()-reads if reads is not None else None)
                if hasattr(lib, "evidence"):
                    result["cumulative_evidence"] = lib.evidence()
                print(json.dumps(dict(result,reader=lib.reader)),flush=True)


def main(size,count,idle):
    with Library(size) as lib:
        measure(lib,size,count,idle)


if __name__=="__main__":
    if sys.argv[1:2]==["relay"]:
        relay(Path(sys.argv[2]), int(sys.argv[3]), sys.argv[4])
    else:
        main(int(sys.argv[1]),int(sys.argv[2]) if len(sys.argv)>2 else 1000,
             int(sys.argv[3]) if len(sys.argv)>3 else 60)
