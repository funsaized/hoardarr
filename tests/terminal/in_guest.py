"""Unprivileged driver for the fresh DevVM 9p fixture. No installation enrollment."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess as sp
import sys
import tempfile


def run():
    project = Path.cwd()
    assert __debug__ and os.getuid() != 0 and re.fullmatch(r"p[a-f0-9]{8}",project.name)
    assert project.parent.name == "dist" and not Path("/etc/hoardarr/instance.json").exists()
    assert {n for _,n in socket.if_nameindex()} <= {"lo"}
    assert sp.check_output(["findmnt", "-n", "-o", "FSTYPE", "-T", project]).strip() == b"9p"
    size, reader, launches, updates, idle, suite, mode, *seed = sys.argv[1:]
    assert seed in ([],["import"])
    assert size in ("500","5000") and reader in ("session","companion")
    if mode in ("scheduling","pressure"):
        # Python's fork server removes its private socket directory at interpreter
        # exit, after the fixture is gone. Resolve the parent before setting TMPDIR
        # for Swamp and Deno. All Python fixture paths below use an explicit parent.
        if tempfile.gettempdir() != "/tmp":
            raise ValueError("Expected a disposable guest temporary directory")
    with contextlib.ExitStack() as stack:
        def temp(prefix, parent="/tmp"):
            return Path(stack.enter_context(tempfile.TemporaryDirectory(prefix=prefix,dir=parent)))
        root = temp("terminal-qa-")
        code = temp("terminal-test-")
        permanent = temp("synthetic-",project)
        app = Path("/opt/hoardarr")
        for name in ("deploy","src","extensions","cli","deno.json","deno.lock","terminal","bin"):
            (code/name).symlink_to(app/name)
        shutil.copytree(project/"tests",code/"tests")
        (code/"tests/terminal/fixtures").symlink_to(app/"tests/terminal/fixtures")
        for n in (0,1,4):
            os.environ[f"FIXTURE_RUNTIME_{n}"]=str(temp("terminal-idle-"))
        cache = root/"cache/deno-cache"
        shutil.copytree("/opt/hoardarr-cache",cache)
        for target in [cache,*cache.rglob("*")]:
            if not target.is_symlink():
                target.chmod(target.stat().st_mode | 0o600)
        os.environ.update(HOME=str(root),TMPDIR=str(root),SWAMP_HOME=str(root/"cache"),
                          DENO_DIR=str(cache),SWAMP_CONTROL_PLANE_DIR=str(permanent/"control-plane"),
                          SWAMP_DATASTORE_DURABLE="1")
        os.chdir(root)
        sys.path.insert(0,str(code/"tests/terminal"))
        # Catch missing runtime assets before running an expensive durable seed.
        from take import Take
        p = Take()
        try:
            p.key(f"terminal/hoardarr --socket {root}/read.sock --motion Skip 2>{root}/startup.err\r",.4)
            p.key("/x",.05)
            p.wait("› x▌")
            p.key("\x04",.05)
            p.shell()
        except Exception:
            print((root/"startup.err").read_text()[:500],file=sys.stderr)
            raise
        finally:
            p.close()
        import storage
        if mode in ("compatible","package"):
            import package_guest
            return package_guest.run(project,code,mode=="compatible")
        if mode in ("intake", "release"):
            sp.run(["deno","eval","--no-config","--cached-only",
                    'await import("./src/owner/commands.ts"); await import("./tests/terminal/storage_fixture.ts")'],
                    cwd=code,check=True)
        args = argparse.Namespace(size=int(size),reader=reader,profile=False,
                    official=project/"swamp-official",companion=Path("/usr/local/bin/swamp-reader"),
                    derivative=Path("/usr/local/bin/swamp"), persistent=permanent,import_seed=bool(seed))
        if mode in ("installed","daemon"):
            from installed_guest import run as installed
            return installed(args, int(updates), project, code, mode)
        lib = storage.Storage(args)
        print(json.dumps(lib.profile),flush=True)
        profile = "disposable DevVM, durable 9p, 80x24 xterm-256color C.UTF-8"
        if mode == "release":
            from release_clients import release
            release(lib, int(launches), int(updates), code/"tests/terminal/transport/peer")
        elif mode == "intake":
            from durable import broker, stop, perf
            # The unmodified storage server uses the fixed seed installation.
            (root/"installation").write_text("40000000-0000-4000-8000-000000000001")
            with lib:
                lib.start()
                writer=broker()
                try:
                    perf(int(size),int(updates))
                finally:
                    stop(writer)
                    lib.stop()
                print(json.dumps(lib.evidence()),flush=True)
        elif mode == "pressure":
            from pressure_pair import paired
            paired(lib,int(launches))
        elif mode == "continuity":
            from continuity import continuity
            continuity(lib, int(updates))
        elif mode == "scheduling":
            from continuity import scheduling
            scheduling(lib, int(launches))
        elif mode == "loss":
            from hint_loss import probe
            probe(lib,int(updates))
        elif mode == "read-only":
            from read_only import probe
            probe(lib,"devvm")
        elif mode == "cpu":
            from footprint import cpu_check
            with lib:
                result = cpu_check(lib, int(updates))
            print(json.dumps(dict(result, comparison_after=lib.profile["comparison_after"])), flush=True)
        elif mode == "clients":
            lib.clients(int(launches), code/"tests/terminal/transport/peer")
        elif int(suite):
            lib.suite(int(launches), int(updates), int(idle), profile)
        elif int(idle):
            with lib:
                for viewers in (0,1,4):
                    print(json.dumps(lib.measure_idle(viewers,int(idle))),flush=True)
        else:
            result = storage.bench(int(size),int(launches),int(updates),60,reader,fixture=lib)
            result["profile"] = profile
            print(json.dumps(result),flush=True)


if __name__ == "__main__":
    run()
