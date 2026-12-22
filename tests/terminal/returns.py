"""Park independent marked rows and mid-edit cursors. Return warm and after replacement."""
import argparse
import json
import os
import sys
import time

from benchmark import quantiles
from shared import Library, Take, clock, DOWN, ESC


def exercise(lib, intervals, count=1):
    lib.start()
    if hasattr(lib, "evidence"):
        # Parking is setup, before either timed return. The real CLI's cold
        # launch has its own clock in the startup benchmark.
        from recovery import check
        assert check(lib)["items"][0]["key"] == "m-1"
    p = Take()
    observations = []
    try:
        def detach():
            p.key(ESC, .10)
            p.key("q", .05)
            p.shell()
            return clock()

        # One viewer at a time. Overlap only the time spent detached. Each
        # name owns its own cursor and draft and waits at least the stated time.
        saved = []
        for n in range(count):
            name = f"returner-{n}"
            draft = f"Return {n} later"
            p.key(lib.launch(name)+"\r", .05)
            p.wait("Current")
            p.key("3b", .02)
            p.wait("LIBRARY")
            p.key(DOWN*35+" ", .02)
            p.wait("›✓ Archive 36")
            p.key("a"+draft+"."+ESC+"[D", .02)
            p.wait(draft+"▌.")
            saved.append((name, draft, detach()))
        for i, delay in enumerate(intervals):
            lib.update(burst=i+1)
            parked_again = []
            for name, draft, parked in saved:
                time.sleep(max(0, parked+delay-clock()))
                t = clock()
                if i:
                    lib.stop()
                    lib.start()
                os.write(p.fd, (lib.launch(name)+"\r").encode())
                # Keep the five-second timeout as a miss. Continue watching
                # this exact session so we can verify its mark and draft.
                try:
                    p.wait("Current", 5)
                    timeout=False
                except AssertionError as error:
                    if not str(error).startswith("Expected 'Current'"):
                        raise
                    timeout=True
                    print("Return timeout",delay,name,file=sys.stderr,flush=True)
                    p.wait("Current",55)
                p.wait("›✓ Archive 36 · Cut "+str(i+1))
                selected = clock()
                os.write(p.fd, b"a")
                p.wait(draft+"▌.")
                observations.append(dict(parked_s=round(t-parked,3), restart=bool(i),
                                         deadline_ms=5000,timeout=timeout,
                                         selection_ms=round((selected-t)*1000,3),
                                         draft_ms=round((clock()-t)*1000,3)))
                parked_again.append((name,draft,detach()))
            saved = parked_again
        return observations
    except BaseException:
        print(json.dumps(dict(failed="return",elapsed="Infinity",completed=observations)),file=sys.stderr)
        raise
    finally:
        p.close()


def measure(lib, size, count, intervals=(90,600)):
    runs = exercise(lib, intervals, count)
    paths = {}
    for i, delay in enumerate(intervals):
        arm = [r for r in runs if r["restart"] == bool(i)]
        assert len(arm)==count and all(r["parked_s"]>=delay for r in arm)
        paths[str(delay)] = {k:quantiles([r[k] for r in arm])
                             for k in ("parked_s","selection_ms","draft_ms")}
    return dict(size=size,reader=lib.reader,returns=runs,paths=paths)


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("size",type=int,choices=(500,5000))
    parser.add_argument("--count",type=int,default=1)
    parser.add_argument("--smoke",action="store_true")
    parser.add_argument("--paged",action="store_true")
    options = parser.parse_args()
    assert 1 <= options.count <= 100
    intervals = [2,3] if options.smoke else [90,600]
    with Library(options.size, "paged" if options.paged else "session") as lib:
        print(json.dumps(measure(lib,options.size,options.count,intervals)))
