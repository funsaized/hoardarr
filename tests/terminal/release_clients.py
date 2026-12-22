"""Run sequential PTY and fault trials over one qualified durable Swamp seed."""
import contextlib
import copy
import json
from pathlib import Path
import subprocess
import time


def log(**fields):
    print(json.dumps(fields),flush=True)


@contextlib.contextmanager
def phase(base, name):
    """Separate the counters, command process, service and checkpoint for each phase."""
    assert base.server is None and base.reader in ("session","companion")
    lib=copy.copy(base)
    lib.env=base.env.copy()
    lib.commits=[]
    lib.trace=lib.root/("trace-"+name)
    (lib.root/"checkpoint").unlink(missing_ok=True)
    log(phase=name,start=time.time(),size=lib.profile["size"])
    with lib.trace.open("xb") as lib.log:
        try:
            yield lib
        except BaseException:
            log(failed=name,elapsed="Infinity",writer_commands=len(lib.commits))
            raise
        finally:
            lib.stop()
    log(phase=name,end=time.time(),writer_commands=len(lib.commits))


def compare(base,name):
    """Read the writer's actual output between phases before any later changes."""
    script=Path(__file__).with_name("release_compare.ts")
    raw=subprocess.check_output([*base.deno,script,str(base.profile["size"]),base.official,
                                 base.session_path],env=base.env,timeout=1200)
    log(oracle=name,comparison_after=json.loads(raw))


def release(base, launches, updates, peer):
    from durable import broker, stop, perf
    from expiry import outages
    from hint_loss import measure as hidden
    from read_only import measure as readonly
    from returns import measure as returns
    size=base.profile["size"]
    with base:
        with phase(base,"read-only") as lib:
            log(size=size,reader=lib.reader,profile="devvm",read_only=readonly(lib))
        with phase(base,"clients") as lib:
            log(**lib.client_measurements(launches,peer))
        compare(base,"clients")
        with phase(base,"expiry") as lib:
            log(**outages(lib,updates))
        with phase(base,"returns") as lib:
            log(**returns(lib,size,updates),reads=lib.reads(),evidence=lib.evidence())
        if base.reader=="companion":
            compare(base,"continuity")
            with phase(base,"hint-loss") as lib:
                log(**hidden(lib,updates))
    # The original three readers independently compare the same number of
    # titles and resources after the title changes. End the movie writer
    # before the separate intake overlay creates additional request records.
    log(size=size,comparison_after=base.profile["comparison_after"])
    if base.reader!="companion":
        return
    (base.root/"installation").write_text("40000000-0000-4000-8000-000000000001")
    with phase(base,"intake") as lib:
        lib.start()
        writer=broker()
        try:
            perf(size,updates)
        finally:
            stop(writer)
        log(**lib.evidence())
