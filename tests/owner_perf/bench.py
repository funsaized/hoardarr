"""Frozen Astra workload schedule for verification of archived comparisons."""

from __future__ import annotations

import dataclasses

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
