#!/usr/bin/env python3
"""Drop the writer notice and freeze only the advisory reply from the real session."""
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys


def filter_frame(frame, first, previous):
    """Inventory, body and handshake bytes must be identical to Swamp's output."""
    if not frame.startswith(b'{"hint":'):
        return frame, first, previous, b""
    if not re.fullmatch(rb'\{"hint":"[a-f0-9]{64}"\}\n', frame):
        raise ValueError("Expected an opaque change hint")
    event = b"1" if previous is None else b"+" if frame != previous else b"="
    return first or frame, first or frame, frame, event


def relay():
    """Relay the read pipe only inside a disposable fixture. Persist counts, never payloads."""
    folder = Path.cwd()
    root = folder.parent
    args = ["data", "query", "--session", "--json"]
    if (not __debug__ or sys.argv[1:] != args or folder.name != "control"
            or not re.fullmatch(r"/tmp/terminal-qa-[\w-]+", str(root))
            or root.stat().st_uid != os.getuid() or root.stat().st_mode & 0o777 != 0o700
            or {name for _,name in socket.if_nameindex()} - {"lo"}):
        raise ValueError("Expected an isolated demo")
    executable = Path(os.environ["TERMINAL_TEST_HINT_BINARY"])
    pin = json.loads((Path(__file__).resolve().parents[2]/"deploy/devvm/pins.json").read_text())
    with executable.open("rb") as program:
        if hashlib.file_digest(program,"sha256").hexdigest() != pin["swamp"]["reader"]["sha256"]:
            raise ValueError("Expected the pinned companion")
    first = previous = None
    with (root/"hint-events").open("xb",buffering=0) as log, subprocess.Popen(
            [executable,*args], stdout=subprocess.PIPE) as child:
        for frame in child.stdout:
            result, first, previous, event = filter_frame(frame, first, previous)
            if event:
                log.write(event)
            sys.stdout.buffer.write(result)
            sys.stdout.buffer.flush()
        return child.wait()


def measure(lib, count):
    from benchmark import paint, quantiles
    from recovery import check
    from shared import Take
    assert lib.reader == "companion" and not lib.revisions
    # The writer and initial oracle are already running. Only the test
    # service launches this extra process, which forwards all its requests.
    lib.env["TERMINAL_TEST_HINT_BINARY"] = lib.session_path
    lib.session_path = str(Path(__file__).resolve())
    lib.start()
    pane = Take()
    rows = []
    try:
        pane.key(lib.launch()+"\r",.02)
        pane.wait("Current",60)
        pane.wait("Archive 2")
        prior = check(lib)
        for cut in range(1001,1001+count):
            start, write, ack, cells = paint(lib,pane,"single",cut,notify=False)
            page = check(lib)
            assert prior["revision"] != page["revision"]
            assert page["items"][0]["key"] == "m-1"
            assert f"Winter · Cut {cut}" in page["items"][0]["title"]
            prior = page
            rows.append([round(1000*(t-start),3) for t in (write,ack,cells)])
            if len(rows)%10 == 0:
                print("Unannounced writes",len(rows),file=sys.stderr,flush=True)
        pane.key("\x04",.01)
        pane.shell()
    finally:
        pane.close()
    lib.stop()
    events = (lib.root/"hint-events").read_bytes()
    reads = lib.reads()
    assert events.count(b"1")==1 and events.count(b"+") >= count
    assert not reads["notice"] and reads["processes"]==1 and reads["target"]>=count
    return dict(size=lib.profile["size"],reader=lib.reader,
                hint_loss=dict(hidden_changes=events.count(b"+"), relayed_hints=len(events),
                               distinct_delivered=1,fields=["written","ack","current_cells"],
                               samples_ms=rows, latency_ms=quantiles([p-w for w,_,p in rows])),
                evidence=lib.evidence(),reads=reads)


def probe(lib, count):
    with lib:
        result = measure(lib,count)
    print(json.dumps(dict(result,comparison_after=lib.profile["comparison_after"])),flush=True)


if __name__ == "__main__":
    sys.exit(relay())
