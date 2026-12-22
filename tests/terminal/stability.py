"""Paired warm-renderer/restarted-service trials, with measured scheduler and VM pressure."""
import argparse
from contextlib import contextmanager, nullcontext
import json
import multiprocessing as mp
import os
import shlex
from pathlib import Path
import time

from benchmark import quantiles
from shared import Library, ESC, clock
from startup import Probe, measure as type_during_start


def pressure():
    result = {}
    for category in ("cpu","memory","io"):
        path = Path("/proc/pressure") / category
        if path.exists():
            for line in path.read_text().splitlines():
                result[category+"_"+line.split()[0]+"_us"] = int(line.split("total=")[-1])
    result.update({key:int(value) for key,value in map(str.split,Path("/proc/vmstat").read_text().splitlines())
                   if key in {"pswpin","pswpout","pgmajfault","pgscan_direct","oom_kill"}})
    return result


def scheduler(pid):
    proc = Path("/proc") / str(pid)
    cpu,queued,slices = map(int, (proc/"schedstat").read_text().split())
    stat = (proc/"stat").read_text().rsplit(")",1)[1].split()
    # Field 42 is time waiting for block I/O. Some kernels disable delay
    # accounting, so record physical read bytes separately.
    io = dict(line.split(": ") for line in (proc/"io").read_text().splitlines())
    return dict(run_ms=round(cpu/1e6,3),runnable_wait_ms=round(queued/1e6,3),
                block_io_ticks=int(stat[39]), physical_read_bytes=int(io["read_bytes"]),
                slices=slices,minor_faults=int(stat[7]),major_faults=int(stat[9]))


def compete(stop):
    import zlib
    block = b"x" * 131072
    while not stop.is_set():
        zlib.compress(block)


@contextmanager
def competition(workers):
    if workers not in range(5) or len(os.sched_getaffinity(0)) != 4:
        raise ValueError("Bind the probe to exactly four CPUs with taskset")
    stop = mp.Event()
    jobs = [mp.Process(target=compete,args=(stop,),daemon=True) for _ in range(workers)]
    try:
        for job in jobs:
            job.start()
        yield
        assert all(job.is_alive() for job in jobs)
    finally:
        stop.set()
        for job in jobs:
            if job.pid:
                job.join()


def foreground(fd):
    group = os.tcgetpgrp(fd)
    renderer = int(Path(f"/proc/{group}/task/{group}/children").read_text())
    return scheduler(renderer)


def counters(guest_steal):
    # Sample the observer independently of the renderer. CPU steal sums
    # all vCPUs, including the ones running other processes. Its resolution
    # comes from the guest clock tick. Neither value adjusts wall latency.
    queued = int(Path("/proc/self/schedstat").read_text().split()[1])
    result = dict(observer_wait_ms=queued/1e6)
    if guest_steal is not None:
        result["guest_steal_ms"] = guest_steal()
    return result


def interval(start, guest_steal):
    now = counters(guest_steal)
    return {key:round(now[key]-value,3) for key,value in start.items()}


def cold_typing(size, count, lib, guest_steal):
    """Alternate order on every pair. Only the terminal process sees the V8 flag."""
    arms = {"standard":[], "lite":[]}
    for i in range(count):
        for name in (list(arms) if i%2 == 0 else reversed(arms)):
            renderers = []
            before = {}
            def after_echo(fd):
                elapsed = interval(before,guest_steal)
                renderers.append(dict(foreground(fd), **elapsed))
            result = type_during_start(size,1,lib,lite=name=="lite",
                                       on_launch=lambda:before.update(counters(guest_steal)),
                                       on_first=after_echo)
            assert len(renderers) == 1
            rows = result["raw_ms"]
            arms[name].append(dict(order=i, renderer=renderers[0],
                armed=round(rows["armed"][0],3),echo=round(rows["echo"][0],3),
                edits=[round(v,3) for v in rows["edit"]],gaps=[round(v,3) for v in rows["gap"]],
                **{k:result[k] for k in ("skipped_prefixes","missed_inputs","timeouts")}))
    def summary(rows):
        return dict(trials=rows,
                    armed_ms=quantiles([r["armed"] for r in rows]),
                    echo_ms=quantiles([r["echo"] for r in rows]),
                    later_edits_ms=quantiles([v for r in rows for v in r["edits"][1:]]),
                    all_edits_ms=quantiles([v for r in rows for v in r["edits"]]),
                    gap_ms=quantiles([v for r in rows for v in r["gaps"]]),
                    **{k:sum(r[k] for r in rows)
                       for k in ("skipped_prefixes","missed_inputs","timeouts")})
    return {key:summary(rows) for key,rows in arms.items()}


def measure(size, count, workers, launcher=None, fixture=None, *, guest_steal=None):
    trials, alternative = [], []
    initial = pressure()
    with (nullcontext(fixture) if fixture else Library(size)) as lib:
        command = lib.launch()
        if launcher:
            command = command.replace("terminal/hoardarr",shlex.quote(str(launcher.resolve(strict=True))))
        lib.start()
        p = Probe()
        try:
            p.key(command+"\r",.02)
            p.wait("Current",60 if fixture else 10)
            p.wait("Archive 2")
            p.key("\x04",.01)
            p.shell()
            end = clock()+3
            while not (lib.root/"checkpoint").exists():
                assert clock()<end
                time.sleep(.025)
            for i in range(count):
                warm = [False] if launcher else [bool(i%2),not bool(i%2)]
                for restart,lite in [(True,False),*((False,flag) for flag in warm)]:
                    if restart:
                        lib.stop()
                        if guest_steal:
                            before = guest_steal()
                        t = lib.start()
                        service_ready = clock()
                    p.armed = False
                    prefix = "DENO_V8_FLAGS=--lite-mode " if lite else ""
                    prior = counters(guest_steal)
                    begin = clock()
                    os.write(p.fd, (prefix+command+"\r").encode())
                    while not p.armed:
                        assert clock() - begin < 5 and p.pump(.1)
                    arm = clock()
                    os.write(p.fd,b"/x")
                    p.wait("› x▌")
                    seen = clock()
                    elapsed = interval(prior,guest_steal)
                    observation = dict(restart=restart, armed=round((arm-begin)*1000,3),
                                       echo=round((seen-begin)*1000,3),
                                       renderer=dict(foreground(p.fd),**elapsed))
                    if restart:
                        observation["service_ready"] = round((service_ready-t)*1000,3)
                        p.wait("Historical",8)
                        p.wait("Archive 2")
                        observation["historical"] = round((clock()-t)*1000,3)
                        if guest_steal:
                            observation["stolen_cpu_ms"] = guest_steal()-before
                        observation["worker_threads"] = [
                            scheduler(task.name) for task in Path(f"/proc/{lib.server.pid}/task").iterdir()
                            if task.exists() and "worker" in (task/"comm").read_text().lower()]
                    p.wait("Current",60 if fixture else 10)
                    p.wait("Archive 2")
                    observation["current"] = round((clock()-(t if restart else begin))*1000,3)
                    assert p.vt.text().count("› x▌")==1
                    (alternative if lite else trials).append(observation)
                    p.key("\x04",.005)
                    p.shell()
        finally:
            p.close()
        # A launcher experiment has its own runtime and cannot be mixed with
        # the standard cold typing comparison.
        cold = cold_typing(size,count,lib,guest_steal) if not launcher else None
    return dict(size=size, reader=lib.reader, cpus=sorted(os.sched_getaffinity(0)), competitors=workers,
                load=os.getloadavg(), delta={k:v-initial[k] for k,v in pressure().items()}, cold=cold,
                measurements={key:quantiles([s[key] for s in trials if key in s])
                              for key in ("armed","echo","service_ready","historical")},
                by_state={name:{key:quantiles([s[key] for s in trials if s["restart"]==restart])
                                for key in ("armed","echo","current")}
                          for restart,name in [(False,"warm"),(True,"restart")]},
                warm_lite=dict(trials=alternative,**{key:quantiles([s[key] for s in alternative])
                               for key in ("armed","echo","current")}) if alternative else None,
                renderer_wait_ms=quantiles([s["renderer"]["runnable_wait_ms"] for s in trials]),
                trials=trials)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--launches", type=int, default=30)
    parser.add_argument("--launcher",type=Path)
    parser.add_argument("--workers", type=int, default=0, choices=range(5))
    args = parser.parse_args()
    assert args.launches>0 and len(os.sched_getaffinity(0))==4
    with competition(args.workers):
        for n in (500,5000):
            print(json.dumps(measure(n,args.launches,args.workers,args.launcher)),flush=True)
