"""Additional reader checks on a disposable guest or container, with one fresh seed."""
import json
import time


def continuity(lib, count):
    """Exercise the real expiry window first, before either parked-session update."""
    from expiry import outages
    from returns import measure

    with lib:
        first = outages(lib, count)
        print(json.dumps(first), flush=True)
        lib.stop()
        if lib.reader == "paged":
            # The outage exercise temporarily changes only the fixture's
            # launcher. Return to the exact executable for the return test.
            lib.env["HOARDARR_SWAMP"] = lib.official
        before = lib.reads()
        returns = measure(lib, lib.profile["size"], count)
    print(json.dumps(dict(returns, reads=lib.reads() - before,
                          evidence=lib.evidence(),
                          comparison_after=lib.profile["comparison_after"])), flush=True)


def timing_tail(trace, offset):
    """Keep only numeric service timings from this load condition."""
    stages = {"startup", "worker", "launch", "page", "hint", "inventory", "reconcile",
              "index", "failure", "discard", "target", "publish", "restore", "evidence"}
    with trace.open("rb") as log:
        log.seek(offset)
        rows = []
        for line in log:
            if not line.startswith(b'{"perf":') or not line.endswith(b"\n"):
                continue
            event = json.loads(line)
            if event.get("stage") in stages:
                rows.append(dict(stage=event["stage"], **{
                    key: event[key] for key in ("at", "ms", "observed", "rows", "depth")
                    if type(event.get(key)) in (float, int)}))
        return rows[-40:]


def after_timeout(lib, offset, start, jobs, initial):
    """Observe recovery on the same service after releasing the CPU workers."""
    from stability import pressure
    from startup import Probe

    released = time.monotonic()
    result = dict(competitors=jobs, timeouts=1, elapsed="Infinity",
                  condition_ms=round(1000*(released-start), 3),
                  delta={k: v-initial[k] for k, v in pressure().items() if k in initial},
                  at_release=timing_tail(lib.trace, offset), recovered=False)
    p = Probe()
    try:
        p.key(lib.launch()+"\r", .02)
        p.wait("Current", 60)
        p.wait("Archive 2")
        result.update(recovered=True, recovery_ms=round(1000*(time.monotonic()-released), 3))
        p.key("\x04", .02)
        p.shell()
    finally:
        p.close()
        result["after_release"] = timing_tail(lib.trace, offset)
        if result["recovered"]:
            result["cumulative_evidence"] = lib.evidence()
        print(json.dumps(dict(scheduling_timeout=result)), flush=True)


def scheduling(lib, count):
    """Vary CPU competition on four CPUs with the same guest or container storage."""
    from guest_run import stolen_time
    from stability import competition, measure, pressure

    steal = stolen_time if lib.profile["storage"] == "DevVM durable 9p" else None
    with lib:
        for jobs in (0, 4):
            before = lib.reads()
            offset = lib.trace.stat().st_size
            start, initial = time.monotonic(), pressure()
            try:
                with competition(jobs):
                    data = measure(lib.profile["size"], count, jobs, fixture=lib,guest_steal=steal)
            except AssertionError as exc:
                if str(exc).startswith("Expected 'Current'") and lib.server.poll() is None:
                    after_timeout(lib, offset, start, jobs, initial)
                raise
            lib.stop()
            print(json.dumps(dict(data, reads=lib.reads() - before,
                                  evidence=lib.evidence())), flush=True)
