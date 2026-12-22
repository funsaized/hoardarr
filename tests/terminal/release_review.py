"""Check the signed local decisions against private qualification evidence, offline.

The reviewer decides whether each exception is tolerable. This check verifies
the links and recorded outcomes. It never starts Hoardarr or grants permission.
"""
import argparse
from collections import Counter
from datetime import date, datetime, timedelta
import hashlib
from io import StringIO
import json
from pathlib import Path
import re
import stat
import sys
import tarfile
from uuid import UUID

from release_evidence import digest, regular, require, verify

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DECISIONS = HERE / "release"
PROTECTED = {"authority", "ownership", "isolation", "controls", "migration", "recovery"}
RESULTS = {"PASS", "FAIL", "UNTESTED"}


def read(path):
    return json.loads(path.read_bytes())


def identity(summary, source):
    return dict(runtime=summary["runtime"], demo=summary["demo"]["sha256"],
                compose=summary["compose"]["sha256"], source=source)


def source_inventory(folder, name):
    """Read the archive without unpacking or executing any files."""
    entries = read(regular(folder, name + ".json"))["files"]
    seen = set()
    with tarfile.open(regular(folder, name + ".tar.gz"), "r|gz") as archive:
        for member in archive:
            path = Path(member.name)
            require(member.isfile() and member.name in entries and member.name not in seen and
                    not path.is_absolute() and ".." not in path.parts and str(path) == member.name,
                    "Unexpected source member")
            mode, sha = entries[member.name]
            source = archive.extractfile(member)
            require(stat.S_IMODE(int(mode, 8)) == member.mode and
                    hashlib.file_digest(source, "sha256").hexdigest() == sha,
                    "Source differs from inventory " + member.name)
            seen.add(member.name)
    require(seen == entries.keys(), "Incomplete source archive")
    return entries


def dashboard_scope(candidate, surface, compatible):
    """Match the switch-back inventory to the reviewed source, including the tunnel."""
    from release_inventory import FIXED
    board = sorted(name.removeprefix("deploy/board/") + "\0" + sha + "\n"
                   for name, (_, sha) in candidate.items() if name.startswith("deploy/board/"))
    tunnel = candidate.get("deploy/devvm/hoardarr-board-tunnel@.service")
    snapshot = surface["artifacts"]
    require(bool(board) == bool(tunnel) == compatible, "Unexpected dashboard source")
    if compatible:
        expected = dict(files=len(board), sha256=hashlib.sha256("".join(board).encode()).hexdigest())
        require(len(board) == 42 and expected == snapshot["dashboard"]
                and tunnel[1] == snapshot["tunnel"], "Different compatibility inventory")
    typed = {op: path for op, path in surface["v2"]["effects"].items()
             if op.startswith("operations.")}
    require(len(typed) == 6 and typed == {
        op: "src/owner/fixed.ts → cli/main.ts " + form for op, form in FIXED.items()
    }, "Missing typed operation")


def check_inputs(files, recorded, retained):
    """Bind worker, client and benchmark identities to the *tested* source tree.

    The checkout can already be at milestone 8 when reviewing milestone 7.
    A later removal must neither hide nor invalidate the earlier sources.
    """
    expected = {"src/query_session.ts", "src/owner_trace.ts", "src/swamp.ts",
                "terminal/hoardarr", "terminal/light.json", "tests/owner_perf/seed.ts",
                "tests/terminal/storage_writer.ts", "tests/terminal/storage_server.ts",
                "tests/terminal/serve_fixture.ts", "tests/terminal/compare_readers.ts"}
    for name in files:
        path = Path(name)
        if ((path.parent == Path("src/owner") and path.suffix == ".ts") or
                (path.parent == Path("terminal") and path.suffix == ".mjs")):
            expected.add(name)
    require(expected == recorded.keys(), "Incomplete measured source set")
    for group in (recorded, retained):
        for name, sha in group.items():
            require(name in files and files[name][1] == sha, "Different candidate file " + name)


def package_witness(lines, exact, compatible):
    rows = [json.loads(line) for line in lines if line.startswith("{")]

    def one(field):
        row, = [item for item in rows if field in item]
        return row

    require(one("installed") == dict(installed=exact["application"], manifest=exact["manifest"],
                                     compatible=compatible), "Different installed runtime")
    require(one("research") == dict(research="installed validator", protected_agents=2,
                                   private_sockets=3, external_page_requests=0),
            "Missing research boundaries")
    units = one("units")
    require(len(units["compatibility_units"]) == (5 if compatible else 0),
            "Unexpected compatibility units")
    peer = one("tcp_listeners")
    require(peer["tcp_listeners"] == 0 and peer["replay"] == "unchanged" and
            peer["commands"] == peer["messages"] == peer["live_slots"] == 1,
            "Listener or duplicate effect")
    return one("recording")


def installed_run(tag, size, paths):
    """Resolve the one completed measurement, preserving every interrupted predecessor."""
    mode = "daemon-paint" if tag.startswith("live") else "installed-v2"
    row, = [r for r in paths if r["key"]==["devvm", "companion", size, mode]]
    require(len(row["completed"]) == 1, "Missing or ambiguous installed measurement")
    label, = row["completed"]
    first = f"{tag}-{size}"
    if label == first:
        return label, tag+"500-id"
    require(first in row["interrupted"] and re.fullmatch(tag+r"[b-z]-"+str(size),label)
            and label not in row["interrupted"], "Unidentified installed repeat")
    return label, label.split("-")[0]+str(size)+"-id"


def guest_recordings(folder, n, files, exact, completion):
    """Verify the package and decode both sizes of installed PTY traffic again."""
    from check_installed_io import daemon, messages
    for stem, checker, count in (("live", daemon, "changes"), ("inst", messages, "messages")):
        tag = stem + str(n)
        guest = regular(folder, f"logs/{tag}500-id").read_text().strip()
        require(re.fullmatch("[a-f0-9]{8}", guest), "Invalid guest ID")
        if stem == "live":
            lines = regular(folder, f"logs/{tag}-package").read_text().splitlines()
            cast = package_witness(lines, exact, n == 7)
            require(files[f"p{guest}/" + cast["recording"]]["sha256"] == cast["sha256"],
                    "Different installed isolation recording")
        for size in (500, 5000):
            mode = "daemon-paint" if stem == "live" else "installed-v2"
            if ["devvm", "companion", size, mode] in completion["missing"]:
                require(n == 7, "Unfinished installed release test")
                continue
            label, binding = installed_run(tag, size, completion["paths"])
            selected = regular(folder, "logs/"+binding).read_text().strip()
            require(re.fullmatch("[a-f0-9]{8}", selected), "Invalid installed guest ID")
            proof = read(regular(folder, f"logs/cells-{tag}-{size}"))
            name, = [path for path, meta in files.items()
                     if path.startswith(f"p{selected}/owner-{size}-") and path.endswith(".cast")
                     and meta["sha256"] == proof["recording"]]
            log = regular(folder, "logs/"+label)
            decoded = checker(log, regular(folder, name))
            require(decoded[count] == 100 and dict(decoded, log=digest(log),
                    recording=files[name]["sha256"]) == proof, "Changed installed trial")


def host_recordings(folder, n):
    """Check every confirmation, key, writer receipt and return even at the interim review."""
    from check_installed_io import messages
    for size in (500, 5000):
        trial = f"tours{n}/intake{size}"
        log = regular(folder, trial + "/run.log")
        cast = regular(folder, trial + "/inbox.cast")
        decoded = messages(log, cast)
        require(decoded["messages"] == 100 and dict(decoded, log=digest(log), recording=digest(cast))
                == read(regular(folder, f"logs/io-check{n}-{size}")), "Changed host trial")


def timing_cut(row, n, missing, *, supplement=False):
    """Only the reversible milestone 7 decision can precede the end of timing collection."""
    if missing:
        require(n == 7 and not supplement and row["decision"] == "ACCEPT WITH EXCEPTIONS",
                "Incomplete final timing run")
        cut = row.get("timebox", {})
        require(cut.get("pending") == missing and cut.get("required_before") == "milestone8"
                and row["checks"].get("unfinished_timings", {}).get("status") == "UNTESTED",
                "Outstanding trials must be recorded as untested")
        require(datetime.fromisoformat(cut["as_of"]).utcoffset() == timedelta(),
                "Expected UTC measurement cutoff")
    else:
        require("timebox" not in row, "Stale timing exception")


def retained_trials(previous, current):
    """A completed run may append trials. It may never replace an earlier observation."""
    by_file = {item["file"]: item for item in current["logs"]}
    require(previous["sources"] == current["sources"] and len(by_file) == len(current["logs"])
            and all(by_file.get(item["file"]) == item for item in previous["logs"]),
            "Changed or dropped earlier timing input")


def label_witness(proof):
    rows = proof["label_changes"]
    require([item["step"] for item in rows] ==
            ["original", "add", "version", "remove", "recreate", "rename", "remove-renamed"],
            "Incomplete label exercise")
    require(len({UUID(item["revision"]) for item in rows}) == len(rows) and
            proof["evidence"]["current"] >= len(rows) and proof["evidence"]["age_ms"]["max"] < 20000,
            "Missing fresh label revision")
    resources = [item["resource"] for item in rows]
    require([item[1] if item else None for item in resources] == [None, 1, 2, None, 1, 1, None]
            and len({UUID(item[0]) for item in resources if item}) == 4, "Wrong label identities")
    return str(UUID(proof["subject_id"]))


def controls(logs, n, sources):
    """These targeted trials supplement the full runs and never replace their scores."""
    from gates import outage_misses

    def capture(name, size):
        lines = regular(logs, name).read_text().splitlines()
        meta, proof = [json.loads(line) for line in lines if line.startswith("{")]
        require(meta["size"] == size and meta["reader"] == "companion" and meta["seed"] == 1473121
                and meta["sources"] == sources and meta["comparison"]["resources"] ==
                (1890 if size == 500 else 13322), "Different supplementary workload")
        return proof

    subjects = [label_witness(capture(f"label{n}-{size}", size)) for size in (500, 5000)]
    require(subjects[0] == subjects[1], "Different seeded subjects")
    held = capture(f"lease{n}-probe", 500)
    outage_misses(held)  # Validate the clock pairs. Five trials cannot satisfy the 100-trial gate.
    checks = held["strict_checks_ms"]
    require(len(checks) == 5 and any(row[1] > row[0] for row in checks),
            "No unannounced inventory during the targeted check")


def prior_hold(root, entry):
    """Keep the failed linked-draft witness tied to the superseded image."""
    folder = root / "evidence" / "7C"
    original = verify(folder, entry["evidence"])
    path = regular(folder, "logs/hold7c")
    require(digest(path) == entry["decision_file"], "Earlier decision changed")
    row = read(path)
    require(original["milestone"] == row["milestone"] == 7 and row["signer"] == "Astra"
            and row["verdict"] == "HOLD", "Missing earlier hold")
    for name in ("runtime", "demo", "compose"):
        require(original["artifacts"][name] == row[name], "Wrong superseded image")
    failed = [check for check in row["checks"] if check["status"] == "FAIL"]
    require(failed and all(check["evidence"] for check in failed), "Missing earlier failure")
    for check in failed:
        for name, expected in check["evidence"].items():
            require(digest(regular(folder, name)) == expected, "Changed failure witness")
    return original


def validate_decision(row, stage, prior, files):
    require(row["stage"] == stage and row["prior"] == prior, "Decision chain changed")
    require(row["signer"] == "Astra" and row["production"] is False, "Wrong scope or signer")
    date.fromisoformat(row["date"])
    require(row["scope"] and row["recovery"] and row["risks"], "Missing review context")
    verdict = row["decision"]
    eligible = {"GO", "HOLD"} if stage == "retirement" else {"ACCEPT", "ACCEPT WITH EXCEPTIONS", "HOLD"}
    require(verdict in eligible, "Unexpected verdict")
    checks = row["checks"]
    require(PROTECTED <= checks.keys(), "Missing protected review")
    for label, check in checks.items():
        require(check["status"] in RESULTS and check["finding"], "Invalid check " + label)
        for file in check["evidence"]:
            require(file in files, "Unindexed evidence " + file)
        if check["status"] == "PASS":
            require(check["evidence"], "Pass without evidence " + label)
        elif verdict != "HOLD":
            require(label not in PROTECTED, "Unresolved safety check " + label)
            require(verdict in {"GO", "ACCEPT WITH EXCEPTIONS"}, "Unacknowledged exception")
            require(all(check.get(key) for key in ("impact", "mitigation", "follow_up")),
                    "Unexplained exception " + label)


def reconcile(folder, row, n):
    evidence = verify(folder, row["evidence"])
    files = read(folder / "index.json")["files"]
    exact = json.loads((folder / f"logs/exact{n}").read_text().splitlines()[-1])
    artifacts = identity(exact, digest(folder / f"candidate{n}.json"))
    require(evidence["milestone"] == n and artifacts == evidence["artifacts"] == row["artifacts"],
            "Decision refers to a different candidate")
    host_recordings(folder, n)
    surface = read(folder / f"logs/surface{n}.json")
    require(surface["matrix_sha256"] == digest(folder / f"parity{n}/matrix/matrix.json"),
            "Matrix changed")
    require(exact["dashboard"] == (42 if n == 7 else 0) and
            bool(surface["artifacts"]["dashboard"]) == bool(surface["artifacts"]["tunnel"]) == (n == 7),
            "Inconsistent dashboard state")
    counts = [len(a) for a in (surface["jobs"], surface["v1"], surface["v2"]["reads"],
                               surface["v2"]["effects"], surface["operator_routes"])]
    require(counts == [13, 44, 31, 30, 56], "Unreviewed access surface")
    for job, details in surface["jobs"].items():
        require(all(details["assertions"][key] for key in ("success", "denial", "revisit")),
                "Incomplete job " + job)
    logs = folder / "logs"
    from release_journeys import assess
    require(read(logs / f"replays{n}.json") == assess(folder, str(n)), "Replay evidence changed")
    from release_recovery import reconcile as check_recovery
    require(read(logs / f"recovery{n}.json") == check_recovery(folder, str(n)),
            "Recovery witness changed")
    ports = read(logs / f"ports{n}.json")
    require(ports["compatible"] == (n == 7), "Wrong retirement phase")
    source = source_inventory(folder, f"verified{n}")
    original = read(folder.parent / "7" / "candidate7.json")["files"]
    for name, driver in ports["ports"].items():
        require(original["tests/"+name][1] == driver["original"], "Wrong browser test")
        for replacement in driver["replacements"]:
            for file, sha in replacement["sources"].items():
                require(source[file][1] == sha, "Unidentified replacement " + file)
    for file, sha in ports["retained"].items():
        require(source[file][1] == sha, "Changed retained file " + file)
    manifest = read(logs / f"qualified{n}-manifest.json")
    candidate = source_inventory(folder, f"candidate{n}")
    dashboard_scope(candidate, surface, n == 7)
    check_inputs(candidate, manifest["sources"], surface["artifacts"]["retained"])
    controls(logs, n, manifest["sources"])
    if "timebox" in row:
        require(read(regular(folder, "cut7/status.json")) == row["timebox"], "Wrong timing snapshot")
    stats = measurements(folder, files, exact, n, row)
    from check_ssh_draft import check as check_drafts
    require(read(logs / f"drafts{n}.json") == check_drafts(folder, n),
            "SSH draft or reattachment evidence changed")
    return files, dict(stage=row["stage"], decision=row["decision"], files=evidence["files"],
                       artifacts=artifacts, measurements=stats)


def measurements(folder, files, exact, n, row, *, supplement=False):
    logs = folder / "logs"
    prefix = "final7" if supplement else f"qualified{n}"
    suffix = "-final7" if supplement else str(n)
    score = read(logs / f"{prefix}-results.json")
    manifest = read(logs / f"{prefix}-manifest.json")
    attempts = score["attempts"]
    require([a["file"] for a in attempts] == [a["file"] for a in manifest["logs"]],
            "Mismatched trial ledger")
    for attempt in manifest["logs"]:
        require(files["logs/" + attempt["file"]]["sha256"] == attempt["sha256"],
                "Wrong trial input")
    from release_profiles import collect
    reconstructed = collect(logs, manifest["logs"], manifest["sources"])
    require(json.loads(json.dumps(reconstructed, allow_nan=False)) == score,
            "Scores differ from the original trials")
    from release_metrics import write_csv
    from release_tables import tables
    for name, writer in ((f"{prefix}.csv", write_csv), (f"tables{suffix}.md", tables)):
        output = StringIO()
        writer(reconstructed, logs, output)
        require(output.getvalue().encode() == regular(logs, name).read_bytes(),
                "Measurements differ from the original trials in " + name)
    from release_comparison import report as compare_profiles
    older = folder.parent / "7-complete/logs/final7-results.json" if n == 8 else None
    require(read(logs / f"comparison{suffix}.json") ==
            compare_profiles(logs / f"{prefix}-results.json", older),
            "Changed performance comparison")
    completion = score["completion"]
    timing_cut(row, n, completion["missing"], supplement=supplement)
    guest_recordings(folder, n, files, exact, completion)
    coverage = score["coverage"] + score["additional_coverage"]
    stats = dict(completed=completion["completed"], expected=completion["expected"],
                 attempts=len(attempts), paths=dict(Counter(item["status"] for item in coverage)),
                 gates={item["gate"]: item["status"] for item in score["measured_gates"]})
    require(stats == row["measurements"], "Timing or coverage results changed")
    require(len(coverage) == completion["expected"] and set(stats["gates"].values()) <= RESULTS,
            "Invalid coverage")
    from release_transport import report
    links = read(logs / f"transport{suffix}.json")
    require(links == report(logs / f"{prefix}-manifest.json"), "SSH trace changed")
    require(all(trial["pty"] != "FAIL" for link in links for trial in link["attempts"]),
            "Mismatched input at PTY")
    if row["checks"]["performance"]["status"] == "PASS":
        require(set(stats["paths"]) == set(stats["gates"].values()) == {"PASS"}
                and not completion["missing"], "Timing failures cannot count as a pass")
    return stats


def complete_compatible(root, entry, decision):
    """Verify the rest of the original 7 runs before accepting the terminal-only build."""
    original = root / "evidence" / "7"
    folder = root / "evidence" / "7-complete"
    proof = verify(folder, entry["evidence"])
    require(proof["milestone"] == 7 and proof["artifacts"] == decision["artifacts"],
            "The compatible candidate changed during testing")
    exact = json.loads(regular(original, "logs/exact7").read_text().splitlines()[-1])
    before = read(regular(original, "logs/qualified7-manifest.json"))
    after = read(regular(folder, "logs/final7-manifest.json"))
    retained_trials(before, after)
    old_files = read(regular(original, "index.json"))["files"]
    files = read(regular(folder, "index.json"))["files"]
    pending = {item["file"] for item in after["logs"]}
    for path in old_files:
        if path.startswith("cut7/trials/"):
            name = Path(path).name
            require(name in pending and regular(folder, "logs/" + name).read_bytes().startswith(
                    regular(original, path).read_bytes()), "Interrupted or replaced trial " + name)
    stats = measurements(folder, files, exact, 7, entry, supplement=True)
    return dict(measurements=stats, files=proof["files"], evidence=proof["sha256"])


def review(root, through):
    previous = HERE / "milestone6-integration.json"
    require(read(previous)["progress"]["approved"] == 6, "Check the original approval")
    results = []
    compatible = read(DECISIONS / "milestone7.json")
    for stage, n in (("milestone7", 7), ("retirement", 7), ("milestone8", 8)):
        path = DECISIONS / (stage + ".json")
        entry = read(path)
        if stage == "retirement":
            prior = read(previous)
            require(all(entry[key] == prior[key] for key in ("artifacts", "evidence", "measurements")),
                    "Review the same milestone 7 release")
            require(entry["checks"]["performance"]["status"] ==
                    prior["checks"]["performance"]["status"], "Timing verdict changed")
            require(entry.get("timebox") == prior.get("timebox") and
                    ("timebox" not in prior or
                     entry["checks"]["unfinished_timings"]["status"] == "UNTESTED"),
                    "Retirement review cannot remove pending trials")
            result = dict(stage=stage, decision=entry["decision"])
        else:
            files, result = reconcile(root / "evidence" / str(n), entry, n)
            if n == 7:
                result["prior_hold"] = prior_hold(root, entry["prior_hold"])
        validate_decision(entry, stage, digest(previous), files)
        if n == 8:
            supplement = entry["completion7"]
            require(supplement["checks"]["performance"]["status"] ==
                    entry["checks"]["compatible_timings"]["status"],
                    "Missing compatible timing follow-up")
            result["completion7"] = complete_compatible(root, supplement, compatible)
            sys.path.insert(0, str(ROOT / "tools"))
            from assemble_release import verify as verify_kit
            kit = verify_kit(root / "release", entry["kit"])
            require(identity(kit, kit["source_manifest"]) == entry["artifacts"],
                    "Release differs from qualification")
            result["kit"] = kit["sha256"]
        results.append(dict(result, decision_file=digest(path)))
        if stage == through:
            return results
        require(entry["decision"] != "HOLD", "Cannot advance past a hold")
        previous = path
    raise ValueError("Unknown review stage")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="Directory containing private evidence and release")
    parser.add_argument("--through", choices=["milestone7", "retirement", "milestone8"],
                        default="milestone8")
    args = parser.parse_args()
    print(json.dumps(review(args.root, args.through), indent=2))
