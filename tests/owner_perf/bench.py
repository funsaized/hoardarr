"""Paired Astra cases. No untrusted request bodies, arguments or credentials go to results."""

from __future__ import annotations

import dataclasses
import datetime
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
DEVICES = (1440, 390)
SEED = 1473121
CANDIDATE_ONLY = {"fault", "expiry", "receipts"}
SECOND_FIXTURE = {"adverse", "receipts"}


@dataclasses.dataclass(frozen=True)
class Trial:
    mode: str
    repeats: int
    width: int = 1440
    condition: str = "healthy"
    seen: bool = False

    @property
    def key(self):
        return f"{self.mode}-{self.width}-{self.condition}"


def both(mode, n, *args, **kwargs):
    return [Trial(mode, n, w, *args, **kwargs) for w in DEVICES]


def stages():
    return {
        "start": both("cold", 5) + both("restart", 5),
        "warm": [Trial("http", 100)] + both("today", 100) + both("traffic", 5),
        "strict": [Trial("strict", 100)],
        "idle": [Trial("idle90", 5), Trial("idle600", 5)],
        "steady": both("navigation", 100) + both("extras", 100),
        "transfer": both("transfer", 100),
        "narrow": [Trial("interactive", 5, w) for w in (320, 820)],
        "write": [
            case for op in ("save", "agent", "operator", "workflow") for case in both(op, 100)
        ],
        "adverse": [
            case
            for op in ("today", "interactive", "transfer", "save")
            for condition in ("blocked", "limited")
            for case in both(op, 100, condition)
        ],
        # A separate pass begins every individual action with current data.
        # The ordinary navigation series retains all mid-session expiries.
        "protected": both("ready", 100),
        # Take idle measurements before an open-loop workload can add
        # different numbers of messages to the two appliances.
        "soak": [Trial("soak" + str(viewers), 1800) for viewers in (0, 1, 4)],
        "load": both("four", 250) + both("four-extras", 25),
        "fault": [Trial("corrupt", 5), Trial("failure", 1)],
        "expiry": [Trial("expiry", 100)],
        "manifest": [Trial("ack", 1)]
        + [
            case
            for condition in ("healthy", "blocked", "limited")
            for case in both("files", 100, condition, seen=True)
        ],
        # The paired manifest cases must repeatedly open the same pinned
        # receipt. Consume 200 distinct arrivals only on the second fixture,
        # after all paired tests have finished. Keep the original seeds.
        "receipts": both("receipt", 100),
    }


def info(result, **fields):
    with (result / "events.jsonl").open("a") as f:
        print(json.dumps(dict(time=time.time_ns() // 1000000, **fields)), file=f)
    print(
        datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        *fields.values(),
        flush=True,
    )


def run_case(guest, result: Path, trial: Trial, index=0):
    result.mkdir(mode=0o700, parents=True, exist_ok=True)
    name = trial.key
    out = result / (name + ".jsonl")
    if out.exists():
        raise FileExistsError("Each case needs a fresh output. Retain failed attempts.")
    info(result, variant=guest.variant, size=guest.size, begin=name, repeats=trial.repeats)
    env = dict(
        os.environ,
        **guest.browser_env(),
        PERF_VARIANT=guest.variant,
        PERF_SEED=str(SEED + index),
        PERF_PACED="1",
        PERF_UNREAD=str(int(guest.size * 0.536) - int(trial.seen)),
    )
    command = [
        "node",
        str(HERE / "browser.cjs"),
        str(guest.port),
        str(guest.size),
        trial.mode,
        str(trial.repeats),
        str(trial.width),
        trial.condition,
    ]
    since = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="astra-host-", dir="/tmp") as tmp, out.open("x") as f:
        # The browser uses no provider hosts. Avoid environment-provided proxies,
        # shell credentials, user profiles or an inherited debug endpoint.
        allowed = {
            "PATH",
            "NODE_PATH",
            "CHROMIUM",
            "LANG",
            "LC_ALL",
            "TZ",
            "PLAYWRIGHT_BROWSERS_PATH",
        }
        clean = {k: v for k, v in env.items() if k in allowed or k.startswith("PERF_")}
        clean.update(HOME=tmp, TMPDIR=tmp, NO_PROXY="127.0.0.1,localhost")
        process = subprocess.run(command, env=clean, stdout=f, stderr=subprocess.DEVNULL)
    elapsed = time.monotonic() - since
    if guest.variant == "candidate":
        guest.trace(result / (name + ".spans"), min(86400, int(elapsed) + 5))
    completed = 0
    errors = 0
    fatal = False
    with out.open() as lines:
        for line in lines:
            row = json.loads(line)
            if row["op"] == "setup":
                continue
            completed += 1
            if row.get("error"):
                errors += 1
                fatal |= row["op"] in (
                    "save",
                    "agent",
                    "workflow",
                    "operator",
                    "return-save",
                    "ack",
                    "receipt",
                ) and (row["error"] != "timeout" or row.get("version") != 1)
    info(
        result,
        variant=guest.variant,
        size=guest.size,
        end=name,
        elapsed=round(elapsed, 2),
        measurements=completed,
        errors=errors,
        code=process.returncode,
    )
    if process.returncode or fatal or not completed:
        raise RuntimeError(
            "Inspect failed case and, for failed writers, the corresponding Swamp report"
        )


def schedule(size):
    """Keep the case seeds fixed even when the order of workloads differs."""
    plan = stages()
    ordinals = {
        trial.key: n
        for n, trial in enumerate((t for group in plan.values() for t in group), start=1)
    }
    order = list(plan)
    if size == 5000:
        # Measure the multi-page catalog with the original 30 unanswered
        # notes. At 500 titles also exercise the accumulated 800 new notes.
        # Both active workloads start with the same 830-note backlog.
        order.remove("write")
        order.insert(order.index("load"), "write")
    for stage in order:
        for trial in plan[stage]:
            yield stage, trial, ordinals[trial.key]


def compare(pair, results, selected=None):
    """Alternate AB then BA. Device, source, sample count and seed stay paired."""
    assert len({guest.size for guest in pair}) == 1
    for stage, trial, ordinal in schedule(pair[0].size):
        if selected and stage not in selected:
            continue
        for guest in pair if ordinal % 2 else pair[::-1]:
            if guest.variant == "baseline" and stage in CANDIDATE_ONLY:
                continue
            out = results / f"{guest.variant}-{guest.size}"
            if stage == "adverse" and trial.mode == "today":
                # This fixture starts on its own fresh appliance. Establish readiness
                # with strict real reads, then start timed visits with a new browser.
                run_case(
                    guest,
                    out,
                    Trial("http", 1, trial.width, "prepare-" + trial.condition),
                    ordinal,
                )
            run_case(guest, out, trial, ordinal)
