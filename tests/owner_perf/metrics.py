"""Nearest-rank gates for redacted timing rows. A timeout occupies an infinite rank."""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass
import math
from statistics import median

NORMAL = {
    "library": 200,
    "all": 200,
    "search": 200,
    "detail": 200,
    "back": 100,
    "forward": 100,
    "repeat": 100,
    "clear": 200,
    "shelf": 200,
    "next": 200,
    "previous": 200,
    "activity": 200,
    "transfers": 200,
    "today": 100,
}
EXTRAS = {
    "activity": 200,
    "transfers": 200,
    "today": 100,
    "discover": 500,
    "ask": 500,
    "stats": 500,
}
HISTORY = {"back": 3}
LOAD = {"four", "four-extras"}
WRITERS = {"save", "agent", "operator", "workflow"}


@dataclass(frozen=True)
class Metric:
    op: str
    field: str
    minimum: int
    limit: int | None = None
    protect: bool = False
    every: bool = False
    tail: bool = False


def expected(trial):
    mode = trial.mode
    n = trial.repeats
    if mode in ("cold", "corrupt", "restart", "today", "traffic"):
        if mode in ("today", "traffic"):
            yield Metric(mode, "usable", n, 500, protect=mode == "today")
            yield Metric(mode, "prior", n)
        elif mode == "restart":
            yield Metric(mode, "prior", n, 1000, every=True)
            yield Metric(mode, "usable", n, 3000, every=True)
        else:
            yield Metric(mode, "usable", n, every=True)
    elif mode.startswith("idle"):
        yield Metric(mode, "prior", n, 250, every=True)
        yield Metric(mode, "usable", n, 2000, every=True)
        yield Metric("return-save", "onDisk", n, 2000, every=True)
        yield Metric("return-save", "durable", n, 2000, every=True)
    elif mode == "http":
        for op in ("home", "shelf", "find", "transfers", "latest"):
            yield Metric(op, "ms", n, 50)
    elif mode in ("strict", "expiry"):
        yield Metric("due", "ms", n, 1000)
    elif mode == "transfer":
        yield Metric(mode, "ms", n, 5000)
        yield Metric(mode, "observation", n, 250)
    elif mode in WRITERS:
        if mode == "save":
            yield Metric(mode, "pending", n, 100)
            yield Metric(mode, "onDisk", n, 2000)
            yield Metric(mode, "durable", n, 2000)
            yield Metric(mode, "accepted", n, 2000)
        else:
            yield Metric(mode, "writer", n)
        yield Metric(mode, "ms", n, 1000 if mode == "save" else 2000)
        yield Metric(mode, "completion", n)
    elif mode == "files":
        yield Metric("files", "ms", n, 500)
    elif mode == "receipt":
        yield Metric("files", "ms", n, 500)
        yield Metric(mode, "durable", n, 2000)
    elif mode == "ack":
        yield Metric("ack", "durable", n, 2000, every=True)
    elif mode in {"navigation", "ready", "extras", "interactive", *LOAD}:
        budget = dict(NORMAL) if mode != "extras" and mode != "four-extras" else {}
        if mode not in ("navigation", "ready", "four"):
            budget.update(EXTRAS)
        multi = mode in LOAD
        for op, limit in budget.items():
            yield Metric(
                op,
                "ms",
                (4 if multi else 1) * n * HISTORY.get(op, 1),
                limit * (2 if multi else 1),
                protect=mode in ("navigation", "ready"),
                tail=mode == "four" and op in NORMAL,
            )


def number(v):
    return type(v) in (int, float) and math.isfinite(v)


def ms(value):
    return round(value, 3) if number(value) else None


def rank(sorted_values, percentile):
    if not sorted_values:
        return None
    return sorted_values[math.ceil(percentile * len(sorted_values) / 100) - 1]


def stats(values, minimum=1):
    ranked = sorted(v if number(v) else math.inf for v in values)
    return dict(
        n=len(values),
        missing=max(0, minimum - len(values)),
        errors=sum(not number(v) for v in values),
        p50=ms(rank(ranked, 50)),
        p95=ms(rank(ranked, 95)),
        p99=ms(rank(ranked, 99)),
        worst=ms(rank(ranked, 100)),
    )


def summarize(rows, metric, variant):
    subset = [r for r in rows if r["op"] == metric.op]
    if variant == "baseline" and metric.op == "ack":
        # An unread click on frozen Astra may time out before a mark is sent
        # or before its confirmation is visible. The independent mark count
        # cannot tell us the HTTP time. Keep each such input at infinite rank.
        def visit(row):
            return row.get("segment", 1), row["index"]

        measured = {visit(r) for r in subset}
        subset += [
            r for r in rows
            if r["op"] == "files" and r.get("mode") == "ack"
            and (r.get("input") is True or number(r.get("issued"))) and visit(r) not in measured
        ]
        subset.sort(key=visit)
    # A missed replication deadline does not erase evidence of a separately
    # verified save. Invalid versions, rejected requests and missing fields do.
    values = []
    for r in subset:
        good = not r.get("error")
        if metric.op == "save" and metric.field in ("pending", "onDisk", "durable", "accepted"):
            good = (
                r.get("error") in (None, "timeout")
                and r.get("version") == 1
                and r.get("status") == 200
            )
        if metric.op in WRITERS:
            good &= r.get("version") == 1 and (variant == "baseline" or number(r.get("commit")))
        value = r.get(metric.field)
        values.append(value if good and number(value) and value >= 0 else None)
    result = stats(values, metric.minimum)
    if metric.field == "ms" and any(r.get("error") == "expired" for r in subset):
        # A successful HTTP exchange with a policy that expired in the
        # queue is useful diagnostic evidence, never a usability pass.
        result["wire"] = stats([r.get("ms") if r.get("status") == 200 else None for r in subset])
        result["expired"] = sum(r.get("error") == "expired" for r in subset)
    if metric.every:
        result["trials"] = [ms(v) for v in values]
        # Keep an aborted request at an infinite rank even when an automatic
        # retry eventually succeeded. The time to that first correct frame
        # still bounds the paired cold-start comparison from below. No such
        # credit is available for a candidate failure or an unverified frame.
        if variant == "baseline" and metric.op in ("cold", "restart"):
            result["eventual"] = [
                ms(r.get(metric.field))
                if r.get("today")
                and r.get("current")
                and (
                    not r.get("error")
                    or (
                        r["error"] == "content"
                        and r.get("errors") == r.get("timeouts")
                        and r.get("timeouts", 0) > 0
                    )
                )
                else None
                for r in subset
            ]
    if metric.op in WRITERS and metric.field == "ms":
        result["createdBounds"] = sum(bool(r.get("conservative")) for r in subset)
    return result


def judge(metric, mode, candidate, baseline, *, healthy=True):
    if not healthy:
        return "separate", None
    if candidate["n"] < metric.minimum or candidate["errors"] or candidate["missing"]:
        return "fail", metric.limit
    if metric.every:
        if mode in ("cold", "corrupt"):
            old = (
                baseline.get("eventual", baseline.get("trials", []))
                if baseline and mode == "cold"
                else []
            )
            ok = all(
                t is not None
                and (t <= 3000 or (i < len(old) and old[i] is not None and t * 3 <= old[i]))
                for i, t in enumerate(candidate["trials"])
            )
            if mode == "corrupt":
                # This fault must reconstruct correctly. Report its cost
                # separately. The 3× gate applies to actual empty-cache trials.
                return "pass", None
            return ("pass" if ok else "fail"), "3x or 3000"
        return ("pass" if candidate["worst"] <= metric.limit else "fail"), metric.limit
    if metric.limit is None:
        return "reported", None
    if metric.minimum < 100:
        return "reported", None
    limit = metric.limit
    if metric.protect:
        if not baseline or baseline["n"] < metric.minimum:
            return "missing", limit
        if number(baseline["p95"]):
            old = baseline["p95"]
            limit = min(limit, old + max(20, old * 0.1))
    ok = candidate["p95"] is not None and candidate["p95"] <= limit
    if metric.tail:
        ok &= candidate["n"] >= 1000 and number(candidate["p99"]) and candidate["p99"] < 1000
    return ("pass" if ok else "fail"), ms(limit)


def transitions(rows):
    """Look for the actual value in each tab, in the interval before its successor."""
    counts = Counter()
    errors = []
    tabs = defaultdict(list)
    latencies = {}
    for r in rows:
        if r["op"] == "observed":
            tabs[r["tab"]].append(r)
    for op, field in (("progress", "progress"), ("job", "pending")):
        items = [r for r in rows if r["op"] == op]

        def moment(x):
            return x.get("time") or x.get("commit") or x.get("created") or x["scheduled"]

        items.sort(key=moment)
        counts[op] = len(items)
        per_tab = [[] for _ in range(4)]
        for i, item in enumerate(items):
            start = moment(item)
            end = moment(items[i + 1]) if i + 1 < len(items) else math.inf
            for tab in range(4):
                delay = min(
                    (
                        event["paint"] - start
                        for event in tabs[tab]
                        if field in item
                        and event.get(field) == item[field]
                        and start + item.get("clockSpan", 0) <= event["paint"] < end
                    ),
                    default=None,
                )
                per_tab[tab].append(delay)
                if delay is None:
                    errors.append([op, i, tab])
        latencies[op] = [stats(values) for values in per_tab]
    final = [r["tab"] for r in rows if r["op"] == "caught-up" and not r.get("error")]
    counts["final"] = len(final)
    return dict(
        counts=counts,
        perTab=latencies,
        misses=errors,
        ok=not errors
        and sorted(final) == list(range(4))
        and counts["progress"] > 0
        and counts["job"] > 0,
    )


def fairness(rows, trial):
    """Do not let three responsive windows hide a fourth stalled one."""
    result = []
    for tab in range(4):
        group = [r for r in rows if r.get("tab") == tab]
        ops = {}
        for metric in expected(trial):
            times = [
                r.get("ms") if not r.get("error") else None for r in group if r["op"] == metric.op
            ]
            samples = stats(times, metric.minimum // 4)
            samples["ok"] = (
                not samples["missing"]
                and not samples["errors"]
                and (len(times) < 100 or samples["p95"] <= metric.limit)
            )
            ops[metric.op] = samples
        result.append(ops)
    return dict(tabs=result, ok=all(v["ok"] for ops in result for v in ops.values()))


def resources(rows, spans, viewers, candidate):
    samples = [r for r in rows if r["op"] in ("warm", "resources", "end") and not r.get("error")]
    if not samples or samples[0]["op"] != "warm" or samples[-1]["op"] != "end":
        return {"ok": False, "incomplete": True}
    start, end = samples[0], samples[-1]
    sec = (end["time"] - start["time"]) / 1000
    if sec <= 0 or any(len(r["tabs"]) != viewers for r in samples):
        return {"ok": False, "incomplete": True}
    mb = 1024**2
    memories = [(r["memory.current"] + r.get("socketMemory", 0)) / mb for r in samples]
    peak = max(memories)
    growth = median(memories[-6:]) - median(memories[:6])
    cpu = (
        sum(end.get(field, 0) - start.get(field, 0) for field in ("CPUUsageNSec", "socketCPU"))
        / sec
        / 1e7
    )
    read = (end["io"].get("rbytes", 0) - start["io"].get("rbytes", 0)) / mb / sec
    written = (end["io"].get("wbytes", 0) - start["io"].get("wbytes", 0)) / mb / sec
    accepted = end["accepts"] - start["accepts"]
    spans = [r for r in spans if start["time"] <= r["at"] <= end["time"]]
    kinds = Counter(s["stage"] for s in spans)
    children = accepted + sum(
        s.get("children", 0) for s in spans if s["stage"] in ("launch", "standby")
    )
    # Count a process only once. The first sample is the baseline for an
    # existing worker. Observations of newly created processes start at zero.
    # Work between the last sample and exit is not available from procfs.
    seen = set(start.get("workers", {}))
    new_workers = set()
    logical = 0
    for before, after in zip(samples, samples[1:]):
        for pid, worker in after.get("workers", {}).items():
            if pid not in seen and not worker["socket"] and int(pid) != after["MainPID"]:
                new_workers.add(pid)
            seen.add(pid)
            previous = before.get("workers", {}).get(pid, {})
            logical += max(0, worker["rchar"] - previous.get("rchar", 0))
    children = max(children, accepted + len(new_workers))
    traffic = [
        (y["bytes"] - x["bytes"]) * 60 / sec / mb for x, y in zip(start["tabs"], end["tabs"])
    ]
    requests = [
        (y["requests"] - x["requests"]) * 60 / sec for x, y in zip(start["tabs"], end["tabs"])
    ]
    rec = sorted(s["at"] for s in spans if s["stage"] == "inventory")
    gap = max(b - a for a, b in zip([start["time"], *rec], [*rec, end["time"]]))
    report = dict(
        seconds=round(sec, 2),
        samples=len(samples),
        cpuPct=ms(cpu),
        readMiBps=ms(read),
        writeMiBps=ms(written),
        sampledLogicalMiBps=ms(logical / mb / sec),
        peakMiB=ms(peak),
        growthMiB=ms(growth),
        socketStarts=accepted,
        childrenPerMinute=ms(children * 60 / sec),
        observedWorkers=len(seen),
        tracedStarts=candidate,
        inventories=len(rec),
        inventoryGap=ms(gap),
        full=kinds["refresh"],
        inboundMiBpm=list(map(ms, traffic)),
        requestsPerMinute=list(map(ms, requests)),
        restarts=end["NRestarts"] - start["NRestarts"],
    )
    report["ok"] = (
        sec >= 1799.98
        and len(samples) >= 180
        and peak <= 1536
        and growth <= 100
        and 0 <= cpu <= (60 if viewers else 15)
        and 0 <= read <= 1
        and written >= 0
        and accepted >= 0
        and not report["restarts"]
        and min(traffic, default=0) >= 0
        and max(traffic, default=0) <= 2
        and min(requests, default=0) >= 0
        and not any(t["errors"] for sample in samples for t in sample["tabs"])
        and all(r["MainPID"] == start["MainPID"] for r in samples)
        and (
            not candidate
            or (
                len(rec) > 0
                and gap < 20000
                and not kinds["refresh"]
                and not kinds["failure"]
                and children * 60 / sec <= 6
            )
        )
    )
    return report
