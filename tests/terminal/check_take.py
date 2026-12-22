"""Verify the saved asciicast independently of the driver and demo session files."""
from hashlib import sha256
import json
from pathlib import Path
import sys

from take import Terminal

path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("friday.cast")
lines = iter(path.read_text().splitlines())
header = json.loads(next(lines))
assert header["version"] == 3
screen = Terminal(header["term"]["cols"], header["term"]["rows"])
elapsed = size = launched = restored = receipts = 0
events = {}
sizes = []
digest = sha256(b"Hoardarr Demo\nRadio Salt (1986)\nSynthetic test bytes only.\n").hexdigest()
first = None
on_receipt = False
for delay, kind, body in map(json.loads, lines):
    elapsed += delay
    if kind == "r":
        sizes.append(body)
        screen.resize(*map(int, body.split("x")))
        continue
    assert kind == "o"
    raw = body.encode()
    size += len(raw)
    screen.feed(raw)
    text = screen.text()
    if "terminal/hoardarr --session" in text and first is None:
        first = elapsed
    launched += body.count("\x1b[?1049h")
    restored += body.count("\x1b[?1049l")
    for marker in ("Demo", "› Radio Salt▌", "1 local match", "See sources and selection reasons", "Detail / Tonight", "FRIDAY PICK", "Ask about August in Reverse", "FILMSTRIP", "Ask about North Quay", "42 seeds", "21 seeds", "Live · 2 arrivals", "a Ask about The Snow Line", "Response lost",
                   "SOUTH locked once", "100% · Seeding", "Copy failed", "Published · checking",
                   "1978 accepted"):
        if marker in text:
            events.setdefault(marker, round(elapsed - first, 3))
    verified = digest in text and "Manifest SHA-256" in text and "59 real test bytes" in text
    if verified and not on_receipt:
        assert "SOUTH" in text
        receipts += 1
    on_receipt = verified

# The reduced-motion option must travel across both later shell launches.
assert path.read_text().count("--motion Still") == 3
assert len(events) == 19, events
assert receipts == 4 and launched == restored == 6, (receipts, launched, restored)
assert sizes == ["120x36", "80x24", "120x36", "80x24", "48x14", "80x24"] * 2
assert "demo $" in screen.text()
print(json.dumps(dict(duration_s=round(elapsed, 3), bytes=size, resizes=sizes,
                      launches=launched, restored=restored, receipts=receipts,
                      first_seen_s=events, sha256=sha256(path.read_bytes()).hexdigest()), indent=2))
