"""Run only inside the diskless fixture guest."""
import hashlib
import json
import os
from pathlib import Path
import sys


def publish(folder, index, result):
    """After timing ends, transfer the result over 9p and announce just its digest."""
    data = json.dumps(result,allow_nan=False).encode()
    with (folder/f"sample-{index}.json").open("xb") as output:
        output.write(data)
        output.flush()
        os.fsync(output.fileno())
    return f"RESULT {index} {len(data)} {hashlib.sha256(data).hexdigest()}"


def emit(index, result):
    print(publish(Path("/tmp/project"),index,result),flush=True)


def stolen_time():
    """Aggregate steal across all vCPUs. This is CPU time, not wall time."""
    with open("/proc/stat") as counters:
        line = counters.readline()
    fields = line.split()
    assert fields[0]=="cpu"
    return int(fields[8])*1000/os.sysconf("SC_CLK_TCK")


def schedule(count, host_workers):
    from benchmark import quantiles
    from shared import Library
    from stability import measure
    assert host_workers in (0,4)
    index = 0
    for n in (500,5000):
        # Place the entire synthetic store and checkpoint on the same
        # filesystem as the original 9p test, then repeat with guest RAM.
        # The socket and PTY always stay in guest memory.
        for folder in ("/tmp/project","/tmp"):
            with Library(n, "session", data_dir=folder) as lib:
                run = measure(n,count,host_workers,fixture=lib,guest_steal=stolen_time)
                delays = [s["stolen_cpu_ms"] for s in run["trials"] if s["restart"]]
                emit(index,dict(run,storage="9p" if folder=="/tmp/project" else "ram",
                                stolen_cpu_ms=quantiles(delays)))
                index += 1


if __name__ == "__main__":
    assert os.cpu_count()==4 and len(Path("/proc/swaps").read_text().splitlines())==1
    assert Path.cwd()==Path("/app")
    assert any(s.startswith("fixtures /tmp/project 9p ") for s in Path("/proc/mounts").read_text().splitlines())
    assert {p.name for p in Path("/sys/class/net").iterdir()} <= {"lo"}
    if len(sys.argv) == 6:
        schedule(int(sys.argv[1]),int(sys.argv[5]))
        sys.exit(0)
    from benchmark import bench
    for index,n in enumerate((500,5000)):
        stats = bench(n, *map(int,sys.argv[1:4]), sys.argv[4], data_dir="/tmp/project")
        emit(index,stats)
