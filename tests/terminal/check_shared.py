"""Replay just the captured PTY bytes, without any fixture or socket."""
import hashlib
import json
import re
import subprocess
import sys
import time
from contextlib import ExitStack
from pathlib import Path

from take import Terminal

if not __debug__:
    raise RuntimeError("The cell checker requires Python assertions")

path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("shared.cast")
checks = [
    ("two clients", lambda s: s.count("5000 titles") == 2 and s.count("Current") == 2),
    ("search and browse", lambda s: "› Archive 1" in s and "Library" in s),
    ("both transfers", lambda s: s.count("E01 84%") == 2),
    ("burst and draft", lambda s: s.count("· Cut 1") > 12 and "Keep this for Friday▌" in s),
    ("stalled", lambda s: "E01 94%" in s and "84%" in s),
    ("caught up", lambda s: s.count("E01 96%") == 2),
    ("reconnecting", lambda s: s.count("Reconnecting") == 2 and "Keep this for Friday.▌" in s),
    ("checkpoint", lambda s: s.splitlines()[0].count("Historical") == 2 and "›✓ Archive 5 · Cut 1" in s),
    ("current", lambda s: s.count("E01 97%") == 2 and s.count("Current") >= 2 and
     "›✓ Archive 12 · Cut 1" in s and "›✓ Archive 5 · Cut 1" in s and "Keep this for Friday.▌" in s),
    ("shells", lambda s: s.count(" icanon") >= 4 and s.count(" echo ") >= 4),
    ("restored", lambda s: "[exited]" in s and "demo $" in s),
]
durable = "--durable" in sys.argv
independent = None
if "--panes" in sys.argv:
    if not durable:
        raise ValueError("Use --panes with a durable two-session recording")
    from check_panes import Duet
    independent = Duet()
duet = durable or "--duet" in sys.argv
repair = duet or "--repair" in sys.argv
extended = repair or "--extended" in sys.argv
if duet:
    checks[3:4] = [
        ("two editors", lambda s: "Keep this▌" in s and "Check the▌" in s),
        ("burst and drafts", lambda s: s.count("· Cut 1") > 12 and
         "Keep this for Friday▌" in s and "Check the other film▌?" in s),
    ]
    checks[-2:-2] = [
        ("two cursors", lambda s: "Keep this for Friday.▌" in s and
         "Check the other film▌?" in s and s.splitlines()[0].count("Current") == 2),
    ]
if extended:
    checks[-2:-2] = [
        ("comparison", lambda s: "COMPARE MARKS" in s),
        ("ascending", lambda s: "LIBRARY    4 / 5001" in s and "›✓ Archive 5 · Cut 1" in s),
        ("descending", lambda s: "LIBRARY    4998 / 5001" in s and "›✓ Archive 5 · Cut 1" in s),
        ("small split", lambda s: "Friday evening▌." in s and screen.w == 97),
        ("source offline", lambda s: s.splitlines()[0].count("Stale") == 2 and
         "Friday evening▌." in s and "›✓ Archive 5 · Cut 1" in s),
        ("source restored", lambda s: s.splitlines()[0].count("Current") == 2 and
         "Friday evening▌." in s and "›✓ Archive 5 · Cut 1" in s),
        ("detached", lambda s: "bash-" in s and "›✓ Archive 5" in s),
        ("reopened", lambda s: "Friday evening▌." in s and "›✓ Archive 12 · Cut 1" in s),
        ("last page", lambda s: "5001 / 5001" in s),
        ("first page", lambda s: "LIBRARY    1 / 5001" in s),
    ]
if repair:
    def both(text):
        return lambda s: s.count(text) >= 2 and s.splitlines()[0].count("Current") == 2
    checks[-2:-2] = [
        ("single title", both("Winter · Cut 2")),
        ("notice withheld", lambda s: "Notification withheld" in s and both("Winter · Cut 2")(s)),
        ("reconciled", both("Winter · Cut 3")),
        ("recovery visible", lambda s: "Fresh inventory" in s and both("Winter · Cut 3")(s)),
    ]
if durable:
    checks[:0] = [
        ("shell launch", lambda s: "new-session -s demo" in s),
        ("both openings", lambda s: s.count("██   ██  ██▀") >= 2 and s.count("█") > 160),
    ]
    pause = next(i for i,c in enumerate(checks) if c[0]=="source offline")
    checks.insert(pause, ("dated progress in split", lambda s:
        screen.w == 97 and "Friday evening▌." in s and "Sort · delivery" in s and
        s.count("Saved ") >= 2 and "97%  Saved " in s and "›✓ Archive 5 · Cut 1" in s))
    pause += 1
    checks.insert(pause,("source paused",lambda s: "Catalog source paused" in s))
dated = {"reconnecting":"Reconnecting", "checkpoint":"Historical", "source offline":"Stale"}
events = {}
frames = {}
seconds = size = 0
resizes = []
started = time.monotonic()
with ExitStack() as stack, path.open() as stream:
    header = json.loads(next(stream))
    assert header["version"] == 3
    screen = Terminal(header["term"]["cols"], header["term"]["rows"])
    replay = None
    if "--realtime" in sys.argv:
        replay = stack.enter_context(subprocess.Popen(
            [sys.executable, Path(__file__).with_name("take.py"), "play", path],
            stdout=subprocess.PIPE))
    for ordinal, (delay, kind, value) in enumerate(map(json.loads, stream), 1):
        assert delay >= 0
        seconds += delay
        if kind == "r":
            resizes.append(value)
            screen.resize(*map(int, value.split("x")))
            continue
        assert kind == "o"
        raw = value.encode()
        if replay:
            output = replay.stdout.read(len(raw))
            assert raw == output, ("Playback changed bytes",ordinal)
            raw = output
        screen.feed(raw)
        if independent:
            independent.observe(screen,ordinal,seconds)
        size += len(raw)
        # A single terminal write can finish a draft and show its dated
        # progress. Requiring another redraw would miss an unchanged screen.
        cells = screen.text()
        while checks and checks[0][1](cells):
            name, _ = checks.pop(0)
            if durable and name in dated:
                stamp = r" (?:\d{2}:\d{2}:\d{2}Z|\d{4}-\d{2}-\d{2})"
                assert len(re.findall(dated[name]+stamp,cells.splitlines()[0])) == 2
            frames[name] = ordinal
            events[name] = round(seconds, 3)
    if replay:
        assert not replay.stdout.read(1) and replay.wait() == 0
assert not checks, (events, checks[0][0])
if durable:
    assert 0 <= events["source offline"] - events["source paused"] <= 20.25
    assert re.search(r"\[exited\]\s+demo \$", screen.text())
assert resizes == ["165x28", "173x30"] + (["97x15", "173x30"] if extended else [])
result = dict(seconds=round(seconds, 3), size=size, events=events,
              sha256=hashlib.sha256(path.read_bytes()).hexdigest())
if durable:
    result["frames"] = frames
if independent:
    result["panes"] = independent.finish()
if replay:
    result["replay_s"] = round(time.monotonic()-started,3)
    assert result["replay_s"] >= result["seconds"]
print(json.dumps(result, indent=2))
