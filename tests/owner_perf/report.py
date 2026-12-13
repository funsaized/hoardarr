"""Verify expected coverage and produce an auditable before/after JSON report."""

from __future__ import annotations

import argparse
from collections import Counter
import csv
import json
import math
from pathlib import Path

if __package__:
    from . import bench, metrics as m
else:
    import bench
    import metrics as m


def read(path):
    return [json.loads(line) for line in path.read_text().splitlines()] if path.is_file() else []


def distribution(rows, name):
    return m.stats([r.get(name) for r in rows])


def population(rows, size, idle):
    """Check each bookend against independent CLI counts and the job ledger."""
    columns = ("movies", "episodes", "receipts", "pending")
    records = [
        {"op": r["op"], **{k: r.get(k) for k in columns}}
        for r in rows
        if r["op"] in ("census", "recensus")
    ]
    jobs = [r for r in rows if r["op"] == "job"]
    if [r["op"] for r in records] != ["census", "recensus"]:
        return dict(ok=False, records=records)
    before, after = records
    return dict(
        records=records,
        jobs=len(jobs),
        ok=all(
            record["movies"] == size - 120
            and record["episodes"] == 120
            and record["receipts"] == int(size * 0.536)
            and type(record["pending"]) is int
            and record["pending"] >= 0
            for record in records
        )
        and bool(jobs) != idle
        and all(
            job.get("keyVersion") == 1 and type(job.get("pending")) is int and not job.get("error")
            for job in jobs
        )
        and sorted(job["pending"] for job in jobs)
        == list(range(before["pending"] + 1, before["pending"] + len(jobs) + 1))
        and after["pending"] == before["pending"] + len(jobs),
    )


def load_population(segments, size):
    """Extra observations must account for every scheduled write, including across a break."""
    checks = [population(rows, size, False) for rows in segments]
    if len(checks) == 1:
        return checks[0]
    records = [r for case in checks for r in case["records"]]
    return dict(
        records=records,
        jobs=sum(case.get("jobs", 0) for case in checks),
        ok=bool(checks)
        and all(case["ok"] for case in checks)
        and all(
            dict(a["records"][-1], op="census") == b["records"][0]
            for a, b in zip(checks, checks[1:])
        ),
    )


def evidence(rows, trial):
    """Recheck the raw time and authority bounds before accepting fast samples."""
    mode, count = trial.mode, trial.repeats
    widths = bench.DEVICES if mode.startswith("idle") else [trial.width]
    missing = []
    for op in sorted({metric.op for metric in m.expected(trial)}):
        for width in widths:
            for tab in range(4 if mode in m.LOAD else 1):
                seen = Counter(
                    r.get("index")
                    for r in rows
                    if r["op"] == op and r["width"] == width and r.get("tab", 0) == tab
                )
                if seen != {i: m.HISTORY.get(op, 1) for i in range(count)}:
                    missing.append([op, width, tab])

    bracketed = {r["op"] for r in rows if "clockSamples" in r}

    def valid(r):
        op = r["op"]
        span = 0
        if op in bracketed:
            samples = r["clockSamples"]
            if len(samples) != 2 or not all(
                m.number(s["offset"]) and m.number(s["error"]) and s["error"] >= 0 for s in samples
            ):
                return False
            low = min(s["offset"] - s["error"] for s in samples)
            span = max(s["offset"] + s["error"] for s in samples) - low
            if (
                r["errorBound"] != max(s["error"] for s in samples)
                or r["clockOffset"] != low
                or r["clockSpan"] != span
            ):
                return False
            if op == "transfer" and r["started"] != r["providerAt"] + low:
                return False
            if op == "progress" and r["time"] != r["providerAt"] + low:
                return False
            if op == "receipt" and r["created"] != r["createdAt"] + low:
                return False
            if op in m.WRITERS or op in ("return-save", "job"):
                if r["commit"] != r["committedAt"] + low:
                    return False
        elif "clockSpan" in r or "committedAt" in r or "providerAt" in r:
            return False
        if op == "due":
            if mode == "expiry":
                # The HTTP driver holds the catalog process across the 20 s
                # deadline. A renewal by a different process cannot qualify.
                # Source times use whole milliseconds. The other markers use
                # the same guest clock with fractional milliseconds.
                due = r["prior"] + 20000
                if not (
                    r["prior"] <= r["held"] < due <= r["releasing"] <= r["released"] <= r["after"]
                    and math.floor(r["releasing"]) <= r["sourceTime"] <= r["after"]
                ):
                    return False
            return (
                r["status"] == 200
                and r["enabled"] > 0
                and r["expiredFor"] >= -r["errorBound"]
                and r["sourceTime"] > r["prior"]
                and r["age"] < 20000
                and r["policyAge"] < 60000
            )
        if op.startswith("idle"):
            return (
                r["away"] >= 1000 * int(mode[4:]) - 1
                and r["started"] - r["away"] < r["created"] <= r["commit"] <= r["verified"]
                and r["verified"] <= r["started"]
                and r["version"] == 1
                and r["current"]
                and r["actionable"]
            )
        if op == "return-save":
            return (
                r["status"] == 200
                and r["version"] == 1
                and r["started"] <= r["created"] <= r["commit"] <= r["verified"]
                and abs(r["onDisk"] - (r["commit"] + span - r["started"])) < 0.001
                and r["onDisk"] <= r["durable"] + r["errorBound"]
            )
        if op == "job":
            return r["keyVersion"] == 1 and r["created"] <= r["commit"] <= r["verified"]
        if op == "transfer":
            # The provider, observation and paint must describe the same
            # transition. The guest reports observation time in whole ms.
            observed = r["observed"] + r["clockOffset"]
            return (
                r["started"] <= observed + 1
                and observed <= r["paint"] + r["errorBound"] + 2
                and abs(r["detection"] - (observed - r["started"])) < 0.001
                and abs(r["observation"] - (r["paint"] - observed)) < 0.001
                and abs(r["ms"] - (r["paint"] - r["started"])) < 0.001
            )
        if op in m.WRITERS:
            paints = [r["readerPaint"]]
            if op == "save":
                paints.append(r["writerPaint"])
                # Acceptance cannot precede the independently traced commit.
                # A slow second tab must not mask speculative UI in the first.
                if not (
                    r["status"] == 200
                    and 0 <= r["pending"] <= r["accepted"]
                    and abs(r["onDisk"] - (r["commit"] + span - r["started"])) < 0.001
                    and 0 <= r["onDisk"] <= min(r["durable"], r["accepted"]) + r["errorBound"]
                ):
                    return False
            both = max(paints)
            return (
                r["version"] == 1
                and r["started"] <= r["created"] <= r["commit"] <= r["created"] + r["proofMs"]
                and min(paints) >= span - r["errorBound"]
                and abs(both - r["ms"]) < 0.001
                and abs(r["started"] + r["completion"] - r["commit"] - both) < 0.001
            )
        if mode == "receipt" and op == "receipt":
            return (
                r["status"] == 200
                and r["version"] == 1
                and r["marks"] == 100 * bench.DEVICES.index(r["width"]) + r["index"] + 1
                and 0 <= r["trigger"] <= r["durable"]
                and r["started"] + r["trigger"] - r["errorBound"] - 1 <= r["created"]
                and r["created"] + span <= r["started"] + r["durable"] + r["errorBound"]
                and r["verified"] >= r["created"]
            )
        if op == "ack" or op == "confirmed-mark":
            return r["marks"] == 1
        return True

    unverified = []
    for row in rows:
        try:
            if valid(row):
                continue
        except (KeyError, TypeError, ValueError):
            pass
        unverified.append([row["op"], row.get("index")])
    return dict(coverage=missing, unverified=unverified, ok=not missing and not unverified)


def race(rows):
    """Place real commits relative to a blocked query on the guest's clock."""
    attempts = [r for r in rows if r["op"] == "race" and not r.get("error")]
    recovery = [r for r in rows if r["op"] == "recovery" and r.get("kind") == "race"]
    if len(attempts) != 1 or len(recovery) != 1:
        return {"ok": False}
    row = attempts[0]
    keys = ("before", "start", "held", "board", "external", "released", "confirmed", "after")
    values = [row.get(key) for key in keys]
    if not all(map(m.number, values)):
        return {"ok": False}
    before, start, held, board, external, released, confirmed, after = values
    count = row.get("current", {}).get("pending")
    return dict(
        elapsed={key: m.ms(row[key] - start) for key in keys},
        ok=before < start <= held <= min(board, external)
        and max(board, external) <= released <= confirmed < after
        and m.number(count)
        and not recovery[0].get("error")
        and recovery[0].get("pending") == count + 1,
    )


def ready_inputs(rows):
    """Both the prerequisite and the trusted event must have a current reading."""
    actions = [r for r in rows if r["op"] in m.NORMAL]
    return bool(actions) and all(
        r.get("readyBeforeInput") is True and r.get("readyAtInput") is True for r in actions
    )


def layout(rows):
    # Each four-tab final record includes all the tasks already sampled by
    # that tab's individual interactions. Count the whole timeline once.
    timeline = [r for r in rows if r["op"] == "tab"] or rows
    result = {
        "tasksOver50": sum(sum(t > 50 for t in r.get("tasks", [])) for r in timeline),
        "shifts": m.stats([r.get("cls", r["shift"]) for r in timeline if "shift" in r]),
        "frameGap": m.stats([r["gap"] for r in rows if "gap" in r]),
        "hidden": sum(bool(r.get("hidden")) for r in rows),
    }
    for group in ("timings", "hostStallMs"):
        records = [row[group] for row in rows if group in row]
        if records:
            result[group] = {
                name: distribution(records, name)
                for name in sorted({key for item in records for key in item})
            }
    if any("readyAtInput" in row for row in rows):
        result["renewingAtInput"] = sum(row.get("readyAtInput") is False for row in rows)
    ready = [r for r in rows if "setup" in r]
    if ready:
        result["setupBeforeInput"] = distribution(ready, "setup")
    return result


def traffic(rows):
    rows = [r for r in rows if r["op"] == "traffic"]
    output = {}
    for name in ("bytes", "requests", "events", "streamBytes"):
        output[name] = distribution(rows, name)
        output["after10s_" + name] = distribution([r.get("idle", {}) for r in rows], name)
        output["deferred_" + name] = m.stats(
            [r["idle"][name] - r[name] for r in rows if "idle" in r]
        )
    # Fixed ceilings apply at both sizes. Count transfer bytes, including
    # EventSource data, and check errors through the full ten-second tail.
    output["ok"] = len(rows) >= 5 and all(
        0 < r.get("bytes", 0) <= 300 * 1024
        and 0 < r.get("requests", 0) <= 20
        and "idle" in r
        and r["bytes"] <= r["idle"]["bytes"] <= 384 * 1024
        and r["requests"] <= r["idle"]["requests"] <= 28
        and not r["idle"]["errors"]
        and not r["idleSummary"]["errors"]
        for r in rows
    )
    return output


def service(rows, spans):
    """Restrict overlapping journal exports to the current trial."""
    setup = next((r for r in rows if r["op"] == "setup"), None)
    start = setup["time"] if setup else float("inf")
    observed = [s for s in spans if s["at"] >= start]
    counts = Counter(s["stage"] for s in observed)
    expected = {r["trace"] for r in rows if r.get("trace")}
    captured = {s["id"] for s in observed if s["stage"] == "http" and "id" in s}
    return dict(
        ok=counts["http"] > 0 and not counts["refresh"] and expected <= captured,
        unmatched=len(expected - captured),
        matched=len(expected & captured),
        full=counts["refresh"],
        inventories=counts["inventory"],
        targets=counts["target"],
        requests=counts["http"],
        discarded=counts["discard"],
        failures=counts["failure"],
        loopDelay=m.stats([s["delay"] for s in observed if s["stage"] == "loop" and "delay" in s]),
    )


def example(rows, spans, op, field):
    """Follow the nearest-rank p95 observation, including concurrent work.

    Durations overlap. Only spans with matching identifiers are attributed
    to the HTTP calls. Anonymous background activity has its own lane.
    """
    ranked = sorted(
        (row for row in rows if row["op"] == op),
        key=lambda r: r[field] if not r.get("error") and m.number(r.get(field)) else math.inf,
    )
    if not ranked:
        return None
    row = m.rank(ranked, 95)
    if row.get("error") or not m.number(row.get(field)):
        return {"index": row["index"], "error": row.get("error", "missing")}
    links = {
        row[key]: lane
        for key, lane in (
            ("trace", "request"),
            ("writerTrace", "writer"),
            ("readerTrace", "reader"),
        )
        if row.get(key)
    }
    first = rows[0].get("clock", {})
    offset = row.get("clockOffset", first.get("offset"))
    if not m.number(offset):
        return None
    origin = row.get("issued", row["started"]) - offset
    finish = origin + row.get("completion", row[field])
    events = []
    for span in spans:
        at = span["at"]
        lane = links.get(span.get("id"))
        if not lane:
            if (
                span["stage"]
                not in (
                    "refresh",
                    "reconcile",
                    "target",
                    "inventory",
                    "notice",
                    "publish",
                    "validate",
                    "join",
                    "restore",
                    "index",
                    "discard",
                    "standby",
                    "launch",
                    "queue",
                    "activation",
                    "socket",
                    "cli",
                    "page",
                    "decode",
                )
                or not origin <= at <= finish
            ):
                continue
            lane = "concurrent"
        event = dict(lane=lane, stage=span["stage"], end=m.ms(at - origin), ms=m.ms(span["ms"]))
        for key in ("rows", "bytes", "depth", "children", "clients", "delay"):
            if m.number(span.get(key)):
                event[key] = m.ms(span[key])
        events.append(event)
    markers = {
        k: m.ms(row[k])
        for k in (
            "pending",
            "onDisk",
            "durable",
            "accepted",
            "socket",
            "nav",
            "usable",
            "response",
        )
        if m.number(row.get(k))
    }
    if op == "due":
        # Strict HTTP rows carry guest observation timestamps. All trace
        # markers use the same request-relative axis, including earlier work.
        markers["priorObservation"] = m.ms(row["prior"] - origin)
        markers["dueAt"] = m.ms(row["prior"] + 20000 - origin)
        markers["currentObservation"] = m.ms(row["sourceTime"] - origin)
    elif m.number(row.get("prior")):
        markers["prior"] = m.ms(row["prior"])
    for name, value in row.get("timings", {}).items():
        if name != "afterRead" and m.number(value) and value > 0:
            markers[name] = m.ms(row.get("nav", 0) + value)
    if op == "save" and "onDisk" in markers:
        for field in ("writerPaint", "readerPaint"):
            if m.number(row.get(field)):
                markers[field] = m.ms(row["onDisk"] + row[field])
    markers["finish"] = m.ms(finish - origin)
    return dict(
        index=row["index"],
        op=op,
        clockError=m.ms(row.get("errorBound", first.get("error"))),
        markers=markers,
        spans=sorted(events, key=lambda s: s["end"]),
    )


def inspect(folder, trial, size, variant):
    data = folder / f"{variant}-{size}"
    out = data / (trial.key + ".jsonl")
    history = read(data / "events.jsonl")
    events = [e for e in history if e.get("end") == trial.key]
    rows = read(out)
    assert all(
        r["variant"] == variant
        and r["size"] == size
        and r["mode"] == trial.mode
        and r["condition"] == trial.condition
        for r in rows
    )
    errors = Counter((r.get("op"), r["error"]) for r in rows if r.get("error"))
    details = dict(
        variant=variant,
        size=size,
        trial=trial.key,
        interruptions=[e for e in history if e.get("interrupted") == trial.key],
        completed=len(events) == 1 and events[0]["code"] == 0,
        errors=[dict(op=o, error=e, n=n) for (o, e), n in sorted(errors.items())],
    )
    if rows:
        if variant == "candidate":
            details["evidence"] = evidence(rows, trial)
        calibrated = [r for r in rows if "clockSamples" in r]
        if calibrated:
            details["clockSpan"] = distribution(calibrated, "clockSpan")
        if any("waitingForControls" in row for row in rows):
            details["waitingForControls"] = {
                w: distribution(
                    [r for r in rows if r["width"] == w and r["op"] == trial.mode],
                    "waitingForControls",
                )
                for w in {r["width"] for r in rows if r["op"] == trial.mode}
            }
        if trial.mode in ("interactive", "navigation", "ready", "extras", "today", *m.LOAD):
            details["browser"] = layout(rows)
        if trial.mode == "today":
            visits = [r for r in rows if r["op"] == "today"]
            details["initial"] = {
                key: distribution(visits, key)
                for key in ("requests", "bytes", "events", "streamBytes")
            }
            details["initial"]["ok"] = len(visits) >= trial.repeats and all(
                0 < r.get("bytes", 0) <= 300 * 1024 and 0 < r.get("requests", 0) <= 20
                for r in visits
            )
        if trial.mode == "traffic":
            details["traffic"] = traffic(rows)
        if trial.mode.startswith("soak"):
            details["population"] = population(rows, size, True)
        if trial.mode in m.LOAD:
            # Frozen Astra can lose access to a button mid-journey. If
            # additional four-tab inputs were needed, never let a paint in
            # another session count as a successful transition.
            starts = [i for i, r in enumerate(rows) if r["op"] == "setup"]
            assert starts and starts[0] == 0
            assert variant == "baseline" or len(starts) == 1
            segments = [rows[a:b] for a, b in zip(starts, [*starts[1:], len(rows)])]
            details["population"] = load_population(segments, size)
            transitions = [m.transitions(block) for block in segments]
            details["transitions"] = (
                transitions[0]
                if len(transitions) == 1
                else dict(ok=all(t["ok"] for t in transitions), segments=transitions)
            )
            details["fairness"] = m.fairness(rows, trial)
        spans = None
        if variant == "candidate" and trial.mode in (
            "http",
            "today",
            "traffic",
            "transfer",
            "navigation",
            "ready",
            "extras",
            "interactive",
            "strict",
            "files",
            *m.LOAD,
        ):
            spans = read(out.with_suffix(".spans"))
            details["service"] = service(rows, spans)
        representative = {
            "save": ("save", "ms"),
            "navigation": ("detail", "ms"),
            "today": ("today", "usable"),
            "cold": ("cold", "usable"),
            "restart": ("restart", "usable"),
            "strict": ("due", "ms"),
        }
        if variant == "candidate" and trial.mode in representative and trial.condition == "healthy":
            if spans is None:
                spans = read(out.with_suffix(".spans"))
            details["trace"] = example(rows, spans, *representative[trial.mode])
        if trial.mode.startswith("soak"):
            details["resources"] = m.resources(
                rows, read(out.with_suffix(".spans")), int(trial.mode[-1]), variant == "candidate"
            )
        if trial.mode == "failure":
            details["race"] = race(rows)
            details["recovered"] = sorted(
                r["kind"]
                for r in rows
                if r["op"] == "recovery" and not r.get("error") and r["kind"] != "race-strict"
            )
        details["timeBounds"] = m.stats([r["errorBound"] for r in rows if "errorBound" in r])
    return rows, details


def stress(folder):
    cases = []
    for size in (0, 500, 5000, 25000):
        for kind, load in (
            [("stock", "steady")]
            if size != 25000
            else [
                ("stock", "steady"),
                ("stock", "changing"),
                ("stock", "concurrent"),
                ("shelf", "steady"),
                ("shelf", "changing"),
                ("shelf", "concurrent"),
            ]
        ):
            result = dict(size=size, kind=kind, load=load, ok=True)
            for version in ("baseline", "candidate"):
                path = folder / f"{version}-{size}-{kind}-{load}.json"
                if not path.exists():
                    result.update(ok=False, missing=True)
                    continue
                data = json.loads(path.read_text())
                series = {k: m.stats(values, 100) for k, values in data["series"].items()}
                result[version] = dict(
                    build=data["buildMs"],
                    validate=data["validationMs"],
                    memory=data["memory"],
                    warmups=data["warmups"],
                    series=series,
                    overlaps=data.get("overlaps", {}),
                    change=data["change"],
                )
                if load == "concurrent":
                    result["ok"] &= data["change"] >= 700 and all(
                        0 < data["overlaps"].get(op, 0) <= data["samples"] for op in series
                    )
                if version == "candidate" and size == 25000:
                    for op in (
                        "today",
                        "library",
                        "search",
                        "detail",
                        "transfers",
                        "term",
                        "selection",
                    ):
                        d = series[op]
                        limit = 10 if op in {"today", "transfers"} else 25
                        result["ok"] &= not d["missing"] and not d["errors"] and d["p95"] <= limit
            cases.append(result)
    return cases


def completion(root):
    """A single timed episode is a trace, never an interactive percentile."""
    path = root / "completion.json"
    data = json.loads(path.read_text()) if path.is_file() else {}
    missing = data.pop("missingNoStore", None)
    keys = (
        "accepted",
        "acceptedPaint",
        "tickStart",
        "tickEnd",
        "runStart",
        "runEnd",
        "verified",
        "receiptPaint",
    )
    times = [data.get(k) for k in keys]
    ok = (
        set(data) == set(keys)
        and all(m.number(t) and t > 0 for t in times)
        and sorted(times) == times
    )
    return dict(
        ok=ok
        and type(missing) is int
        and missing >= 0
        and (root.name.startswith("baseline-") or missing == 0),
        missingNoStore=missing,
        fromInputMs=dict(zip(keys, map(m.ms, times))),
    )


def sources(folder, size):
    """Verify page crossings, real changes and agreement separately from UI timings."""
    prior, current = [folder / f"{variant}-{size}" for variant in ("baseline", "candidate")]
    expected = [1891] if size == 500 else [5000, 5000, 3323]
    source = {}
    for root in (prior, current):
        if size == 500:
            source[root.name + "-episode"] = completion(root)
        path = root / "seed.json"
        fixture = json.loads(path.read_text()) if path.is_file() else {}
        adverse_path = root / "adverse-seed.json"
        final = root / "adverse-final.json"
        adverse = json.loads(adverse_path.read_text()) if adverse_path.is_file() else {}
        census = json.loads(final.read_text()) if final.is_file() else {}
        ready = {}
        for width in bench.DEVICES:
            for condition in ("blocked", "limited"):
                series = read(root / f"http-{width}-prepare-{condition}.jsonl")
                ready[f"{width}-{condition}"] = {
                    row["op"]: row["ms"]
                    for row in series
                    if not row.get("error")
                    and row.get("status") == 200
                    and row["op"] in ("home", "shelf", "find", "transfers", "latest")
                }
        source[root.name + "-adverse"] = dict(
            fixture=adverse,
            final=census,
            preflight=ready,
            ok=bool(adverse)
            and adverse.get("pending") == fixture.get("pending") == 0
            and all(adverse.get(k) == v for k, v in fixture.items() if k != "time")
            and census.get("pending") == 400
            and all(census.get(k) == fixture.get(k) for k in ("movies", "episodes", "receipts"))
            and all(len(values) == 5 for values in ready.values()),
        )
        measures = read(root / "source.jsonl")
        full = [r for r in measures if r["kind"] == "full"]
        source[root.name] = dict(
            fixture=fixture,
            observations=measures,
            ok=fixture.get("pages") == expected
            and fixture.get("unique") == sum(expected)
            and len(full) >= 2
            and all(
                len(r["pages"]) == len(expected) and r["rows"] == sum(expected) - 1 for r in full
            )
            and all(
                sum(r["kind"] == kind and r["rows"] == count for r in measures) >= 2
                for kind, count in (
                    ("inventory", sum(expected)),
                    ("narrow", size - 120),
                    ("narrow-index", size - 120),
                    ("one", 1),
                    ("batch", 250),
                    ("end-to-end", size),
                )
            ),
        )
    lifecycle = current / "lifecycle.json"
    checks = json.loads(lifecycle.read_text()) if lifecycle.is_file() else {}
    oracle = current / "frozen.json"
    parity = json.loads(oracle.read_text()) if oracle.is_file() else {}
    source["frozen"] = dict(
        **parity,
        ok=parity.get("rows") == size
        and parity.get("recovered") is True
        and parity.get("principals") == 5
        and parity.get("views") == 60
        and parity.get("denied", 0) > 0
        and len(parity.get("indexed", [])) == 9
        and set(parity["indexed"])
        == {
            "arrivals.get",
            "briefs.list",
            "briefs.get",
            "files.get",
            "messages.get",
            "messages.list",
        },
    )
    delta = read(current / "delta.jsonl")
    session = read(current / "session.jsonl")
    source["changes"] = dict(
        lifecycle=checks,
        delta=delta,
        session=session,
        ok=checks.get("ok") is True
        and [row["step"] for row in checks.get("steps", [])]
        == ["add", "version", "remove", "recreate", "rename", "remove-renamed"]
        and [r["bodies"] for r in delta if r["kind"] in ("unchanged", "one", "batch")]
        == [0, 1, 0, 250, 0]
        and delta[-1]["kind"] == "agreement"
        and delta[-1]["ok"]
        and delta[-1]["rows"] == size
        and all(
            sum(r["kind"] == kind and r["rows"] == count for r in session) >= 2
            for kind, count in (
                ("inventory", sum(expected)),
                ("full", sum(expected) - 1),
                ("one", 1),
                ("batch", 250),
            )
        ),
    )
    return source


def reboot(folder, size):
    """Check both independent reads. Do not export a hash of the installation."""
    files = [folder / f"candidate-{size}" / name for name in ("before.json", "after.json")]
    if not all(f.is_file() for f in files):
        return {"ok": False, "missing": True}
    a, b = [json.loads(f.read_text()) for f in files]
    identity = bool(a["identity"]) and a["identity"] == b["identity"]
    census = a["census"] == b["census"]
    observations = [a["agreement"], b["agreement"]]
    return dict(
        identityMatches=identity,
        censusMatches=census,
        observations=observations,
        ok=identity
        and census
        and all(
            v["ok"] and v["rulesMatch"] and v["views"] == 12 and v["rows"] == size
            for v in observations
        ),
    )


def summarize(folder, sizes=(500, 5000), selected=None):
    measurements, cases, issues = [], [], []
    for size in sizes:
        for stage, trials in bench.stages().items():
            if selected and stage not in selected:
                continue
            for trial in trials:
                inputs = {}
                populations = {}
                for variant in ("baseline", "candidate"):
                    if variant == "baseline" and stage in bench.CANDIDATE_ONLY:
                        continue
                    rows, case = inspect(folder / "samples", trial, size, variant)
                    inputs[variant] = rows
                    cases.append(case)
                    if not case["completed"]:
                        issues.append([variant, size, trial.key, "incomplete"])
                    if stage in ("load", "soak"):
                        check = case.get("population", {})
                        if not check.get("ok"):
                            issues.append([variant, size, trial.key, "population"])
                        else:
                            populations[variant] = check["records"][0]
                    if trial.mode == "ready" and not ready_inputs(rows):
                        issues.append([variant, size, trial.key, "not-ready"])
                    if variant == "candidate":
                        if case["errors"]:
                            issues.append([variant, size, trial.key, "errors"])
                        for key in (
                            "evidence",
                            "transitions",
                            "resources",
                            "initial",
                            "traffic",
                            "service",
                            "fairness",
                            "race",
                        ):
                            if key in case and not case[key]["ok"]:
                                issues.append([variant, size, trial.key, key])
                        if trial.mode == "failure" and set(case.get("recovered", [])) != {
                            "delay",
                            "policy",
                            "history",
                            "provider",
                            "storage",
                            "generation",
                            "crash",
                            "race",
                        }:
                            issues.append([variant, size, trial.key, "faults"])
                        layout = case.get("browser", {})
                        if layout.get("hidden") or (
                            trial.condition == "healthy"
                            and (
                                layout.get("tasksOver50", 0) > 1
                                or (layout.get("shifts", {}).get("worst") or 0) > 0.1
                            )
                        ):
                            issues.append([variant, size, trial.key, "browser"])
                # Open-loop jobs run by time. After the first active series,
                # slower boards have received more writes. Compare each of
                # those later runs to its own observed job ledger.
                if (
                    (stage == "soak" or stage == "load" and trial == trials[0])
                    and len(populations) == 2
                    and populations["baseline"] != populations["candidate"]
                ):
                    issues.append(["pair", size, trial.key, "population"])
                widths = bench.DEVICES if trial.mode.startswith("idle") else [trial.width]
                for width in widths:
                    for metric in m.expected(trial):
                        result = {
                            variant: m.summarize(
                                [r for r in rows if r["width"] == width], metric, variant
                            )
                            for variant, rows in inputs.items()
                        }
                        old = result.get("baseline")
                        status, limit = m.judge(
                            metric,
                            trial.mode,
                            result["candidate"],
                            old,
                            healthy=trial.condition == "healthy",
                        )
                        if status in {"fail", "missing"}:
                            issues.append(
                                [
                                    "candidate",
                                    size,
                                    trial.key,
                                    width,
                                    metric.op,
                                    metric.field,
                                    status,
                                ]
                            )
                        if old and old["missing"] and metric.field != "onDisk":
                            issues.append(
                                [
                                    "baseline",
                                    size,
                                    trial.key,
                                    width,
                                    metric.op,
                                    metric.field,
                                    "coverage",
                                ]
                            )
                        measurements.append(
                            dict(
                                size=size,
                                width=width,
                                mode=trial.mode,
                                condition=trial.condition,
                                op=metric.op,
                                field=metric.field,
                                status=status,
                                limit=limit,
                                **result,
                            )
                        )
    report = dict(version=1, measurements=measurements, cases=cases, issues=issues)
    if not selected:
        for check in ("invalidation", "parity", "environment", "images"):
            path = folder / (check + ".json")
            report[check] = json.loads(path.read_text()) if path.is_file() else {}
            if not report[check]:
                issues.append([check, "missing"])
        if report["invalidation"] != {"calls": 2, "discarded": 1, "stale": True}:
            issues.append(["invalidation", "reproduction"])
        if report["parity"].get("checks", 0) < 3105:
            issues.append(["parity", "coverage"])
        report["stress"] = stress(folder / "stress")
        report["sources"] = {}
        report["reboot"] = {}
        for row in report["stress"]:
            if not row["ok"]:
                issues.append(["stress", row["size"], row["kind"], row["load"]])
        for size in sizes:
            costs = sources(folder / "samples", size)
            report["sources"][str(size)] = costs
            for key, result in costs.items():
                if not result["ok"]:
                    issues.append(["sources", size, key])
            check = reboot(folder / "samples", size)
            report["reboot"][str(size)] = check
            if not check["ok"]:
                issues.append(["reboot", size])
    report["qualified"] = not issues and not selected and set(sizes) == {500, 5000}
    return report


def comparison(report, output):
    """One row per gate, with distinct missing, failed and uninstrumented values."""
    writer = csv.writer(output, lineterminator="\n")
    dimensions = ["size", "width", "condition", "mode", "op", "field", "limit", "status"]
    fields = ["n", "missing", "errors", "p50", "p95", "p99", "worst", "trials", "eventual"]
    versions = ["baseline", "candidate"]
    writer.writerow(dimensions + [v + "_" + key for v in versions for key in fields])

    def values(row, variant):
        data = row.get(variant)
        if not data or (variant == "baseline" and row["field"] == "onDisk"):
            return ["n/a"] * len(fields)
        return [
            " ".join(str(v) if v is not None else "failed" for v in data.get(key, []))
            if key in ("trials", "eventual")
            else data[key]
            if data[key] is not None
            else "failed"
            if data["n"]
            else "missing"
            for key in fields
        ]

    def emit(row):
        writer.writerow(
            [row[k] for k in dimensions] + [v for variant in versions for v in values(row, variant)]
        )

    for row in report["measurements"]:
        emit(row)
    for case in report.get("stress", []):
        if case.get("missing"):
            continue
        for op, stats in case["candidate"]["series"].items():
            limit = (10 if op in ("today", "transfers") else 25) if case["size"] == 25000 else None
            passes = (
                not stats["missing"]
                and not stats["errors"]
                and (limit is None or stats["p95"] <= limit)
            )
            emit(
                dict(
                    size=case["size"],
                    width=None,
                    condition=case["load"],
                    mode=case["kind"],
                    op=op,
                    field="viewMs",
                    limit=limit,
                    status="fail" if not passes else "pass" if limit else "reported",
                    baseline=case["baseline"]["series"][op],
                    candidate=stats,
                )
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--stage", choices=list(bench.stages()), action="append")
    parser.add_argument("--size", type=int, choices=(500, 5000), action="append")
    parser.add_argument("--name", default="summary.json")
    args = parser.parse_args()
    assert Path(args.name).name == args.name and args.name.endswith(".json")
    report = summarize(args.folder, args.size or [500, 5000], args.stage)
    with (args.folder / args.name).open("x") as dest:
        json.dump(report, dest, indent=2, allow_nan=False)
        dest.write("\n")
    with (args.folder / args.name).with_suffix(".csv").open("x", newline="") as table:
        comparison(report, table)
    print("Journey statuses", dict(Counter(r["status"] for r in report["measurements"])))
    print("Unresolved checks", len(report["issues"]))
    if report["issues"]:
        print(*report["issues"][:10], sep="\n")
        raise SystemExit(1)


if __name__ == "__main__":
    main()
