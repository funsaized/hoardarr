"""Read the qualification logs and print a concise, per-attempt Markdown report."""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import sys

from release_metrics import numbers
from release_profiles import collect, require, runtime_sources


def display(value):
    if value is None or value == "":
        return "—"
    if value == "Infinity":
        return "∞"
    require(math.isfinite(value), "Missing or non-finite measurement")
    return str(round(value, 3))


def table(out, columns, rows):
    def line(values):
        require(len(values) == len(columns), "Wrong column count")
        print("| " + " | ".join(values) + " |", file=out)

    print(file=out)
    line(columns)
    line(["---"] * len(columns))
    for row in rows:
        line(row)
    print(file=out)


def summary(report, out):
    runs = report["completion"]
    paths = report["coverage"] + report["additional_coverage"]
    results = Counter(r["status"] for r in paths)
    print("# Terminal measurements\n", file=out)
    print(f'{runs["completed"]} of {runs["expected"]} paths reached the end of a run. '
          f'{results["PASS"]} PASS, {results["FAIL"]} FAIL, {results["UNTESTED"]} UNTESTED. '
          'A timing miss can occur in a complete run. A failed attempt remains in the results '
          'even after a repeat.', file=out)
    print("\nEach measurement row names one log with the result for the whole run. "
          "A dash means no reading for that cell. ∞ counts a deadline miss. "
          "Times are p95 in milliseconds unless marked otherwise. "
          "See the CSV for sample counts, timeouts, p50, p99 and worst cases.", file=out)
    print("\n## Timing and resource checks\n", file=out)
    print("Each count refers to a distinct combination of profile, reader and library size. "
          "Deliberate CPU saturation appears separately.", file=out)
    rows = []
    for check in report["measured_gates"]:
        counts = Counter(c["status"] for c in check["by_profile"])
        rows.append([check["gate"].replace("_", " "), check["status"],
                     *(str(counts[k]) for k in ("PASS", "FAIL", "UNTESTED"))])
    table(out, ["Check", "Result", "Pass", "Fail", "Untested"], rows)


def tables(report, root, out):
    summary(report, out)
    attempts = []
    for attempt in report["attempts"]:
        name = attempt["file"]
        profile, reader, size, mode = attempt["key"]
        data = {}
        for row in numbers(attempt, root / name, report["additional"]):
            phase, field = row[6:8]
            if (phase, field) in data:
                require(data[phase, field] == row[9:], "Conflicting readings for " + name)
            data[phase, field] = row[9:]
        attempts.append(([name, profile, reader, str(size), attempt["status"]], mode, data))
    head = ["Log", "Profile", "Reader", "Titles", "Whole run"]

    def panel(title, metrics):
        rows = []
        for prefix, _, data in attempts:
            cells = []
            for _, phase, name, *column in metrics:
                values = next((data[p, k] for p in phase.split() for k in name.split()
                               if (p, k) in data), None)
                cells.append(display(values[column[0] if column else 1] if values else None))
            if any(cell != "—" for cell in cells):
                rows.append(prefix + cells)
        if rows:
            print("## " + title, file=out)
            table(out, head + [column[0] for column in metrics], rows)

    panel("Service CPU as a percentage of one core, including query children", [
        (str(viewers) + (" viewer" if viewers == 1 else " viewers"),
         "idle." + str(viewers) + ".service", "cpu_percent", -1) for viewers in (0, 1, 4)])
    panel("Launch and restart", [
        ("Arm cold", "active", "ms.input_armed_cold"),
        ("Echo cold", "active", "ms.first_echo_cold"),
        ("Warm", "active", "deadline_ms.warm ms.warm"),
        ("Prior", "active", "ms.historical"),
        ("Strict restart", "active", "ms.restart_strict"),
        ("Cold", "active", "deadline_ms.cold ms.cold"),
        ("Corrupt", "active", "deadline_ms.corrupt ms.corrupt")])
    panel("Edits and catalog updates", [
        ("Edit", "active", "ms.edit"), ("Sample", "active", "ms.sample"),
        ("Start to single commit", "active.observed", "single.start_to_commit_ms"),
        ("Single commit to paint", "active", "deadline_ms.single ms.single"),
        ("Start to batch commit", "active.observed", "burst.start_to_commit_ms"),
        ("Batch commit to paint", "active", "deadline_ms.burst ms.burst"),
        ("Lost notice", "recovery", "ms.missed_single")])
    panel("Encrypted echo by link and terminal", [
        (mode + " " + str(rtt) + " ms", f"ssh.{mode}.{rtt}", "echo_ms")
        for rtt in (80, 160) for mode in ("direct", "tmux")])
    panel("Concurrent input with one blocked viewer", [
        ("Keys", "interaction", "stress.keys_offered", -1),
        ("Echo", "interaction", "stress.echo_ms"),
        ("Input gap max", "interaction", "stress.input_interval_ms", 3),
        ("Paint gap max", "interaction", "stress.gap_ms", 3),
        ("Missing edits", "interaction", "stress.missed_inputs", -1),
        ("Missing live samples", "interaction", "stress.missed_active_samples", -1),
        ("Batch timeouts", "interaction", "stress.burst.timeouts", -1)])
    panel("Recovery and reattachment", [
        ("Stale badge lag max", "outages expiry continuity", "stale_after_expiry_ms", 3),
        ("Strict recovery", "outages expiry continuity", "strict_recovery_ms"),
        ("Draft after 90 s", "returns continuity", "deadline_ms.90.draft_ms paths.90.draft_ms"),
        ("Draft after 600 s", "returns continuity", "deadline_ms.600.draft_ms paths.600.draft_ms"),
        ("Without hints", "hint-loss", "hint_loss.latency_ms")])
    panel("Intake and live changes", [
        ("Intake", "intake", "percentiles"),
        ("Installed confirmation", "installed-v2", "confirmation"),
        ("Installed lookup", "installed-v2", "lookup"),
        ("Daemon change to paint", "daemon-paint", "from_launch_ms"),
        ("Sample to paint", "daemon-paint", "from_sample_ms")])
    panel("Cold starts exceeding 60 seconds out of 30 trials per reader and CPU load", [
        (reader + " at " + str(load) + " busy CPUs", f"pressure.{reader}.{load}", "timeouts", -1)
        for reader in ("companion", "session") for load in (0, 4)])
    print("## All attempts", file=out)
    table(out, head + ["Run", "Interrupted phase"], [
        prefix + [mode, attempt.get("failed_phase", "—")]
        for (prefix, mode, _), attempt in zip(attempts, report["attempts"], strict=True)])


def generate(manifest, out):
    spec = json.loads(manifest.read_text())
    require(spec["sources"] == runtime_sources(), "Use the corresponding release checkout")
    report = collect(manifest.parent, spec["logs"], spec["sources"])
    tables(report, manifest.parent, out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    generate(parser.parse_args().manifest, sys.stdout)
