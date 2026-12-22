"""Isolate changes in private accounting when two readers map the same executable."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import sys

from benchmark import metrics, paint, quantiles, renderer_private
from recovery import check
from shared import Take, clock


def isolate(lib):
    # Another qualification job may already be using the pinned executable.
    # Use a new inode and verify the bytes before either control starts.
    target = lib.root / "reader"
    with open(lib.session_path, "rb") as source, target.open("xb") as dest:
        shutil.copyfileobj(source, dest)
    with target.open("rb") as copied:
        assert hashlib.file_digest(copied, "sha256").hexdigest() == lib.profile["sha256"]
    assert not target.samefile(lib.session_path)
    target.chmod(0o700)
    lib.session_path = str(target)
    if lib.reader == "session":
        lib.env["HOARDARR_SWAMP"] = str(target)


@contextlib.contextmanager
def peer(lib):
    # A sibling of the service. Its CPU and memory never enter the observed
    # tree. It opens the same synthetic data store via Swamp's session API.
    with subprocess.Popen([lib.session_path, "data", "query", "--session", "--json"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          cwd=lib.control, env=lib.env) as child:
        def reply():
            assert select.select([child.stdout], [], [], 15)[0]
            return json.loads(child.stdout.readline())
        try:
            assert reply()["session"] == 1
            child.stdin.write(b'{"hint":true}\n')
            child.stdin.flush()
            assert "hint" in reply()
            yield
            assert child.poll() is None
        finally:
            child.stdin.close()
            try:
                assert child.wait(timeout=10) == 0
            except subprocess.TimeoutExpired:
                child.kill()
                raise


def measure(lib):
    lib.start()
    assert check(lib)["items"][0]["key"] == "m-1"
    rows = []
    p = Take()
    try:
        p.key(lib.launch(flags="--ssh") + "\r", .05)
        p.wait("Archive 2")
        p.wait("Current")
        pid = lib.server.pid
        started = clock()
        def sample(cycle, shared):
            for _ in range(5):
                p.hold(1)
                assert "Current" in p.vt.text()
                parts = []
                _, private = metrics(pid, parts=parts)
                assert len(parts) == 2
                mappings = renderer_private(pid)
                assert mappings["runtime"] > 0
                rows.append(dict(cycle=cycle, peer=shared, elapsed_s=round(clock()-started, 3),
                                 private_KiB=private, parts_KiB=parts, reader_KiB=mappings))
        sample(0, False)
        for cycle in range(1, 4):
            with peer(lib):
                sample(cycle, True)
            sample(cycle, False)
        assert not lib.commits
        p.key("\x04", .08)
        p.shell()
        return dict(size=lib.profile["size"], reader=lib.reader, isolated_image=True,
                    load=os.getloadavg(), samples=rows, reads=lib.reads(), evidence=lib.evidence())
    finally:
        p.close()


def cpu_check(lib, count):
    """Sample an active service twice, from /proc and its own cgroup on the same clock."""
    from resources import SCOPE, Monitor
    lib.deno = SCOPE + lib.deno
    lib.start()
    assert check(lib)["items"][0]["key"] == "m-1"
    p = Take()
    observations = []
    monitor = Monitor(compare_scope=True)
    try:
        p.key(lib.launch()+"\r", .05)
        p.wait("Archive 2")
        p.wait("Current")
        monitor.watch(lib.server.pid)
        start = clock()
        p.hold(.25)
        for i in range(count):
            for j,kind in enumerate(("single","burst")):
                stamp = paint(lib,p,kind,2*i+j+1)
                observations.append([kind,*(round((t-start)*1000,3) for t in stamp)])
            if (i+1)%10 == 0:
                print("CPU control pairs",i+1,file=sys.stderr,flush=True)
        if lib.reader != "paged":
            # Include a real session rotation. The time before and after
            # reaping must agree with the service scope across this boundary.
            while lib.reads()["processes"] < 2:
                assert clock()-start < 1600
                p.hold(10)
        assert check(lib)["items"][0]["key"] == "m-1"
        p.hold(.25)
        assert "Current" in p.vt.text()
        p.key("\x04", .05)
        p.shell()
    finally:
        p.close()
        observed = monitor.finish()["service"]
    return dict(size=lib.profile["size"],reader=lib.reader,reads=lib.reads(),evidence=lib.evidence(),
                cpu_control=observed, samples_ms=observations,
                fields=["kind","begin","written","ack","cells"],
                propagation_ms={k:quantiles([v-w for name,_,w,_,v in observations if name==k])
                                for k in ("single","burst")})
