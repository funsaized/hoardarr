"""Paired persistent readers on one immutable, durable guest seed. Count every timeout."""
import json
import os
import time
from pathlib import Path

from startup import Probe
from stability import competition,pressure
from continuity import timing_tail
from guest_run import stolen_time
from storage import digest

def one(lib, reader, n, workers):
    assert lib.server is None
    lib.reader=reader
    (lib.root/"checkpoint").unlink(missing_ok=True)
    before=pressure()
    steal=stolen_time()
    offset=lib.trace.stat().st_size
    result=dict(reader=reader,trial=n,competitors=workers,size=lib.profile["size"],timeout=False)
    p=Probe()
    try:
        with competition(workers):
            start=lib.start()
            ready=time.monotonic()
            p.key(lib.launch()+"\r",.001)
            while not p.armed:
                assert time.monotonic()-ready<5 and p.pump(.1)
            result["armed_ms"]=(time.monotonic()-ready)*1e3
            p.key("/x",.001)
            p.wait("› x▌",5)
            result["echo_ms"]=(time.monotonic()-ready)*1e3
            try:
                p.wait("Current",max(0,60+start-time.monotonic()))
                p.wait("Archive 2",max(0,60+start-time.monotonic()))
                assert p.vt.text().count("› x▌")==1
                result["current_ms"]=(time.monotonic()-start)*1e3
                if result["current_ms"]>60000:raise AssertionError("Expired")
            except AssertionError as ex:
                if not str(ex).startswith(("Expected 'Current'","Expected 'Archive 2'","Expired")): raise
                result.update(timeout=True,current_ms="Infinity",trace=timing_tail(lib.trace,offset))
            result["stolen_ms"]=stolen_time()-steal
            result["pressure"]={k:v-before[k] for k,v in pressure().items() if k in before}
        if result["timeout"]:
            released=time.monotonic()
            try:
                p.wait("Current",60)
                p.wait("Archive 2")
                result["recovery_ms"]=(time.monotonic()-released)*1e3
                assert p.vt.text().count("› x▌")==1
            except AssertionError:
                result["recovery_ms"]="Infinity"
        p.key("\x04",.1)
        p.shell()
        print(json.dumps({"pressure_trial":result}),flush=True)
    finally:
        p.close()
        lib.stop()
    return result

def measure(lib, launches):
    assert lib.reader=="companion" and lib.profile["storage"]=="DevVM durable 9p"
    assert digest(Path(os.environ["HOARDARR_SWAMP"] if os.getenv("HOARDARR_SWAMP") else "/usr/local/bin/swamp"))==lib.profile["writer_sha256"]
    rows=[]
    try:
        for jobs in (0,4):
            for i in range(launches):
                names=("session","companion")
                for reader in names[::-1] if i%2 else names:
                    rows.append(one(lib,reader,i,jobs))
        assert len(rows)==4*launches
    finally:
        lib.reader="companion"
    return rows

def paired(lib,launches):
    with lib:
        rows=measure(lib,launches)
    print(json.dumps(dict(total=len(rows),timeouts=sum(r["timeout"] for r in rows),
                         comparison_after=lib.profile.get("comparison_after"))),flush=True)
