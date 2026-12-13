"""Export only allowlisted timings. Never emit diagnostics or command output."""

import json
import math
from pathlib import Path
import re
import subprocess
import sys

assert not Path("/etc/hoardarr/instance.json").exists()
assert Path("/run/systemd/system/astra-perf-board.service").stat().st_uid == 0
stages = set(
    (
        "http owner serialize queue shared socket activation cli launch page decode join "
        "validate compare notice catalog policy live miss hit available discard write conflict "
        "operation transfer reconcile loop failure inventory target publish restore save refresh "
        "index history brief artwork stats agent startup deadline commit standby"
    ).split()
)
numbers = set(
    "at ms rows bytes children depth generation status delay clients committed created".split()
)
since = int(sys.argv[1])
assert 0 < since <= 86400
args = [
    "sudo",
    "-n",
    "journalctl",
    "--quiet",
    "-b",
    "-o",
    "cat",
    "-u",
    "astra-perf-board*",
    "--since",
    f"-{since} seconds",
]
with subprocess.Popen(args, stdout=subprocess.PIPE) as process:
    for line in process.stdout:
        if len(line) > 1024:
            continue
        try:
            event = json.loads(line)
            if event.get("perf") != 1 or event.get("stage") not in stages:
                continue
            record = {
                k: v
                for k, v in event.items()
                if k in numbers and type(v) in (int, float) and math.isfinite(v)
            }
            record["stage"] = event["stage"]
            if re.fullmatch(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", event.get("id", "")):
                record["id"] = event["id"]
            if "at" in record:
                print(json.dumps(record, separators=(",", ":")))
        except (ValueError, TypeError, AttributeError):
            pass
    assert process.wait() == 0
