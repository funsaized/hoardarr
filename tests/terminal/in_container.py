"""Only in the isolated Compose test image. No host repository, VPN or provider."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess as sp
import sys
import tempfile

from storage import Storage
from benchmark import bench


def exercise(size, reader, launches, updates, idle, suite, mode):
    assert __debug__ and os.getuid() == 1000 and Path.cwd() == Path("/opt/hoardarr")
    assert {n for _,n in socket.if_nameindex()} <= {"lo"}
    assert size in (500,5000) and reader in ("paged","companion")
    home = Path("/home/node")
    mounts = {line.split()[4] for line in Path("/proc/self/mountinfo").read_text().splitlines()}
    assert all(str(p) in mounts and p.stat().st_uid == os.getuid()
               for p in (Path("/tmp"), home))
    assert not any(home.iterdir())
    if mode in ("scheduling","ssh-pressure"):
        cpus = set(map(int,os.environ.pop("TERMINAL_TEST_CPUS").split(",")))
        assert len(cpus) == 4 and cpus <= os.sched_getaffinity(0)
        os.sched_setaffinity(0,cpus)
        assert os.sched_getaffinity(0) == cpus
    pins = json.loads(Path("deploy/devvm/pins.json").read_text())
    for command in ("node","deno"):
        assert pins[command]["version"] in sp.check_output([command,"--version"],text=True).splitlines()[0]
    with contextlib.ExitStack() as stack:
        previous=Path.cwd()
        root=Path(stack.enter_context(tempfile.TemporaryDirectory(dir="/tmp",prefix="terminal-qa-")))
        for part in ("dl","npm"):
            shutil.copytree(Path("/opt/terminal-deps")/part,home/".cache/deno"/part)
            shutil.copytree(Path("/opt/terminal-deps")/part,home/".swamp/deno-cache"/part)
        for n in (0,1,4):
            if idle:
                from compose_viewers import bindings
                os.environ[f"FIXTURE_RUNTIME_{n}"] = str(bindings(n))
        os.environ.update(HOME=str(home),DENO_DIR=str(home/".cache/deno"),TMPDIR=str(root),
                          SWAMP_HOME=str(home/".swamp"))
        os.chdir(root)
        stack.callback(os.chdir,previous)
        env=argparse.Namespace(size=size,reader=reader,profile=False,
            derivative=Path("/usr/local/bin/swamp-hoardarr"),
            companion=Path("/usr/local/bin/swamp-reader"))
        lib=Storage(env)
        print(json.dumps(lib.profile),flush=True)
        profile = "rootless Compose, Bookworm slim, bind-mounted offline demo, 80x24 xterm-256color C.UTF-8"
        if mode == "continuity":
            from continuity import continuity
            continuity(lib, updates)
        elif mode == "ssh-pressure":
            from ssh_pressure import compare
            compare(lib,Path("/opt/terminal-test-peer"))
        elif mode == "scheduling":
            from continuity import scheduling
            scheduling(lib, launches)
        elif mode == "loss":
            from hint_loss import probe
            probe(lib,updates)
        elif mode == "read-only":
            from read_only import probe
            probe(lib,"compose")
        elif mode == "1":
            lib.clients(launches, Path("/opt/terminal-test-peer"))
        elif suite:
            lib.suite(launches, updates, idle, profile, scoped="containers")
        elif idle:
            with lib:
                for n in (0,1,4):
                    print(json.dumps(lib.measure_idle(n,idle,scoped="containers")),flush=True)
        else:
            result=bench(size,launches,updates,60,reader,fixture=lib)
            result["profile"]=profile
            print(json.dumps(result),flush=True)


if __name__ == "__main__":
    n,reader,launches,updates,idle,suite,mode=sys.argv[1:]
    assert mode in ("0","1","continuity","scheduling","loss","read-only","ssh-pressure")
    exercise(int(n),reader,int(launches),int(updates),int(idle),int(suite),mode)
