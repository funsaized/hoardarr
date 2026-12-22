"""Local socket + PTY benchmark. Measures host flush to matching libvterm cells."""
import collections
import concurrent.futures
import contextlib
import json
import math
import os
import platform
import sys
import time
from pathlib import Path
from shared import Library, Take, ESC, clock
from faults import dial, get, request, wire

def metrics(pid, pss=None, parts=None):
    root = Path(f"/proc/{pid}")
    # Include CPU already charged for reaped page processes (cutime and cstime).
    fields = (root/"stat").read_text().rsplit(")", 1)[1].split()
    ticks = sum(map(int, fields[11:15]))
    pages = (root/"smaps_rollup").read_text().splitlines()
    private = sum(int(s.split()[1]) for s in pages
                  if s.startswith(("Private_Clean:", "Private_Dirty:")))
    if parts is not None:
        # A shared executable can become private when another reader exits.
        # Keep it in the gate and record enough detail to explain a change.
        fields = ("Private_Clean:", "Private_Dirty:", "Pss_Anon:", "Pss_File:", "Pss_Shmem:", "SwapPss:")
        parts.append(dict(name=(root/"comm").read_text().strip(), **{
            s.split()[0][:-1]:int(s.split()[1]) for s in pages if s.startswith(fields)}))
    if pss is not None:
        name = (root/"comm").read_text().strip()
        for s in pages:
            if s.startswith("Pss:"):
                key = (pid, name)
                pss[key] = max(pss.get(key,0), int(s.split()[1]))
                break
    for child in (root/"task").glob("*/children"):
        try:
            children=child.read_text().split()
        except (FileNotFoundError, ProcessLookupError):
            continue
        for c in children:
            try:
                child_parts = [] if parts is not None else None
                t, m = metrics(c, pss, child_parts)
                if parts is not None:
                    parts.extend(child_parts)
            except (FileNotFoundError, ProcessLookupError):
                # A short-lived child can exit between enumeration and sampling.
                continue
            ticks += t
            private += m
    return ticks, private

def private_mappings(lines, image):
    """Partition the private-page total by the mapped file's exact name."""
    groups = collections.Counter()
    for line in lines:
        if "-" in line.split()[0]:
            category = "runtime" if line.rstrip("\n").endswith(" " + image) else "other"
        elif line.startswith(("Private_Clean:", "Private_Dirty:")):
            groups[category] += int(line.split()[1])
    return groups


def renderer_private(pid):
    """Attribute direct child private pages to the runtime image and everything else."""
    groups = collections.Counter()
    root = Path(f"/proc/{pid}")
    for child in (root/"task").glob("*/children"):
        for renderer in child.read_text().split():
            info = Path("/proc") / renderer
            image = str((info/"exe").readlink())
            with (info/"smaps").open() as mappings:
                groups.update(private_mappings(mappings, image))
    return groups

def quantiles(values):
    a=sorted(values)
    return {"n":len(a),**{key:round(a[math.ceil(p*len(a))-1],3) for key,p in
        (("p50",.50),("p95",.95),("p99",.99),("max",1))}}


def checkpoint_readiness(path):
    # This is inter-trial setup. Do not destroy the pending .new file or
    # count a later recovery as meeting the original two-second deadline.
    start = clock()
    while not path.exists() or path.stat().st_size <= 300:
        assert clock()-start < 60, "No completed checkpoint"
        time.sleep(.02)
    return round((clock()-start)*1000,3)


def paint(lib, p, kind, n, notify=True, *, deadlines=None):
    """Keep decoding the PTY while Swamp finishes reports after its final resource write."""
    expected = "Winter · Cut " + str(n)
    assert expected not in p.vt.text()
    def write():
        stamp = lib.update(notify=notify, **{kind: n})
        return stamp, clock()
    with concurrent.futures.ThreadPoolExecutor(1) as pool:
        start = clock()
        future = pool.submit(write)
        end = start + 60
        # A timed-out durable batch may still be writing. Never submit it
        # twice. Follow the original cut to a confirmed frame or abort the
        # suite. Late frames are kept separately and score as Infinity.
        timed_out = False
        confirmation_limit = end + (180 if deadlines is not None else 0)
        while True:
            text = p.vt.text()
            now = clock()
            if now >= end and deadlines is not None and not timed_out:
                timed_out = True
                print("Timeout at 60000 ms", kind, n, "writer acknowledged" if future.done()
                      else "awaiting writer", file=sys.stderr, flush=True)
            if expected in text and "Current" in text:
                visible = now
                break
            if future.done():
                future.result()
            assert now < confirmation_limit and p.pump(.05), f"No current {expected}"
        written, ack = future.result()
        if timed_out:
            deadlines.append(dict(kind=kind,cut=n,elapsed="Infinity",limit_ms=60000,
                                  write_ms=round(1000*(written-start),3),
                                  ack_ms=round(1000*(ack-start),3),
                                  recovered_ms=round(1000*(visible-start),3)))
        # The durable boundary has wall-clock resolution of one millisecond.
        assert start - .002 <= written <= visible + .002, "Unexpected write/paint ordering"
        return start, written, ack, visible

def bench(size, launches, updates, idle, reader="session", data_dir="/tmp", fixture=None,
          *, managed=False):
    series=collections.defaultdict(list)
    result=dict(size=size,reader=reader,load=os.getloadavg(),profile="synthetic process double, Linux PTY 80x24 xterm-256color C.UTF-8")
    result.update(kernel=platform.release(), cpus=sorted(os.sched_getaffinity(0)))
    result["launch_ms"] = {"fields":["state","input_armed","first_echo","current"],"samples":[]}
    result["checkpoint_wait_ms"] = {}
    launch_deadlines = result["launch_timeouts"] = []
    def finish(label,t):
        series[label].append(1000*(clock()-t))
    class Probe(Take):
        armed=False
        def record(self,kind,body):
            if kind=="o" and ESC+"[?1049h" in body:
                self.armed=True
    def send(keys):
        os.write(p.fd,keys.encode())
    def leave():
        send("\x04")
        p.shell()
    def current(start=None):
        wanted=("Current","A Quiet Winter","Archive 2","Verified on disk","1 review","1 / 15")
        deadline=clock()+60 if start is None else start+180
        while True:
            text=p.vt.text()
            if all(part in text for part in wanted):
                return
            assert clock()<deadline and p.pump(.1), "No complete current list: "+text
    monitor=None
    if fixture:
        from resources import Monitor
        monitor=Monitor()
        result["profile"] = "offline Swamp demo, Linux PTY 80x24 xterm-256color C.UTF-8"
    source = fixture or Library(size, reader, data_dir=data_dir)
    phase = "initial"
    @contextlib.contextmanager
    def attempt():
        try:
            yield
        except BaseException:
            # Retain every completed series, even when a later timed check
            # aborts the run. The unsuccessful observation is never a zero.
            if fixture and getattr(source, "trace", None):
                from continuity import timing_tail
                with contextlib.suppress(OSError, ValueError):
                    result["failure_trace"] = timing_tail(source.trace, 0)
            print(json.dumps(dict(size=size,reader=reader,failed=phase,elapsed="Infinity",
                                  completed={k:quantiles(v) for k,v in series.items() if v},
                                  observations=result)),
                  file=sys.stderr,flush=True)
            if monitor and not monitor.child.stdin.closed:
                print(json.dumps(dict(partial_processes=monitor.finish())),file=sys.stderr,flush=True)
            raise
    with attempt(), (contextlib.nullcontext(source) if managed else source) as lib:
        def reads():
            if fixture:
                return fixture.reads()
            return collections.Counter((lib.root/"reads").read_text().splitlines())
        checkpoint=lib.root/"checkpoint"
        for state in ("cold","corrupt","restart","warm"):
            phase = state
            for i in range(launches):
                p=Probe()
                if state!="warm":
                    lib.stop()
                    if state=="cold":checkpoint.unlink(missing_ok=True)
                    if state=="corrupt":checkpoint.write_bytes(b"!"*300)
                    t=lib.start()
                    if monitor:monitor.watch(lib.server.pid)
                else:t=clock()
                p.armed=False
                client_start=clock()
                send(lib.launch()+"\r")
                while not p.armed:
                    assert clock()-client_start<4 and p.pump(.1)
                p.armed=False
                finish("input_armed_"+state,client_start)
                send("/x")
                p.wait("› x▌")
                finish("first_echo_"+state,client_start)
                if monitor:monitor.watch(lib.server.pid,os.tcgetpgrp(p.fd))
                if state=="restart":
                    p.wait("Historical",10)
                    p.wait("Archive 2",10)
                    finish("historical",t)
                current(t)
                finish(state,t)
                current_ms = round(series[state][-1],3)
                if current_ms>=60000:
                    launch_deadlines.append(dict(kind=state, trial=i, elapsed="Infinity",
                                                 limit_ms=60000, recovered_ms=current_ms))
                    print(state,i,"timeout, current after",current_ms,"ms",file=sys.stderr,flush=True)
                result["launch_ms"]["samples"].append([state, *[
                    round(series[key][-1], 3)
                    for key in ("input_armed_"+state, "first_echo_"+state, state)
                ]])
                assert p.vt.text().count("› x▌")==1
                with dial(lib) as client,client.makefile("rb") as stream:
                    client.sendall(wire(op="subscribe")+request("Winter"))
                    assert get(stream)["kind"]=="ready"
                    strict=get(stream)
                    assert strict["freshness"]=="current" and strict["items"][0]["key"]=="m-1"
                finish(state+"_strict",t)
                leave()
                p.close()
                if state!="warm":
                    elapsed=checkpoint_readiness(checkpoint)
                    result["checkpoint_wait_ms"].setdefault(state,[]).append(elapsed)
                    if elapsed>=2000:
                        launch_deadlines.append(dict(kind=state+"_checkpoint", trial=i, elapsed="Infinity",
                                                     limit_ms=2000, recovered_ms=elapsed))
                        print(state,i,"timeout, checkpoint after",elapsed,"ms",file=sys.stderr,flush=True)
            print(size,state,quantiles(series[state]),file=sys.stderr,flush=True)
        phase = "edit"
        p=Probe()
        send(lib.launch()+"\r")
        current()
        if monitor:monitor.watch(lib.server.pid,os.tcgetpgrp(p.fd))
        t=clock()
        send("/a")
        p.wait("› a▌")
        before=p.bytes
        inv=lambda:reads()["inventory"]
        count=inv()
        for i in range(1000):
            t=clock()
            send("b" if i%2==0 else "\x7f")
            p.wait("› ab▌" if i%2==0 else "› a▌")
            finish("edit",t)
        result.update(edit_bytes=p.bytes-before,inventories_during_keys=inv()-count)
        phase = "preview"
        for i in range(100):
            q="Archive "+str(120+i)
            t=clock()
            send("\x15"+q)
            p.wait("› "+q+"▌")
            p.wait("m-"+str(120+i))
            finish("preview",t)
        send(ESC)
        p.wait("a Ask about")
        clients=os.tcgetpgrp(p.fd)
        peak=[0,0]
        def resources():
            a,b=metrics(clients),metrics(lib.server.pid)
            for i,s in enumerate((a,b)):peak[i]=max(peak[i],s[1])
            return a,b
        phase = "sample"
        for i in range(100):
            n=80+i%10
            t=clock()
            lib.sample(n)
            p.wait(f"{n}%")
            finish("sample",t)
            if not i%10:resources()
        correlated=[]
        deadlines=result["change_timeouts"]=[]
        origin=clock()
        for i in range(updates):
            for kind,n in [("single",i+101),("burst",i+201)]:
                phase = kind
                start,t,ack,visible=paint(lib,p,kind,n,deadlines=deadlines)
                if fixture:
                    series[kind+"_writer"].append((ack-start)*1000)
                    series[kind+"_ack_after_write"].append((ack-t)*1000)
                series[kind].append((visible-t)*1000)
                correlated.append([kind,n,*[round((s-origin)*1000,3)
                                             for s in (start,t,ack,visible,p.last_output)]])
                resources()
            if not (i+1)%10:
                print(size,"update pairs",i+1,file=sys.stderr,flush=True)
        result["writes_ms"] = dict(fields=["kind","cut","start","last_resource","ack","current_cells","pty_read"],
                                   samples=correlated)
        if fixture:
            result["propagation_ms"] = fixture.propagation(correlated)
        print(size,"updates",quantiles(series["burst"]),file=sys.stderr,flush=True)
        phase = "short idle"
        p.hold(.5)
        a,b=resources()
        result["renderer_private_before_idle_KiB"]=renderer_private(clients)
        t=clock()
        before=p.bytes
        p.hold(idle)
        c,d=resources()
        seconds=clock()-t
        result.update(idle_seconds=seconds,idle_bytes=p.bytes-before,
            cpu_percent=[round((y[0]-x[0])*100/os.sysconf("SC_CLK_TCK")/seconds,3) for x,y in ((a,c),(b,d))],
            sampled_private_peak_KiB=peak,private_growth_KiB=[c[1]-a[1],d[1]-b[1]],
            reads=reads())
        leave()
        p.close()
        if monitor:
            phase = "process accounting"
            result["active_and_idle"]=monitor.finish()
            phase = "current evidence"
            result["evidence"]=fixture.evidence()
            for i,role in enumerate(("client","service")):
                peak[i]=max(peak[i],result["active_and_idle"][role]["private_KiB"]["max"])
    if fixture and not managed:
        result["comparison_after"] = fixture.profile["comparison_after"]
    # Each serial stimulus waits for its exact distinct cell state. The
    # independent continuous-input probe also counts coalesced prefixes.
    expected = dict(edit=1000,preview=100,sample=100,single=updates,burst=updates)
    observed = {k:len(series[k]) for k in expected}
    result["cell_checks"] = observed
    result["missed_inputs"] = sum(expected[k]-observed[k] for k in ("edit","preview"))
    result["dropped_frames"] = sum(expected.values())-sum(observed.values())
    result["timeouts"] = len(deadlines)+len(launch_deadlines)
    assert expected == observed and all(math.isfinite(v) for values in series.values() for v in values)
    result["ms"]={k:quantiles(a) for k,a in series.items()}
    return result

if __name__=="__main__":
    launches,updates,idle=map(int,sys.argv[1:4] or [30,100,30])
    for size in ([int(sys.argv[4])] if len(sys.argv)>4 else (500,5000)):
        print(json.dumps(bench(size,launches,updates,idle,sys.argv[5] if len(sys.argv)>5 else "session")),flush=True)
