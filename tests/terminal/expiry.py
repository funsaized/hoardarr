"""Exercise unavailable readers through expiry, including a blocked session pipe."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime
import math
from pathlib import Path
import json
import os
import select
import sys
import time

from benchmark import quantiles
from faults import dial, get, request, wire
from shared import Library, Take, clock


@contextmanager
def unavailable(lib, launcher):
    if launcher is None:
        from record_shared import stalled_source
        with stalled_source(lib):
            yield
    else:
        # The page reader has no long-lived process. Withdraw only the
        # private test link and keep the repository and executable intact.
        assert launcher.is_symlink() and launcher.readlink() == Path(lib.official)
        launcher.unlink()
        try:
            yield
        finally:
            launcher.symlink_to(lib.official)


def query_age(lib):
    from record_shared import query_child
    while True:
        pid = query_child(lib)
        try:
            stat = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        except (FileNotFoundError, ProcessLookupError):
            continue
        assert int(stat[1]) == lib.server.pid
        return time.clock_gettime(time.CLOCK_BOOTTIME) - int(stat[19]) / os.sysconf("SC_CLK_TCK")


def await_rotation(lib, pane):
    """Start a 20s pipe stall only on a process that can live through that stall."""
    # QuerySession rotates at 25 minutes. Stopping a retiring PID does
    # not stop its successor. Observe the normal rotation between trials,
    # with the terminal still connected. Never restart or change its TTL.
    start = clock()
    with lib.trace.open() as trace:
        trace.seek(0, 2)
        if query_age(lib) < 25 * 60 - 30:
            return None
        launched = False
        published = None
        while clock() - start < 75:
            assert pane.pump(.1)
            for line in trace:
                if not line.startswith('{"perf":'):
                    continue
                event = json.loads(line)
                stage = event["stage"]
                if stage == "launch":
                    launched = True
                if launched and stage == "publish":
                    published = event["observed"]
                # A quiet comparison may legitimately renew the service
                # without sending a new reading to the attached terminal.
                # Start this trial only after both clocks agree again.
                if stage == "evidence" and published is not None and event["observed"] == published:
                    assert query_age(lib) < 60
                    pane.wait("Current")
                    return round(1000 * (clock() - start), 3)
    raise TimeoutError("No healthy inventory after scheduled query session rotation")


def expiry_lags(expires, offset, wall, monotonic):
    """The earlier of the two deadlines is binding. Retain both readings."""
    utc = wall * 1000 - expires
    elapsed = (monotonic + offset) * 1000 - expires
    return max(utc, elapsed), [round(utc,3),round(elapsed,3)]


def strict_deadline(displayed, records):
    """An equal inventory can renew the service without repainting the older page."""
    latest = displayed
    for line in records:
        if line.startswith('{"perf":') and '"stage":"publish"' in line:
            event = json.loads(line)
            if "observed" in event:
                assert type(event["observed"]) is int and event["observed"] <= event["at"]
                latest = max(latest, event["observed"])
    return latest + 20000


def blocked_until(strict, stopped):
    """Also expire a comparison started before the query process stopped."""
    # The observation starts before the inventory. If we stop its process
    # during that read, it has no publish event yet. Keep the source stopped
    # for a whole lease on both clocks, without changing the paint deadline.
    return strict if stopped is None else max(strict, math.ceil(max(stopped)) + 20000)


def outages(lib, count):
    """Disable the test reader, preserving the real lease and socket."""
    from storage import clock_sample
    launcher = None
    if lib.reader == "paged":
        launcher = lib.root / "test-page-reader"
        launcher.symlink_to(lib.official)
        lib.env["HOARDARR_SWAMP"] = str(launcher)
    lib.start()
    p = Take()
    trials = []
    deadlines = []
    strict_checks = []
    hold_deadlines = []
    rotations = []
    try:
        p.key(lib.launch("outage") + "\r", .05)
        p.wait("Current", 60)
        p.wait("Archive 2")
        p.key("aWaiting", .06)
        p.wait("Waiting▌")
        with lib.trace.open() as trace:
            for i in range(count):
                if not launcher:
                    delay = await_rotation(lib, p)
                    if delay is not None:
                        rotations.append(dict(before_trial=i+1, wait_ms=delay))
                with dial(lib) as sock, sock.makefile("rb") as stream:
                    sock.sendall(wire(op="subscribe"))
                    assert get(stream)["kind"] == "ready"
                    with unavailable(lib, launcher):
                        p.hold(.1)
                        _, offset, _ = clock_sample()
                        stopped = None if launcher else (time.time_ns()/1e6, (clock()+offset)*1000)
                        before = trace.readlines()
                        sent = [json.loads(line)["observed"] for line in before
                                if line.startswith('{"perf":') and '"stage":"evidence"' in line]
                        assert sent and "Current" in p.vt.text()
                        observed = sent[-1]
                        expires = observed + 20000
                        p.wait("Stale", 22)
                        lag, clocks = expiry_lags(expires, offset, time.time(), clock())
                        deadlines.append(clocks)
                        assert "Waiting▌" in p.vt.text() and "Current" not in p.vt.text()
                        assert "Archive 2" in p.vt.text()
                        if not launcher:
                            # A still-connected client can reserve one local
                            # frame to send the dated cells. Keep the original
                            # source deadline for strict reads and recovery.
                            assert lag >= -41
                        # Check the badge against the original displayed
                        # evidence above. A later complete inventory can have
                        # a separate lease. Keep the reader stopped through
                        # both of its deadlines before sending the strict read.
                        strict = strict_deadline(observed, before + trace.readlines())
                        hold_until = blocked_until(strict, stopped)
                        hold_deadlines.append(hold_until)
                        _, remaining = expiry_lags(hold_until, offset, time.time(), clock())
                        p.hold(max(0, .1-min(remaining)/1000))
                        sent_at = time.time_ns()/1e6
                        elapsed_at = (clock()+offset)*1000
                        assert min(sent_at, elapsed_at) >= hold_until
                        strict_checks.append([observed, strict-20000, sent_at, elapsed_at])
                        assert "Stale" in p.vt.text() and "Current" not in p.vt.text()
                        sock.sendall(request("Winter"))
                        # A strict response while the source is still blocked
                        # cannot be Current. Discard any heartbeat first.
                        if launcher:
                            assert get(stream)["kind"] == "unavailable"
                        else:
                            while select.select([sock],[],[],.08)[0]:
                                packet = json.loads(stream.readline())
                                assert packet["kind"] in ("heartbeat","catalog"), (
                                    packet["kind"], packet.get("freshness"), packet.get("observedAt"),
                                    observed, expires, time.time_ns()/1e6)
                        p.key(".",.025)
                        p.wait("Waiting.▌")
                        assert "Stale" in p.vt.text()
                        resumed = clock()
                    p.wait("Current", 10)
                    visible = clock()
                    if launcher:
                        sock.sendall(request("Winter"))
                    page = get(stream)
                    assert page["freshness"] == "current" and page["items"][0]["key"] == "m-1"
                    confirmed = round(datetime.fromisoformat(page["observedAt"]).timestamp()*1000)
                    strict_checks[-1].append(confirmed)
                    assert confirmed >= hold_until, (confirmed, strict, hold_until)
                    assert "Waiting.▌" in p.vt.text() and "Archive 2" in p.vt.text()
                    trials.append([round(lag,3),round(1000*(visible-resumed),3),
                                   round(1000*(clock()-resumed),3)])
                    p.key("\x7f",.025)
                    p.wait("Waiting▌")
                    if not (i+1)%10:
                        print("outages",i+1,file=sys.stderr,flush=True)
        return dict(reader=lib.reader,size=lib.profile["size"],samples=trials,rotations=rotations,
                    deadline_lags_ms=deadlines,strict_checks_ms=strict_checks,hold_deadlines_ms=hold_deadlines,
                    fault="missing launcher" if launcher else "paused query process",
                    stale_after_expiry_ms=quantiles([t[0] for t in trials]),
                    recovery_cells_ms=quantiles([t[1] for t in trials]),
                    strict_recovery_ms=quantiles([t[2] for t in trials]),
                    reads=lib.reads(),evidence=lib.evidence())
    except BaseException:
        print(json.dumps(dict(failed="source_expiry",elapsed="Infinity",completed=trials,
                              deadline_lags_ms=deadlines,strict_checks_ms=strict_checks,
                              hold_deadlines_ms=hold_deadlines,rotations=rotations)),
              file=sys.stderr,flush=True)
        raise
    finally:
        p.key("\x04",.05)
        p.shell()
        p.close()


def exercise(size):
    with Library(size) as lib:
        lib.start()
        p = Take()
        try:
            p.key(lib.launch("expiry") + "\r", .05)
            p.wait("Current")
            p.wait("Archive 2")
            with dial(lib) as s, s.makefile("rb") as stream:
                s.settimeout(70)
                s.sendall(wire(op="subscribe") + request("Winter"))
                assert get(stream)["kind"] == "ready"
                first = get(stream)
                assert first["freshness"] == "current"
                expires = datetime.fromisoformat(first["observedAt"]).timestamp() + 20
                began = lib.update(delay=65000, single=9)
                p.key("aWhile waiting", .1)
                p.wait("Stale", 22)
                lag = 1000 * (time.time() - expires)
                assert "Archive 2" in p.vt.text() and "While waiting▌" in p.vt.text()
                assert "Current" not in p.vt.text()
                # A second read should fail closed once the blocked pipe times out.
                # Keep the source unavailable until both viewers have seen the failure.
                lib.update(delay=0, offline=True)
                with ThreadPoolExecutor(1) as pool:
                    failed = pool.submit(get, stream)
                    while not failed.done():
                        assert p.pump(.05)
                        assert "Current" not in p.vt.text() and "Archive 2" in p.vt.text()
                    assert failed.result()["kind"] == "unavailable"
                timeout = clock() - began
                assert 59 < timeout < 65
                os.write(p.fd, b".")
                p.wait("While waiting.▌")
                t = lib.update(offline=False)
                p.wait("Current", 3)
                p.wait("Winter · Cut 9")
                assert "While waiting.▌" in p.vt.text()
                while True:
                    frame = get(stream)
                    if frame["kind"] != "unavailable":
                        break
                assert frame["freshness"] == "current" and frame["revision"] != first["revision"]
                assert "Cut 9" in frame["items"][0]["title"]
                return dict(size=size, stale_after_expiry_ms=round(lag, 3),
                            timeout_s=round(timeout, 3), strict_recovery_ms=round(1000*(clock()-t), 3))
        finally:
            p.key("\x04", .05)
            p.shell()
            p.close()


if __name__ == "__main__":
    with ThreadPoolExecutor(2) as pool:
        for result in pool.map(exercise, (500, 5000)):
            print(json.dumps(result), flush=True)
