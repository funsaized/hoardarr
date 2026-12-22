"""Compare each timing gate with the same reader, size and deployment profile.

The original approved scores and the prior compatible candidate stay separate.
The comparison is descriptive. It never authorizes an exception or combines
samples collected on different machines, readers or attempts.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import re

from release_evidence import require
from verify_results import APPROVED, GATES, category, measurement_bytes, required


def index(score):
    expected = {(*path[:3], gate) for path in required() for gate in GATES}
    results = {}
    for gate in score["measured_gates"]:
        for cell in gate["by_profile"]:
            key = cell["profile"], cell["reader"], cell["size"], gate["gate"]
            require(key in expected and key not in results, "Unknown or repeated profile")
            require(cell["status"] in ("PASS", "FAIL", "UNTESTED"), "Unknown verdict")
            results[key] = cell["status"]
    require(results.keys() == expected, "Incomplete timing matrix")
    return results


def witnesses(score):
    details = defaultdict(list)
    for label, attempt in score["runs"].items():
        if attempt["stage"] != "qualification":
            continue
        for check in attempt["checks"]:
            profile = attempt["profile"], check["reader"], check["size"]
            kind = category(check)
            context = {key: check[key] for key in ("viewers", "rtt", "mode") if key in check}
            for miss in check["misses"]:
                for gate, (kinds, pattern) in GATES.items():
                    if kind in kinds.split() and re.match(pattern, miss["metric"]):
                        details[(*profile, gate)].append(dict(run=label, group=kind, **context, **miss))
    for attempt in score["attempts"]:
        for gate in attempt.get("failed_gates", []):
            key = (*attempt["qualification"][:3], gate)
            details[key].append(dict(run=attempt["file"], interrupted=attempt["failed_phase"],
                                     error=attempt["error"], elapsed=attempt["elapsed"]))
    return details


def compare(current, older):
    latest = index(current)
    causes = witnesses(current)
    require(causes.keys() == {k for k, status in latest.items() if status == "FAIL"},
            "A failed timing lacks a matching trial, or a trial was hidden")
    previous = {name: index(item) for name, item in older.items()}
    cells = []
    for key in sorted(latest):
        profile, reader, titles, gate = key
        status = latest[key]
        prior = {name: values[key] for name, values in previous.items()}
        cells.append(dict(profile=profile, reader=reader, titles=titles, gate=gate, status=status,
                          prior=prior, misses=causes.get(key, [])))
    transitions = {name: dict(Counter(values[k] + " to " + latest[k] for k in latest))
                   for name, values in previous.items()}
    return dict(cells=cells, counts=dict(Counter(latest.values())), transitions=transitions)


def report(source, compatible=None):
    inputs = {"milestone2": measurement_bytes(APPROVED)}
    if compatible is not None:
        inputs["milestone7"] = compatible.read_bytes()
    current = source.read_bytes()
    data = compare(json.loads(current), {key: json.loads(raw) for key, raw in inputs.items()})
    inputs["current"] = current
    return dict(inputs={k: hashlib.sha256(v).hexdigest() for k, v in inputs.items()}, **data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("results", type=Path)
    parser.add_argument("--compatible", type=Path, help="Signed milestone 7 performance results")
    args = parser.parse_args()
    print(json.dumps(report(args.results, args.compatible), indent=2, sort_keys=True, allow_nan=False))
