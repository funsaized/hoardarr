"""Recheck read-only SSH draft testimony after the synthetic service has gone."""
import argparse
import hashlib
import json
from pathlib import Path
import random
import re
import string

from release_evidence import digest, regular, require
from take import Terminal


def cells(path, expected):
    terminal = Terminal()
    current, prompt, closed = False, False, False
    ends = []
    with path.open() as stream:
        header = json.loads(next(stream))
        require(header["version"] == 3 and header["term"] == dict(cols=80, rows=24, type="xterm-256color"),
                "Unexpected draft recording")
        for event in stream:
            seconds, kind, raw = json.loads(event)
            require(kind == "o" and seconds >= 0, "Unexpected draft event")
            terminal.feed(raw.encode())
            text = terminal.text()
            if "Archive 2" in text and "Current" in text:
                current = True
            suffix = re.search(r"│› ([a-z]+)▌", text)
            if suffix and current and (not ends or ends[-1] != suffix[1]):
                ends.append(suffix[1])
            if ends and "demo $" in text and "Archive 2" not in text and not suffix:
                prompt = True
            if prompt and "demo $ exit" in text:
                closed = True
    require(current and closed and len(ends) >= len(expected), "Incomplete launch or exit")
    for value, visible in zip(expected, ends[-len(expected):], strict=True):
        # The editor shows the last line of the draft at 80 columns.
        require(len(visible) >= 6 and value.endswith(visible), "Unexpected draft at cursor")
    return dict(sha256=digest(path), distinct_cell_changes=len(ends),
                visible=[len(v) for v in ends[-len(expected):]])


def check(base, n):
    proof = []
    for size in (500, 5000):
        log = regular(base, f"logs/draftssh{n}-{size}")
        rows = log.read_text().splitlines()
        run = Path(rows[0]).name
        require(re.fullmatch(r"r\.[a-zA-Z0-9]{8}", run), "Unknown SSH run")
        labels = set()
        for line in rows[1:]:
            obs = json.loads(line)
            mode, rtt = obs["mode"], obs["rtt_ms"]
            require(mode in ("draft", "draft-mux") and rtt in (80, 160)
                    and (mode, rtt) not in labels, "Invalid SSH matrix row")
            labels.add((mode, rtt))
            rng = random.Random(1473121 + size + rtt)
            first = "".join(rng.choices(string.ascii_lowercase, k=1000))
            second = first + "verified"
            require(obs["size"] == size and obs["bytes"] == len(first) and obs["cluster"] == 34
                    and obs["first"] == hashlib.sha256(first.encode()).hexdigest()
                    and obs["extended"] == hashlib.sha256(second.encode()).hexdigest(),
                    "Draft, cursor or resumed text changed")
            path = f"{run}/drafts/{size}-{mode}-{rtt}"
            saved = cells(regular(base, path + ".cast"), [first])
            restored = cells(regular(base, path + "-again.cast"), [first, second])
            proof.append(dict(**obs, saved=saved, restored=restored))
        require(len(labels) == 4, "Missing SSH run")
    return proof


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("base", type=Path)
    p.add_argument("n", choices=["7", "8"])
    args = p.parse_args()
    print(json.dumps(check(args.base, args.n), sort_keys=True, indent=2))
