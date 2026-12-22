"""Recheck the archived measurements, their coverage and the unedited terminal recording."""
import argparse
import collections
import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess
import sys

from gates import check_rows, checks, verify_series

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
APPROVED = HERE / "milestone2.json.gz"
HISTORICAL = HERE / "reader-baseline.json.gz"
PROFILES = {"devvm": ("session", "companion"), "compose": ("paged", "companion"),
            "demo": ("session", "paged", "companion")}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def measurement_bytes(path):
    """Keep the identity of the original JSON independent of its storage format."""
    raw = path.read_bytes()
    return gzip.decompress(raw) if path.suffix == ".gz" else raw


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def result(checks):
    if any(check["misses"] for check in checks):
        return "FAIL"
    if not checks or any(check.get("untested") for check in checks):
        return "UNTESTED"
    return "PASS"


def census(comparison, size):
    require(comparison["size"] == size and comparison["resources"] == (1890 if size == 500 else 13322),
            "Wrong projected resource count")
    for name in ("descriptorsSha256", "projectionSha256", "entriesSha256"):
        require(re.fullmatch("[0-9a-f]{64}", comparison[name]), "Missing "+name)


def active_measurements(run):
    for key in ("missed_inputs","timeouts","dropped_frames","inventories_during_keys"):
        require(type(run[key]) is int and run[key] >= 0, "Missing "+key)
    for key in ("edit","preview","sample","single","burst"):
        require(run["cell_checks"][key] == run["ms"][key]["n"], "Unobserved "+key+" result")
    for role, peak in zip(("client","service"),run["sampled_private_peak_KiB"],strict=True):
        tree = run["active_and_idle"][role]
        require(tree["process_pss_peak_KiB"] and 0 < tree["private_KiB"]["max"] <= peak,
                "Incomplete "+role+" memory accounting")
        for name in ("cpu_percent","private_KiB","pss_KiB"):
            require(tree[name]["n"] > 0, "Missing "+role+" "+name)
    for stage in ("processes","page","inventory","target","socket","socket_bytes"):
        require(run["reads"][stage] > 0, "Missing "+stage+" count")


def heap_policy(meta, policy=None):
    """Do not accept an instrumented service as a default launch, or vice versa."""
    if policy is None:
        require("diagnostic_service_flags" not in meta, "Heap control cannot qualify the default")
        return
    flags = {"growth": "--heap-growing-percent=40", "compact": "--optimize-for-size"}
    require(meta["reader"] == "paged" and policy in flags and
            meta.get("diagnostic_service_flags") == [flags[policy]], "Wrong service heap control")


def source_identity(meta, profile, pins, sources, *, heap=None):
    heap_policy(meta, heap)
    guest = profile=="devvm"
    size, reader = meta["size"], meta["reader"]
    require(size in (500,5000) and reader in PROFILES[profile], "Unexpected reader or size")
    require(meta["starting_resources"] == (1891 if size == 500 else 13323) and meta["seed"] == 1473121,
            "Wrong synthetic fixture")
    binary = {"paged":pins, "session":pins["derivative"], "companion":pins["reader"]}[reader]
    writer = pins["derivative"] if guest or reader == "session" else pins
    require(meta["sha256"] == binary["sha256"] and meta["pinned"] == binary["version"]
            and meta["official"] == "swamp " + pins["version"]
            and meta["official_sha256"] == pins["sha256"] and meta["writer_sha256"] == writer["sha256"],
            "Binary mismatch")
    require(meta["storage"] == ("DevVM durable 9p" if guest else "local demo"),
            "Wrong fixture storage")
    require(all(re.fullmatch("[0-9a-f]{64}",meta["binaries"][tool]) for tool in ("deno","node")),
            "Missing runtime digests")
    require(all(meta["sources"].get(k)==v for k,v in sources.items()), "Runtime sources differ")
    census(meta["comparison"],size)
    return binary


def calibration(host, guest):
    """Check the minimum round-trip bound separately from in-guest latency."""
    pairs = host["calibration_ms"]
    require(len(pairs) == host["clock_samples"] >= 10 and
            all(0 < half_rtt < math.inf and math.isfinite(offset) for half_rtt,offset in pairs) and
            list(min(pairs)) == [host["uncertainty_ms"],host["guest_offset_ms"]],
            "Missing or inconsistent clock calibration")
    for load in (host["host_load"],guest["load"]):
        require(len(load)==3 and all(0 <= n < math.inf for n in load), "Missing host or guest load")


def same_resources(witness, expected):
    """Include the image and any auxiliary records emitted by the five seed behaviors."""
    require(re.fullmatch("[0-9a-f]{64}", witness["before"]) and
            witness["before"] == witness["after"], "Swamp inventory changed")
    groups = witness["kinds"]
    require(sum(count for _,spec,count in groups if spec) == expected
            and sum(count for _,_,count in groups) == witness["resources"]
            and ["artwork","image",1] in groups, "Incomplete unfiltered census")


def unchanged_inventory(witness, expected):
    same_resources(witness, expected)
    require(witness["viewers"] == 4 and witness["denied_drafts"] == 8
            and witness["denied_requests"] == 2 and witness["writer_commands"] == 0,
            "Missing read-only checks")
    proof = witness["evidence"]
    require(proof["confirmed"] >= 2 and proof["current"] == proof["age_ms"]["n"] >= 8
            and proof["age_ms"]["max"] < 20000, "Missing current or restored readings")


def read_only_coverage(report, pins):
    full = report.get("format") == 2
    missing = ({(profile, reader, n) for profile, readers in PROFILES.items()
                for reader in readers for n in (500,5000)} if full else
               {(n, reader) for n in (500,5000) for reader in PROFILES["demo"]})
    for name, rows in report.get("read_only", {}).items():
        guest = "guest_offset_ms" in rows[0]
        profile = "devvm" if guest else "compose" if name.startswith("compose") else "demo"
        meta, result = rows[2:] if guest else rows
        require(result.get("profile", "demo") == profile, "Wrong read-only environment")
        binary = source_identity(meta, profile, pins, report["sources"])
        if guest:
            calibration(*rows[:2])
            machine = rows[1]
            require(machine["storage"] == "9p" and machine["cpus"] == 4 and not machine["swap"]
                    and 3500*1024 < machine["memory_KiB"] <= 4096*1024 and
                    machine["programs"][binary["version"]] == binary["sha256"],
                    "Missing read-only guest identity")
        size, reader = meta["size"], meta["reader"]
        require(size == result["size"] and reader == result["reader"] and
                meta["comparison"]["projectionSha256"] == report["fixture_projections"][str(size)],
                "Wrong read-only test fixture")
        unchanged_inventory(result["read_only"], meta["starting_resources"])
        if full:
            proof_identity([result["read_only"]],reader)
        missing.discard((profile, reader, size) if full else (size, reader))
    return sorted(missing)


def qualify(rows, profile, mode, pins, sources, *, heap=None):
    """A complete run is distinct from a smoke test, partial log or a process double."""
    guest = "guest_offset_ms" in rows[0]
    require(guest == (profile == "devvm"), "Wrong measurement environment")
    meta, *samples = rows[2:] if guest else rows
    size, reader = meta["size"], meta["reader"]
    require(heap is None or (profile,mode)==("demo","active"), "Unexpected heap experiment")
    binary = source_identity(meta,profile,pins,sources,heap=heap)
    if guest:
        require(rows[0]["clock_samples"] >= 10 and rows[0]["uncertainty_ms"] >= 0,
                "Missing host/guest clock calibration")
        require(rows[1]["programs"][binary["version"]] == binary["sha256"], "Guest binary mismatch")
    checks = check_rows(rows)
    if mode in ("suite", "clients", "returns", "recovery", "continuity", "active", "active_recovery"):
        final = samples[-1]["comparison_after"]
        census(final,size)
        require(all(final[k] != meta["comparison"][k] for k in
                    ("descriptorsSha256","projectionSha256","entriesSha256")),
                "The final oracle did not see the mutation")
    if mode == "suite":
        require(len(samples) == 6 and len(checks) == 5, "Incomplete service suite")
        idle = samples[:3]
        active, recovery = samples[3:5]
        active_measurements(active)
        require(all(r["scopes"] and r["evidence"] for r in idle), "Missing scoped idle accounting")
        require(all(s["memory_peak_bytes"] > 0 for r in idle for s in r["scopes"]),
                "Missing cgroup peaks")
        for run in idle:
            pss = run.get("pss_peak_KiB") or [s["sampled_pss_peak_KiB"] for s in run["scopes"]]
            require(len(pss) == 1 + run["viewers"] and all(pss), "Missing process samples")
        if profile == "compose":
            require("Compose" in active["profile"] and all(
                "container" in r["accounting"] for r in idle), "Missing Compose accounting")
        require(active["active_and_idle"] and active["evidence"] and recovery["cumulative_evidence"],
                "Missing active tree or current evidence")
        require(len(active["writes_ms"]["samples"]) >= 200 and active["propagation_ms"]
                and recovery["read_after_write"] >= 100, "Incomplete write timings")
        require(not meta.get("writer_counter_ms"), "A counter cannot stand in for a bare CLI run")
    elif mode in ("active","active_recovery"):
        require(len(samples) == (1 if mode=="active" else 3) and
                len(checks) == (1 if mode=="active" else 2) and samples[0]["evidence"]
                and len(samples[0]["writes_ms"]["samples"]) >= 200 and samples[0]["propagation_ms"]
                and not meta.get("writer_counter_ms"), "Incomplete active repeat")
        if mode == "active_recovery":
            require(samples[1]["cumulative_evidence"] and samples[1]["read_after_write"] >= 100,
                    "Missing recovery repeat")
        active_measurements(samples[0])
        for role in ("service","client"):
            accounting = samples[0]["active_and_idle"][role]["cpu_accounting"]
            require(accounting["elapsed_s"] > 0 and accounting["cpu_s"] > 0, "No CPU control")
        if profile == "compose":
            require("Compose" in samples[0]["profile"], "Missing Compose repeat")
    elif mode == "clients":
        require(len(samples) == 7 and len(checks) == 6 and samples[-1]["evidence"]
                and all(r["cumulative_evidence"] for r in samples[:4]), "Incomplete terminal suite")
        opening = samples[5]["opening"]
        for column,key in enumerate(("socket_ms","visible_ms","bytes")):
            verify_series([r[column] for r in opening["samples"]],opening[key])
    elif mode in ("returns", "outages", "continuity"):
        require(len(samples) == len(checks) == (2 if mode == "continuity" else 1)
                and all(r["evidence"] for r in samples), "Incomplete continuity run")
        if mode != "outages":
            run = samples[-1]
            for delay in (90,600):
                for k,stats in run["paths"][str(delay)].items():
                    verify_series([r[k] for r in run["returns"] if r["restart"] == (delay==600)],stats)
        if mode != "returns":
            require(samples[0]["fault"] == ("missing launcher" if reader == "paged"
                    else "paused query process"), "Wrong fault for reader")
            for column,key in enumerate(("stale_after_expiry_ms","recovery_cells_ms","strict_recovery_ms")):
                verify_series([r[column] for r in samples[0]["samples"]],samples[0][key])
    elif mode == "recovery":
        require(len(samples)==1 and samples[0]["evidence"] and profile=="demo" and
                meta["writer_counter_ms"] == 200 and
                meta["sources"].get("src/owner/catalog-notices.ts") ==
                digest(ROOT / "src/owner/catalog-notices.ts"), "Expected independent writer counter")
    else:
        raise ValueError("Unknown mode "+mode)
    return (profile, reader, size, mode), checks


def required():
    for profile, readers in PROFILES.items():
        for reader in readers:
            for size in (500,5000):
                for mode in ("suite", "clients"):
                    yield profile,reader,size,mode
                if profile=="demo":
                    for mode in ("returns","outages","recovery"):
                        yield profile,reader,size,mode
                else:
                    yield profile,reader,size,"continuity"


def summarize(coverage):
    summary = []
    for key in required():
        states = coverage.get(key, [])
        status = ("FAIL" if "FAIL" in states else
                  "UNTESTED" if not states or "UNTESTED" in states else "PASS")
        summary.append(dict(profile=key[0],reader=key[1],size=key[2],mode=key[3],status=status))
    return summary


def category(check):
    if "viewers" in check:
        return "idle"
    if "rtt" in check:
        return "ssh"
    return next((k for k in ("presentation","interaction","recovery","returns","outages")
                 if check.get(k)), "active")


def echo_comparison(report, coverage):
    """Describe a proposed first-character budget without changing any gate or decision."""
    limit = 75

    def unchanged(miss):
        metric = miss["metric"]
        echo = re.fullmatch(r"first_echo(_(cold|warm|corrupt|restart))?_p95_ms", metric)
        echo = echo or metric in ("warm_echo_p95_ms", "cold_echo_p95_ms", "restart_echo_p95_ms")
        value = miss.get("observed")
        # Never waive missing observations, nonfinite times, or failures of input readiness.
        return not (echo and type(value) in (int, float) and 0 <= value <= limit)

    groups = {}
    for row in coverage:
        key = row["profile"], row["reader"], row["size"]
        group = groups.setdefault(key, dict(profile=key[0], reader=key[1], size=key[2],
                                           highest_p95_ms={}, states=set(), failures=[]))
        group["states"].add(row["status"])
    for name, run in report["runs"].items():
        if run["stage"] not in ("qualification", "repeat"):
            continue
        first = run["checks"][0]
        group = groups[run["profile"], first["reader"], first["size"]]
        peaks = group["highest_p95_ms"]
        for row in run["rows"]:
            samples = row.get("ms", {})
            if "first_echo_ms" in row:
                samples = {k: row[k] for k in ("input_armed_ms", "first_echo_ms")}
            for key, metric in samples.items():
                if key.startswith(("first_echo_", "input_armed_")):
                    label = "armed" if key.startswith("input_armed_") else "first_echo"
                    peaks[label] = max(peaks.get(label, 0), metric["p95"])
        for check in run["checks"]:
            group["failures"].extend(dict(run=name, metric=m["metric"])
                                     for m in check["misses"] if unchanged(m))
    for item in report["attempts"]:
        if "qualification" in item:
            group = groups[tuple(item["qualification"][:3])]
            group["failures"].append(dict(run=item["id"], metric="incomplete"))
    for group in groups.values():
        states = group.pop("states")
        complete = "UNTESTED" if "UNTESTED" in states else "PASS"
        group["original"] = "FAIL" if "FAIL" in states else complete
        group["proposed"] = "FAIL" if group["failures"] else complete
    scheduling = []
    for row in report["scheduling_results"]:
        failures = [m["metric"] for m in row["failures"] if unchanged(m)]
        scheduling.append(dict(evidence=row["evidence"], size=row["size"], storage=row.get("storage"),
                               competitors=row["competitors"], original=row["status"],
                               proposed="FAIL" if failures else "PASS", failures=failures))
    return dict(adopted=False, first_visible_echo_p95_ms=limit,
                qualification=list(groups.values()), scheduling=scheduling)


def scheduling_samples(run):
    """Recompute both sides of a paired run, including CPU wait at the visible echo."""
    samples = run["trials"]
    require(len(set(run["cpus"])) == 4 and run["competitors"] in (0,4)
            and len(samples) > 0 and len(samples)%2 == 0, "Unpaired scheduling run")
    for i,row in enumerate(samples):
        require(row["restart"] is (i%2==0) and 0 < row["armed"] <= row["echo"]
                and row["renderer"]["runnable_wait_ms"] >= 0, "Missing or reordered launch")
    for metric,stats in run["measurements"].items():
        verify_series([r[metric] for r in samples if metric in r],stats)
    verify_series([r["renderer"]["runnable_wait_ms"] for r in samples],run["renderer_wait_ms"])
    if "by_state" in run:
        for state in ("warm","restart"):
            arm = [s for s in samples if s["restart"] == (state == "restart")]
            for metric in ("armed","echo","current"):
                verify_series([r[metric] for r in arm],run["by_state"][state][metric])
    if run.get("warm_lite") is not None:
        other = run["warm_lite"]
        rows = other["trials"]
        require(len(rows) == len(samples)//2 and all(not r["restart"] and
                0 < r["armed"] <= r["echo"] for r in rows), "Unpaired alternative warm launches")
        for metric in ("armed","echo","current"):
            verify_series([r[metric] for r in rows],other[metric])
        all_rows = samples + rows + [row for arm in run["cold"].values() for row in arm["trials"]]
        for row in all_rows:
            timings = row["renderer"]
            require(0 <= timings["observer_wait_ms"] < math.inf, "Invalid observer wait")
            if "stolen_cpu_ms" in samples[0]:
                require(0 <= timings["guest_steal_ms"] < math.inf, "Invalid echo steal time")
    if run.get("cold") is not None:
        require(set(run["cold"]) == {"standard","lite"}, "Unpaired cold runs")
        for arm in run["cold"].values():
            rows = arm["trials"]
            require([r["order"] for r in rows] == list(range(len(samples)//2)),
                    "Missing or repeated cold trial")
            for row in rows:
                require(0 < row["armed"] <= row["echo"] and
                        len(row["edits"])+row["missed_inputs"] == 40 and
                        len(row["gaps"])+row["skipped_prefixes"]+1 == len(row["edits"]),
                        "Missing cold input observation")
            for key in ("skipped_prefixes","missed_inputs","timeouts"):
                require(sum(r[key] for r in rows) == arm[key], "Lost cold timing failures")
            for key in ("armed","echo"):
                verify_series([r[key] for r in rows],arm[key+"_ms"])
            verify_series([x for r in rows for x in r["edits"]],arm["all_edits_ms"])
            verify_series([x for r in rows for x in r["edits"][1:]],arm["later_edits_ms"])
            verify_series([x for r in rows for x in r["gaps"]],arm["gap_ms"])


def scheduling_limits(run, launcher="standard"):
    """Use the same launch and editing limits on both sides of the contention test."""
    failed, limit, timing = checks(run)
    cold = run["cold"][launcher]
    timing("cold_armed",cold["armed_ms"],30,50,70)
    timing("cold_echo",cold["echo_ms"],30,50,70)
    timing("cold_typing",cold["all_edits_ms"],1200,16,25)
    limit("gap_ms",cold["gap_ms"]["max"],100)
    for key in ("skipped_prefixes","missed_inputs","timeouts"):
        limit(key,cold[key],0)
    if launcher == "standard":
        for state in ("restart","warm"):
            arm = run["by_state"][state]
            timing(state+"_armed",arm["armed"],30,50,70)
            timing(state+"_echo",arm["echo"],30,50,70)
        timing("historical",run["measurements"]["historical"],30,500,800)
        timing("warm",run["by_state"]["warm"]["current"],30,150,250)
        timing("restart_strict",run["by_state"]["restart"]["current"],30,2000,3000)
    elif run.get("warm_lite"):
        timing("warm_armed",run["warm_lite"]["armed"],30,50,70)
        timing("warm_echo",run["warm_lite"]["echo"],30,50,70)
        timing("warm",run["warm_lite"]["current"],30,150,250)
    return failed


def scheduling_costs(run):
    """Keep process costs, observer delays and wall latency separate for each kind of launch."""
    from benchmark import quantiles
    key_limit, history_limit = (50,500) if run["size"] == 500 else (70,800)
    def summarize(samples):
        def series(values):
            require(all(0 <= v < math.inf for v in values), "Missing process measurement")
            return quantiles(values)
        renderers = [trial["renderer"] for trial in samples]
        costs = {key:series([r[key] for r in renderers]) for key in (
            "run_ms","runnable_wait_ms","observer_wait_ms","major_faults","block_io_ticks",
            "physical_read_bytes")}
        if "guest_steal_ms" in renderers[0]:
            costs["guest_steal_ms"] = series([r["guest_steal_ms"] for r in renderers])
        costs["echo_ms"] = series([s["echo"] for s in samples])
        costs["echo_over_limit"] = sum(s["echo"] > key_limit for s in samples)
        return costs
    restored = [r for r in run["trials"] if r["restart"]]
    costs = dict(restart=summarize(restored),warm=summarize([r for r in run["trials"] if not r["restart"]]),
                 cold=summarize(run["cold"]["standard"]["trials"]),
                 cold_lite=summarize(run["cold"]["lite"]["trials"]),
                 warm_lite=summarize(run["warm_lite"]["trials"]))
    for label, arm in (("cold", "standard"), ("cold_lite", "lite")):
        # A later, longer prompt can prove the edit arrived. It cannot prove
        # the skipped prompt appeared. The raw trace retains all input times
        # and the number of skipped prefixes per launch, not their positions.
        peaks = []
        for row in run["cold"][arm]["trials"]:
            missing = row["skipped_prefixes"] or row["missed_inputs"] or row["timeouts"]
            peaks.append(math.inf if missing else max(row["edits"]))
        costs[label]["worst_prefix_per_launch_ms"] = {
            key: value if math.isfinite(value) else "Infinity"
            for key, value in quantiles(peaks).items()}
    history = costs["restart"]
    history["historical_ms"] = quantiles([s["historical"] for s in restored])
    history["historical_over_limit"] = sum(s["historical"] > history_limit for s in restored)
    # Thread names vary by kernel. Don't turn a missing observation into zero wait.
    captured = [s["worker_threads"] for s in restored if s["worker_threads"]]
    history["worker_samples"] = len(captured)
    if captured:
        for key in ("run_ms","runnable_wait_ms","major_faults","physical_read_bytes","block_io_ticks"):
            history["worker_"+key] = quantiles([sum(t[key] for t in threads) for threads in captured])
    return costs


def scheduling_results(report):
    """The alternative launcher and the process double are controls, never replacements."""
    out = []
    for group in ("scheduling","kvm_scheduling"):
        for name,rows in report["diagnostics"].get(group,{}).items():
            guest = "guest_offset_ms" in rows[0]
            meta = rows[2] if guest else rows[0]
            for run in rows:
                if not run.get("cold") or len(run["trials"]) < 60:
                    continue
                profile = ("kvm" if group == "kvm_scheduling" else
                           "double" if "comparison" not in meta else
                           "devvm" if guest else "compose" if name.startswith("compose") else "demo")
                misses = scheduling_limits(run)
                result = dict(evidence=name,profile=profile,reader=run["reader"],size=run["size"],
                              storage=run.get("storage",meta.get("storage")),
                              competitors=run["competitors"],status="FAIL" if misses else "PASS",
                              failures=misses,lite_failures=scheduling_limits(run,"lite"))
                if report.get("format") == 2:
                    result["costs"] = scheduling_costs(run)
                out.append(result)
    # A timed-out initial load has no paired samples. Retain its failure in
    # the pressure matrix even if a later run completes. It supplies no
    # coverage and cannot contribute zeroes to any latency distribution.
    for attempt in report.get("attempts", []):
        if "scheduling_timeout" not in attempt:
            continue
        name, failure = attempt["id"], attempt["scheduling_timeout"]
        rows = report["diagnostics"]["scheduling"][name]
        guest = "guest_offset_ms" in rows[0]
        meta = rows[2] if guest else rows[0]
        require("comparison" in meta and attempt["elapsed"] == failure["elapsed"] == "Infinity"
                and failure["competitors"] == 4 and failure["timeouts"] == 1
                and [r["competitors"] for r in rows if "competitors" in r] == [0],
                "Expected an interrupted stress trial after a completed baseline")
        if failure.get("recovered"):
            require(0 < failure["recovery_ms"] < math.inf and failure["at_release"]
                    and failure["after_release"], "Missing recovery timings")
            proof_identity([failure], meta["reader"])
        out.append(dict(evidence=name, profile="devvm" if guest else "compose",
                        reader=meta["reader"], size=meta["size"], storage=meta["storage"],
                        competitors=4, status="FAIL", incomplete=True,
                        failures=[dict(metric="timeouts", observed=1, limit=0)]))
    return out


def memory_samples(meta, run):
    """Private executable pages stay in the tree total, including on a tmpfs."""
    require(run["isolated_image"] and run["writer_commands"] == 0
            and re.fullmatch("[0-9a-f]{64}",run["before"]) and run["before"] == run["after"]
            and run["resources"] >= meta["starting_resources"]
            and run["size"] == meta["size"] and run["reader"] == meta["reader"],
            "Changed memory control")
    if "viewers" in run:
        require(run["seconds"] >= 1800 and run["viewers"] == 1 and len(run["scopes"]) == 2,
                "Incomplete private-image idle control")
        check_rows([run])
        return
    rows = run["samples"]
    require(len(rows) == 35, "Incomplete shared-page observation")
    for i,row in enumerate(rows):
        parts = row["parts_KiB"]
        require(row["peer"] is bool((i//5)%2) and row["cycle"] == (i+5)//10
                and (not i or row["elapsed_s"] > rows[i-1]["elapsed_s"]),
                "Wrong peer schedule")
        require(len(parts) == 2 and row["reader_KiB"]["runtime"] > 0 and
                sum(p["Private_Clean"]+p["Private_Dirty"] for p in parts) == row["private_KiB"],
                "Missing private pages")


def cpu_samples(meta, run):
    """Check the separate accounting experiment without substituting it for an idle run."""
    require(run["size"] == meta["size"] and run["reader"] == meta["reader"]
            and run["reads"]["processes"] > 1, "No child transitions in the CPU control")
    census(run["comparison_after"], run["size"])
    require(run["comparison_after"]["projectionSha256"] != meta["comparison"]["projectionSha256"],
            "CPU control did not observe changes")
    require(run["fields"] == ["kind","begin","written","ack","cells"], "Unknown CPU sample")
    rows = run["samples_ms"]
    require(len(rows) >= 200 and len(rows)%2 == 0, "Missing CPU control pairs")
    for i,(kind,start,write,ack,paint) in enumerate(rows):
        require(kind == ("single","burst")[i%2] and start-2 <= write <= min(ack,paint)+2,
                "Missing durable change in CPU control")
    for kind in ("single","burst"):
        verify_series([p-w for k,_,w,_,p in rows if k==kind],run["propagation_ms"][kind])
    stats = run["cpu_control"]
    for field in ("cpu","cgroup"):
        counter = stats[field+"_accounting"]
        require(stats[field+"_percent"]["n"] > 0 and counter["cpu_s"] > 0
                and counter["elapsed_s"] > 0, "Missing CPU accounting")
    proof = run["evidence"]
    require(proof["confirmed"] >= 1 and proof["current"] == proof["age_ms"]["n"] > 0
            and 0 <= proof["age_ms"]["max"] < 20000, "Unconfirmed CPU control frames")


def component_samples(meta, run):
    """Distinguish a fresh process, a hint and a complete transactional comparison."""
    reader = meta["reader"]
    stats = run["components"]
    require(run["size"] == meta["size"] and run["reader"] == reader and
            stats["matched_rows"] == meta["comparison"]["resources"], "Partial component inventory")
    shapes = stats["shapes"]
    frame = {"first_ms","output_ms","wall_ms","decode_ms","bytes"}
    if reader == "paged":
        names = {"version","empty","ids","inventory","first_page_metadata","first_page_bodies"}
        expected = {name:frame | {"cpu_ms","exit_ms"} for name in names}
        pages = math.ceil(stats["matched_rows"]/5000)
        processes = 100*(len(names)+pages-1)
        if pages > 1:
            expected["original_inventory"] = expected["inventory"] | {"processes"}
            pages_run = shapes["original_inventory"]["processes"]
            require(pages_run["p50"] == pages_run["max"] == pages, "Missing original page")
    else:
        processes = 100
        compare = reader == "companion"
        require(reader in ("session","companion") and stats["compared"] is compare and
                stats["untimed_scope_probe"] == 1, "Unexpected session capabilities")
        expected = dict(launch=frame | ({"auth_gate_ms"} if compare else set()),
                        hint=frame, inventory=frame, repeat=frame, connection={"cpu_ms"})
    require(stats["processes"] == processes and shapes.keys() == expected.keys(),
            "Incomplete CLI component test")
    for name, fields in expected.items():
        require(shapes[name].keys() == fields, "Unexpected component counters for "+name)
        for series in shapes[name].values():
            require(series["n"] == 100 and
                    0 <= series["p50"] <= series["p95"] <= series["p99"] <= series["max"] < math.inf,
                    "Invalid component timings for "+name)


def latest_samples(meta, run):
    """Count changed IDs as hints only. Check all the work against a separate final census."""
    require(meta["reader"] == run["reader"] == "session" and meta["size"] == run["size"]
            and "writer_counter_ms" not in meta, "Unexpected newest-ID source")
    stats = run["latest"]
    require(stats["processes"] == 1 and stats["writes"] >= 100
            and stats["shapes"].keys() == {"scoped","any"}, "Incomplete newest-ID trial")
    for probes in stats["shapes"].values():
        require(0 < probes["first_ms"] < math.inf and 0 < probes["quiet_cpu_s"] < math.inf
                and 0 <= probes["changed"] <= stats["writes"], "Invalid newest-ID counts")
        for key in ("quiet_ms","after_write_ms"):
            series = probes[key]
            require(series["n"] == stats["writes"] and
                    0 <= series["p50"] <= series["p95"] <= series["p99"] <= series["max"] < math.inf,
                    "Missing newest-ID timings")
    census(run["comparison_after"],run["size"])
    require(run["comparison_after"]["projectionSha256"] != meta["comparison"]["projectionSha256"],
            "No change in projected records")


def loss_samples(meta, run):
    """A real inventory and changed projection must survive loss of both scheduling signals."""
    require(meta["reader"] == run["reader"] == "companion" and meta["size"] == run["size"]
            and "writer_counter_ms" not in meta, "Unexpected extra recovery path")
    reads = run["reads"]
    fault = run["hint_loss"]
    evidence = run["evidence"]
    samples = fault["samples_ms"]
    count = len(samples)
    require(count >= 100 and fault["fields"] == ["written","ack","current_cells"] and
            all(0 <= w <= min(ack,paint)+2 for w,ack,paint in samples), "Missing writer observation")
    verify_series([p-w for w,_,p in samples], fault["latency_ms"])
    require(reads.get("notice",0)==0 and reads["processes"]==1 and
            fault["distinct_delivered"]==1 and
            fault["relayed_hints"] > fault["hidden_changes"] >= count,
            "Missing fault or an additional notice")
    require(reads["target"] >= count and reads["inventory"] >= count and
            evidence["confirmed"] >= count and evidence["current"] == evidence["age_ms"]["n"] >= count
            and 0 <= evidence["age_ms"]["max"] < 20000, "Missing recovery evidence")
    census(run["comparison_after"],run["size"])
    require(run["comparison_after"]["projectionSha256"] != meta["comparison"]["projectionSha256"],
            "Recovery oracle did not see changes")


def scheduling_coverage(report, pins):
    """Count full paired tests separately from short trials and launcher experiments."""
    expected = {(platform,reader,n,jobs) for platform,readers in PROFILES.items()
                for reader in readers for n in (500,5000) for jobs in (0,4)}
    expected.update(("double","session",n,jobs) for n in (500,5000) for jobs in (0,4))
    measured = {}
    for name,rows in report["diagnostics"]["scheduling"].items():
        guest = "guest_offset_ms" in rows[0]
        meta = rows[2] if guest else rows[0]
        for run in rows:
            if "competitors" not in run:
                continue
            scheduling_samples(run)
            if not run.get("cold") or len(run["trials"]) < 60:
                continue
            profile = "double"
            size, reader = run["size"],run["reader"]
            if "comparison" in meta:
                profile = "devvm" if guest else "compose" if name.startswith("compose") else "demo"
                binary = source_identity(meta,profile,pins,report["sources"])
                if guest:
                    require(rows[0]["clock_samples"] >= 10 and rows[1]["cpus"] == 4 and
                            rows[1]["storage"] == "9p" and not rows[1]["swap"] and
                            rows[1]["programs"][binary["version"]] == binary["sha256"],
                            "Unexpected scheduling guest")
                require((size,reader)==(meta["size"],meta["reader"]) and
                        meta["comparison"]["projectionSha256"] == report["fixture_projections"][str(size)]
                        and run["reads"]["processes"] > 0, "Unidentified scheduling trial")
                proof = run["evidence"]
                require(proof["current"] == proof["age_ms"]["n"] > 0 and
                        proof["age_ms"]["max"] < 20000, "Missing scheduler evidence")
            key = (profile,reader,size,run["competitors"])
            require(key in expected, "Unexpected scheduling test")
            cores = tuple(sorted(run["cpus"]))
            other = key[:3]+(4-run["competitors"],)
            require(measured.get(other,cores) == cores, "Scheduling CPU sets differ")
            measured[key] = cores
    return sorted(expected - measured.keys())


def kvm_samples(rows, previous):
    """Match the original synthetic guest and keep the two storage locations separate."""
    profile, *samples = rows
    require(all(profile.get(key) == value for key,value in previous.items()) and not profile["swap"]
            and len(set(profile["host_cpus"])) == 4, "Diskless guest differs from the prior test")
    require(len(samples)==4 and {(r["size"],r["storage"]) for r in samples} ==
            {(n,fs) for n in (500,5000) for fs in ("9p","ram")}, "Missing KVM control")
    for run in samples:
        scheduling_samples(run)
        require(run["competitors"] == profile["host_workers"] and run["reader"] == "session"
                and len(run["trials"]) >= 60 and run["cold"], "Incomplete KVM comparison")
        delays = [r["stolen_cpu_ms"] for r in run["trials"] if r["restart"]]
        require(min(delays) >= 0, "Invalid CPU steal counter")
        verify_series(delays,run["stolen_cpu_ms"])


# An idle CPU failure must not hide a passing edit, or the reverse. Patterns
# refer to the named checks in gates.py, including sample count failures.
GATES = {
    "current_evidence": ("active idle recovery ssh interaction outages returns", "invalid_evidence"),
    "input_ready": ("active presentation", "input_armed"),
    "first_visible_echo": ("active presentation", "first_echo"),
    "warm_list": ("active presentation", "warm(?:_socket)?(?:_p95_ms|_timeouts)?$"),
    "historical": ("active", "historical"),
    "strict_restart": ("active", "restart_strict|restart(?:_checkpoint)?_timeouts"),
    "cold": ("active", "cold"),
    "corrupt": ("active", "corrupt"),
    "local_edit_movement_marks": ("active interaction presentation",
                                  "edit|longest_edit|move|mark|continuous_echo|cold_typing|gap"),
    "search_and_detail": ("active interaction", "preview|first_detail|filter|rows"),
    "live_samples": ("active interaction", "sample|all_live|missed_active_samples"),
    "single_change": ("active", "single"),
    "batch_change": ("active", "burst"),
    "lost_notice": ("recovery", "missed_single"),
    "reattach": ("interaction recovery", "socket|warm|restart|reconnect|stalled_catchup"),
    "long_returns": ("returns", "90_|600_|parked"),
    "stale_badge": ("outages", "premature_stale|latest_stale_badge"),
    "source_restored": ("outages", "strict_recovery|recovery_cells"),
    "no_lost_input_or_paint": ("active interaction presentation recovery ssh",
                                "missed_inputs|timeouts|dropped_frames|skipped_prefixes|missed_active_samples"),
    "opening": ("presentation ssh", "early_handoffs|warm_animation|slowest_opening|opening_ms"),
    "ssh_echo": ("ssh", "remote_echo"),
    "ssh_traffic": ("ssh", "idle_bytes|idle_s|active_bytes|opening_bytes"),
    "idle_redraw_and_freshness": ("idle", "client_.*_(idle_bytes|samples_not_current)"),
    "client_idle_cpu": ("idle", "client_.*cpu_percent|seconds"),
    "service_idle_cpu": ("idle", "service_cpu_percent|seconds"),
    "short_idle_probe": ("active", ".*_short_idle_percent"),
    "private_memory": ("idle active", ".*_private_KiB"),
    "idle_growth": ("idle", ".*_growth_KiB|seconds"),
}


def measured_gates(report):
    """Keep every qualifying miss, including aborted paths that later ran to completion."""
    for name,entry in report["runs"].items():
        if entry["stage"] not in ("qualification","earlier","repeat"):
            continue
        for check in entry["checks"]:
            for miss in check["misses"]:
                require(any(category(check) in kinds.split() and re.match(pattern,miss["metric"])
                            for kinds,pattern in GATES.values()),
                        f"{name} has an unreported failure in {miss['metric']}")
    modes = dict(active=["suite"], idle=["suite"], recovery=["suite","recovery"],
                 ssh=["clients"], presentation=["clients"], interaction=["clients"],
                 returns=["returns","continuity"], outages=["outages","continuity"])
    rows = []
    for gate, (kinds, pattern) in GATES.items():
        selected = kinds.split()
        missing = {key for key in required() if any(key[-1] in modes[kind] for kind in selected)}
        profiles = sorted({key[:3] for key in missing})
        failed_profiles = set()
        runs, failures, earlier = [], [], []
        for name, entry in report["runs"].items():
            if entry["stage"] not in ("qualification", "earlier", "repeat"):
                continue
            checks = [c for c in entry["checks"] if category(c) in selected]
            if not checks:
                continue
            failed = any(re.match(pattern,m["metric"]) for c in checks for m in c["misses"])
            if entry["stage"] == "earlier":
                if failed:
                    earlier.append(name)
                continue
            key = entry["profile"], checks[0]["reader"], checks[0]["size"], entry["mode"]
            runs.append(name)
            if entry["stage"] != "repeat" and not any(c.get("untested") for c in checks):
                missing.discard(key)
            if failed:
                failures.append(name)
                failed_profiles.add(key[:3])
        for attempt in report["attempts"]:
            if gate in attempt.get("failed_gates",[]):
                failures.append(attempt["id"])
                if "qualification" in attempt:
                    failed_profiles.add(tuple(attempt["qualification"][:3]))
        untested = {key[:3] for key in missing}
        cells = [dict(profile=p[0],reader=p[1],size=p[2],
                      status="FAIL" if p in failed_profiles else "UNTESTED" if p in untested else "PASS")
                 for p in profiles]
        rows.append(dict(gate=gate,status="FAIL" if failures else "UNTESTED" if missing else "PASS",
                         evidence=runs,failures=failures,earlier_failures=earlier,
                         missing=sorted(map(list,missing)),by_profile=cells))
    return rows


def previous_results(report):
    """Keep the earlier trials verifiable and separate from the current runtime."""
    raw = measurement_bytes(HISTORICAL)
    expected = report["previous"]
    require(hashlib.sha256(raw).hexdigest() == expected["sha256"], "Changed reader baseline")
    baseline = json.loads(raw)
    require(baseline["format"] == 1 and baseline["sources"] != report["sources"],
            "Expected the earlier reader revision")
    before = baseline["sources"] | baseline["files"]
    after = report["sources"] | report["files"]
    differences = sorted(name for name in before if before[name] != after.get(name))
    require(differences == expected["changed_files"], "Unreported changes since the reader baseline")
    # Verify all recorded check results, including partial runs and failures,
    # against the digests at the time of the earlier sealed image.
    original = list(verify(baseline, archived=True))
    require(dict(collections.Counter(item["status"] for item in original)) == expected["coverage"]
            and len(baseline["attempts"]) == expected["attempts"], "Reader baseline coverage differs")
    require(baseline["baseline"] == report["baseline"], "Original qualification differs")


def proof_identity(rows, reader=None):
    """A late page cannot borrow a timestamp from a different inventory."""
    proofs = 0
    for row in rows:
        reader = reader or row.get("reader")
        for field in ("evidence","cumulative_evidence"):
            if field not in row:
                continue
            proof = row[field]
            require(proof.get("matched") == ["observed","generation","rows"] and
                    proof.get("inventories_per_read") == (2 if reader=="paged" else 1) and
                    proof["confirmed"] > 0 and proof["current"] == proof["age_ms"]["n"] > 0 and
                    0 <= proof["age_ms"]["max"] < 20000, "Incomplete inventory evidence audit")
            proofs += 1
        if "stale_after_expiry_ms" in row:
            require("deadline_lags_ms" in row, "Missing monotonic expiry check")
    require(proofs, "No current reply evidence")


def delta_trial(rows):
    """Verify the fan-out changes against the independent full catalog rebuild."""
    meta, *samples = rows
    initial = meta["comparison"]["resources"]
    require([r["kind"] for r in samples] == [
        "rebuild","unchanged","writer","one","unchanged","writer","batch","unchanged","agreement"
    ] and all(0 <= r["ms"] < math.inf for r in samples), "Missing delta trial")
    count = initial
    for sample, bodies in zip(samples, (initial,0,None,1,0,None,250,0,None), strict=True):
        if bodies is not None:
            require(sample["rows"] == count and sample["bodies"] == bodies and
                    sample["inventories"] >= 1 and sample["hints"] >= 2, "Wrong targeted reads")
        elif sample["kind"] == "writer":
            require(sample["rows"] == (1 if count == initial else 250), "Wrong fan-out count")
            count += sample["rows"]
        else:
            require(sample["ok"] is True and sample["rows"] == meta["size"],
                    "Delta differs from a full rebuild")


def service_profile(meta, summary):
    """Check the profiling experiment separately from the latency gates."""
    cycles = summary["cycles"]
    require(cycles >= 100 and summary["reads"]["notice"] == 2*cycles and
            summary["service_gc_pauses_ms"]["n"] > 0, "Missing service measurements")
    for stage in ("launch","page","decode","inventory","target","validate","index",
                  "reconcile","publish","serialize","socket"):
        require(summary["span_ms"][stage]["n"] > 0, "Missing profile stage "+stage)
    for name in ("single","burst","single_ack_after_write","burst_ack_after_write"):
        values = summary["times_ms"][name]
        require(len(values)==cycles, "Incomplete update profile")
        verify_series(values,summary["durations_ms"][name])
    samples = summary["memory"]
    require([row["pairs"] for row in samples] == [*range(0,cycles,5),cycles],
            "Missing private memory sample")
    for row in samples:
        total = sum(part["Private_Clean"]+part["Private_Dirty"] for part in row["parts_KiB"])
        require(total == row["private_KiB"] > 0, "Wrong private memory total")
    proof_identity([summary],meta["reader"])


def paged_refresh_costs(runs):
    """At the observed cost per publication, what interval would meet the idle CPU target?

    This is a capacity estimate, not a new polling policy or a change to the 20-second lease.
    The cgroup includes the service's other idle work, so keep the populations separate.
    """
    cases = []
    for name, run in sorted(runs.items()):
        if run["stage"] != "qualification" or run["mode"] != "suite":
            continue
        meta = run["rows"][0]
        if meta.get("reader") != "paged":
            continue
        budget = 5 if meta["size"] == 500 else 10
        for sample in run["rows"][1:4]:
            reads = sample["reads"]
            count = reads["publish"]
            require(count > 0 and reads["inventory"] >= count * 2,
                    "Paged refresh requires two inventories per publication")
            cost = sample["scopes"][0]["cpu_percent"] * sample["seconds"] / (100 * count)
            cases.append(dict(evidence=name, size=meta["size"], viewers=sample["viewers"],
                              publications=count, cpu_s_per_publication=round(cost, 5),
                              target_cpu_percent=budget, lease_s=20,
                              estimated_interval_s=round(cost * 100 / budget, 4)))
    return cases


def paged_memory_coverage(report, pins):
    """Check the entire active trial for each policy, including the unmodified controls."""
    data = report["diagnostics"].get("paged_memory", {})
    missing = {("heap_" + policy, "demo", "paged", n)
               for policy in ("default", "growth", "compact") for n in (500,5000)}
    names = set()
    machine = None
    for policy in ("default", "growth", "compact"):
        for name in data.get(policy, []):
            require(name not in names, "Repeated heap trial")
            names.add(name)
            if policy == "default":
                if name not in report["runs"]:
                    continue
                run = report["runs"][name]
                require(run["stage"] == "repeat" and run["mode"] == "active" and
                        run["profile"] == "demo", "Missing ordinary active control")
            else:
                require(name not in report["runs"], "Diagnostic trial also used to qualify")
                run = data[policy][name]
            rows = run["rows"]
            key, checks = qualify(rows,"demo","active",pins,report["sources"],
                                  heap=None if policy=="default" else policy)
            proof_identity(rows)
            meta = rows[0]
            require(key[1] == "paged" and meta["comparison"]["projectionSha256"] ==
                    report["fixture_projections"][str(key[2])], "Wrong heap comparison seed")
            identity = meta["kernel"], meta["driver_cpus"], meta["binaries"]
            if machine is None:
                machine = identity
            require(machine == identity and len(meta["driver_cpus"]) == 4,
                    "Heap controls use different environments")
            require(run["checks"] == checks and run["status"] == result(checks),
                    "Heap trial gates differ")
            missing.discard(("heap_" + policy, *key[:3]))
    require(sorted(names) == sorted(data.get("trials", [])), "Missing heap trial")
    return missing


def diagnostic_coverage(report, pins):
    """An incomplete or substituted experiment cannot silently disappear from the decision."""
    diag = report["diagnostics"]
    missing = paged_memory_coverage(report, pins)
    for profile,readers in PROFILES.items():
        for reader in readers:
            kinds = []
            if profile == "demo":
                kinds.extend(("components","service"))
                if reader == "session":
                    kinds.append("latest")
                elif reader == "companion":
                    kinds.append("sourceDelta")
            if profile != "compose":
                kinds.append("cpu_control")
            if reader == "companion":
                kinds.append("hint_loss")
            missing.update((k,profile,reader,n) for k in kinds for n in (500,5000))
    for group in ("components","service","cpu_control","latest","sourceDelta","hint_loss"):
        if group == "components":
            experiments = {k:v for k,v in diag.items() if isinstance(v,list) and v and
                           isinstance(v[-1],dict) and "components" in v[-1]}
        else:
            experiments = diag.get(group,{})
        for name, rows in experiments.items():
            if group == "service":
                meta, profile = rows["profile"], "demo"
                service_profile(meta,rows["summary"])
            else:
                guest = "guest_offset_ms" in rows[0]
                meta = rows[2] if guest else rows[0]
                profile = "devvm" if guest else "compose" if name.startswith("compose") else "demo"
                if guest:
                    calibration(*rows[:2])
                if group == "sourceDelta":
                    delta_trial(rows)
                elif group == "components":
                    component_samples(meta,rows[-1])
                elif group in ("cpu_control","hint_loss"):
                    proof_identity(rows,meta["reader"])
            source_identity(meta,profile,pins,report["sources"])
            require(meta["comparison"]["projectionSha256"] ==
                    report["fixture_projections"][str(meta["size"])], "Wrong profiling fixture")
            missing.discard((group,profile,meta["reader"],meta["size"]))
    for rows in diag["scheduling"].values():
        if any("comparison" in row for row in rows):
            if "guest_offset_ms" in rows[0]:
                calibration(*rows[:2])
            proof_identity(rows)
    return sorted(missing)


def recording_witness(writer):
    stages = writer["witness"]
    paused, resumed, repair = (collections.Counter(stages[k]) for k in
                               ("stalled", "resumed", "repair"))
    require(paused["overflow"] == 1 and paused["transfer"] >= 65 and
            not paused["subscribe"] and resumed["subscribe"] == 1 and
            writer["reads"]["overflow"] == 1, "Missing subscriber overflow or reattachment")
    require(repair["inventory"] and repair["target"] == 1 and repair["publish"]
            and not repair["notice"], "Missing silent repair")


def launcher_trials(rows):
    """These standalone probes never count as an application or Swamp startup."""
    from launch_cost import VARIANTS

    require([r["competitors"] for r in rows] == [0,4] and rows[0]["cpus"]==rows[1]["cpus"]
            and len(set(rows[0]["cpus"]))==4, "Incomplete launch comparison")
    for run in rows:
        require(set(run["measurements"]) == set(run["trials"]) == set(VARIANTS),
                "Missing launcher variant")
        for arm, samples in run["trials"].items():
            require(len(samples) == len(rows[0]["trials"]["stock"]) >= 60 and
                    all(s["private_KiB"]>0 and 0 < s["armed"] <= s["echo"] for s in samples),
                    "Invalid launcher sample")
            for k in ("armed", "echo", "private_KiB", "run_ms", "runnable_wait_ms",
                      "physical_read_bytes", "minor_faults", "major_faults"):
                verify_series([s[k] for s in samples], run["measurements"][arm][k])


def encrypted_controls(report, pins):
    """Preserve the distinction between instrumented peer trials and ordinary SSH clients."""
    from ssh_pressure import validate

    for name, rows in report["diagnostics"].get("ssh_contention",{}).items():
        meta, *samples, final = rows
        require(name.startswith("compose") and meta["size"] == 5000 and meta["reader"] == "companion",
                "Wrong SSH contention profile")
        source_identity(meta,"compose",pins,report["sources"])
        require(meta["comparison"]["projectionSha256"] == report["fixture_projections"]["5000"],
                "Invalid initial SSH control projection")
        same_resources(final,meta["starting_resources"])
        proof_identity([final],"companion")
        require(len(samples)==8 and len({tuple(row["cpus"]) for row in samples})==1 and
                [(row["competitors"],row["rtt_ms"],row["mode"]) for row in samples] ==
                [(jobs,rtt,mode) for jobs in (0,4) for rtt in (80,160) for mode in ("direct","tmux")],
                "Missing or mixed controlled SSH links")
        for row in samples:
            proof_identity([row],"companion")
            validate(row)
            sent = row["sent_us"]
            verify_series([(b-a)/1000 for a,b in zip(sent,sent[1:])], row["send_interval_ms"])


def verify_exceptions(report):
    """An owner decision records the accepted observations. It never changes the technical gates."""
    approval = report["acceptance"]
    require(report["format"] == 2 and report["milestone"] == 2 and
            approval["milestone_3_authorized"] is False and approval["original_criteria"] == "FAIL"
            and approval["default_reader"] == "companion",
            "Unexpected acceptance scope")
    groups = approval["exceptions"]
    require(set(groups) == {"first_visible_key","ssh_frames","paged_reader"} and all(groups.values()),
            "Missing acceptance exception")
    seen = set()
    for group, cases in groups.items():
        for name, observations in cases.items():
            run = report["runs"][name]
            require(name not in seen and run["stage"] in ("qualification","repeat") and
                    run["status"] == "FAIL" and observations and
                    observations == [item for check in run["checks"] for item in check["misses"]],
                    "The accepted observations changed")
            seen.add(name)
            for check in run["checks"]:
                for m in check["misses"]:
                    if group == "first_visible_key":
                        allowed = (run["profile"] == "devvm" and check["size"] == 500 and
                                   m["metric"].startswith("first_echo_") and
                                   m["observed"] in (50.331, 50.566, 51.652, 53.997))
                    elif group == "ssh_frames":
                        allowed = (run["profile"] == "compose" and check["size"] == 5000 and
                                   check.get("mode") == "direct" and check.get("rtt") == 80 and
                                   ((m["metric"] == "dropped_frames" and m["observed"] == 15) or
                                    (check["reader"] == "paged" and m["metric"] == "missed_inputs"
                                     and m["observed"] == 1)))
                    else:
                        allowed = check["reader"] == "paged" and m["metric"] in {
                            "single_p95_ms", "burst_p95_ms", "service_short_idle_percent",
                            "service_cpu_percent", "service_private_KiB", "missed_single_p95_ms",
                            "strict_recovery_p95_ms", "recovery_cells_p95_ms", "restart_strict_p95_ms",
                            "reconnect_p95_ms"}
                    require(allowed, "An unrelated failure cannot use this exception")
    return sorted(name for name, run in report["runs"].items() if run["status"]=="FAIL" and
                  run["stage"] in ("qualification","repeat") and name not in seen)


def scheduling_summary(report):
    """Show the separate pressure trials without applying the qualification exceptions."""
    summary = {}
    for jobs, label in ((0, "baseline"), (4, "four_workers")):
        samples = [s for s in report["scheduling_results"] if s["competitors"] == jobs]
        interrupted = [s["evidence"] for s in samples if s.get("incomplete")]
        summary[label] = dict(passed=sum(s["status"] == "PASS" for s in samples),
                              failed=sum(s["status"] == "FAIL" for s in samples),
                              interrupted=sorted(interrupted))
    return summary


def verify(report, *, archived=False):
    require(report["format"] in (1,2), "Unsupported archive format")
    if report["format"] == 2:
        require(not archived and "scheduling_results" in report, "Incomplete or nested archive")
        previous_results(report)
        from storage import runtime_sources
        require(report["sources"] == runtime_sources(), "Incomplete runtime identity")
        proof_identity([report["recording"]["writer"]])
        recording_witness(report["recording"]["writer"])
    pins = json.loads((ROOT/"deploy/devvm/pins.json").read_text())["swamp"]
    diagnostics = []
    if report["format"] == 2:
        require(report["diagnostics"].get("paged_refresh") == paged_refresh_costs(report["runs"]),
                "Idle CPU comparison differs from measurements")
        if "launcher_trials" in report["diagnostics"]:
            launcher_trials(report["diagnostics"]["launcher_trials"])
        encrypted_controls(report, pins)
        diagnostics = diagnostic_coverage(report,pins)
        require(report["diagnostics_missing"] == list(map(list,diagnostics)), "Diagnostic coverage differs")
    for name, rows in report["diagnostics"].items():
        if report["format"] == 1 and name.startswith(("parts-", "sessions19-")):
            meta, run = rows
            source_identity(meta, "demo", pins, report["sources"])
            component_samples(meta,run)
    for meta,run in report["diagnostics"].get("latest",{}).values():
        source_identity(meta, "demo", pins, report["sources"])
        latest_samples(meta,run)
    for name,rows in report["diagnostics"].get("hint_loss",{}).items():
        guest = "guest_offset_ms" in rows[0]
        meta,run = rows[2:] if guest else rows
        profile = "devvm" if guest else "compose" if name.startswith("compose") else "demo"
        binary = source_identity(meta,profile,pins,report["sources"])
        if guest:
            require(rows[0]["clock_samples"] >= 10 and rows[1]["storage"]=="9p" and
                    rows[1]["cpus"]==4 and not rows[1]["swap"] and
                    rows[1]["programs"][binary["version"]]==binary["sha256"],
                    "Wrong guest for hint loss")
        loss_samples(meta,run)
    controls = scheduling_coverage(report,pins)
    if "scheduling_missing" in report:
        require(report["scheduling_missing"]==list(map(list,controls)), "Scheduling coverage differs")
    if "kvm_scheduling" in report["diagnostics"]:
        previous = json.loads((HERE/"acceptance.json").read_text())["benchmarks"]["repeat-session"]["profile"]
        for rows in report["diagnostics"]["kvm_scheduling"].values():
            kvm_samples(rows,previous)
    if "scheduling_results" in report:
        require(scheduling_results(report) == report["scheduling_results"], "Scheduling results differ")
    for meta,run in report["diagnostics"].get("memory", {}).values():
        source_identity(meta, "demo", pins, report["sources"])
        memory_samples(meta, run)
    for rows in report["diagnostics"].get("cpu_control", {}).values():
        guest = "guest_offset_ms" in rows[0]
        if guest:
            require(len(rows)==4 and rows[0]["clock_samples"] >= 10 and rows[1]["cpus"] == 4
                    and rows[1]["storage"] == "9p" and not rows[1]["swap"]
                    and 3500*1024 < rows[1]["memory_KiB"] <= 4096*1024,
                    "Missing 9p CPU control environment")
        meta,run = rows[2:] if guest else rows
        source_identity(meta, "devvm" if guest else "demo", pins, report["sources"])
        cpu_samples(meta, run)
    if not archived:
        for group in ("files", "sources"):
            for name,sha in report[group].items():
                path = (ROOT/name).resolve(strict=True)
                require(path.is_relative_to(ROOT) and digest(path)==sha, "Changed file "+name)
    cast = HERE/("reader-baseline.cast" if archived else "milestone2.cast")
    require(digest(cast) == report["files"]["tests/terminal/milestone2.cast"],
            "Recording digest differs from archive")
    recording = json.loads(subprocess.check_output(
        [sys.executable,HERE/"check_shared.py",cast,"--durable"]+
        (["--panes"] if report["format"] == 2 else [])))
    if report["format"] == 2:
        require(report["recording"]["panes"]==recording.pop("panes") and
                report["recording"]["panes_realtime_s"] >= recording["seconds"],
                "Missing or different independent pane observations")
    require(report["recording"]["check"] == recording, "Replayed cells differ from archive")
    recorded = report["recording"]["profile"]
    source_identity(recorded,"demo",pins,report["sources"])
    evidence = report["recording"]["writer"]
    census(evidence["comparison_after"],5000)
    require(evidence["sha256"] == recording["sha256"] and evidence["writes"] == [250,1,1]
            and evidence["reads"]["notice"] == 2 and recorded["size"] == evidence["size"] == 5000
            and recorded["reader"] == evidence["reader"] == "companion"
            and evidence["comparison_after"]["projectionSha256"] != recorded["comparison"]["projectionSha256"]
            and evidence["evidence"]["current"] == evidence["evidence"]["age_ms"]["n"] > 0
            and evidence["evidence"]["age_ms"]["max"] < 20000,
            "Recording and writer evidence disagree")
    coverage = collections.defaultdict(list)
    missing = read_only_coverage(report, pins)
    if "read_only_missing" in report:
        require([list(pair) for pair in missing] == report["read_only_missing"],
                "Read-only coverage differs")
    for label,entry in report["runs"].items():
        try:
            if entry["stage"] in ("qualification","earlier","repeat"):
                if report["format"] == 2:
                    proof_identity(entry["rows"])
                    if entry["profile"] == "devvm":
                        calibration(*entry["rows"][:2])
                previous = entry["stage"] == "earlier"
                repeat = entry["stage"] == "repeat"
                require(repeat == (entry["mode"] in ("active","active_recovery")), "Misclassified repeat")
                versions = pins
                if previous:
                    prior = report["builds"]["earlier_reader"]
                    require(prior["sha256"] != pins["reader"]["sha256"] and
                            all(report["builds"]["companion"][k]["sha256"] == prior["sha256"]
                                for k in ("qualified","repeated")), "Missing earlier build digests")
                    versions = dict(pins, reader=prior)
                key, checks = qualify(entry["rows"],entry["profile"],entry["mode"],versions,report["sources"])
                require(not previous or key[1]=="companion","Unexpected earlier reader")
                meta = entry["rows"][2 if entry["profile"]=="devvm" else 0]
                require(meta["binaries"] == recorded["binaries"],"Deno or Node differs from the recording")
                require(meta["comparison"]["projectionSha256"] ==
                        report["fixture_projections"][str(key[2])],"Wrong initial catalog")
                if repeat:
                    # An extra active trial can fail a gate, but cannot replace
                    # a suite with 30-minute idles and real reconnections.
                    if result(checks) != "PASS":
                        coverage[key[:3]+("suite",)].append(result(checks))
                elif not previous:
                    coverage[key].append(result(checks))
            else:
                require(entry["stage"] == "pilot", "Unknown trial category")
                checks = check_rows(entry["rows"])
            require(entry["checks"]==checks and entry["status"]==result(checks),
                    "Gates differ from saved results")
        except (IndexError,KeyError,ValueError,TypeError) as error:
            raise ValueError(f"{label} — {error}") from error
    for failure in report["attempts"]:
        require(failure["reason"] and failure["elapsed"] in (None,"Infinity"), "A failed trial needs a reason")
        if "qualification" in failure:
            key = tuple(failure["qualification"])
            require(key in set(required()) and failure["elapsed"] == "Infinity"
                    and failure["failed_gates"] and set(failure["failed_gates"]) <= GATES.keys(),
                    "Incomplete failed qualification")
            coverage[key].append("FAIL")
    if "measured_gates" in report:
        computed = measured_gates(report)
        require(report["measured_gates"] == computed, "Measured gate matrix differs")
        named = {name for gate in computed for name in gate["failures"]+gate["earlier_failures"]}
        require(all(r["stage"] == "pilot" or r["status"]!="FAIL" or name in named
                    for name,r in report["runs"].items()),"Missing failed qualification in matrix")
    for requirement in report["matrix"]:
        require(requirement["status"] in ("PASS","FAIL","UNTESTED") and requirement["evidence"],
                "Incomplete acceptance matrix")
    if report["format"] == 2 and report["matrix"]:
        from acceptance_matrix import functional_matrix
        current_pins = json.loads((ROOT/"deploy/devvm/pins.json").read_text())
        require(functional_matrix(report, current_pins) == report["matrix"],
                "Functional matrix differs from recorded evidence")
    summary = summarize(coverage)
    if "coverage" in report:
        require(summary == report["coverage"], "Stored coverage differs from verified trials")
    if "reader_policy" in report:
        from acceptance_matrix import reader_results
        require(report["format"] == 2 and report["matrix"] and
                report["reader_policy"] == reader_results(report, summary, current_pins),
                "Reader selection or qualification by reader differs")
    if "sensitivity" in report:
        require(report["sensitivity"] == echo_comparison(report, summary),
                "First echo comparison differs from the original observations")
    if report["decision"] == "ACCEPTED_WITH_EXCEPTIONS":
        require(report["acceptance"]["additional_failures"] == verify_exceptions(report) == []
                and report["scheduling_summary"] == scheduling_summary(report)
                and not any(r["status"]=="UNTESTED" for r in summary) and
                any(r["status"]=="FAIL" for r in summary),
                "An exception cannot cover another failure or replace qualification")
    elif report["decision"] != "HOLD":
        require(report["decision"] == "PASS" and not missing and not controls and not diagnostics and report.get("matrix")
                and report.get("measured_gates") and all(r["status"]=="PASS"
                    for r in summary + report["matrix"] + report["measured_gates"]),
                "Approval with incomplete or failing checks")
    yield from summary


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive",type=Path,nargs="?",default=APPROVED)
    parser.add_argument("--require-pass",action="store_true",
                        help="Also fail if any measurement is missing or misses its target")
    args=parser.parse_args()
    report=json.loads(measurement_bytes(args.archive))
    require(report.get("matrix") and report.get("measured_gates") and "read_only_missing" in report
            and "scheduling_missing" in report,
            "Missing acceptance matrix")
    if report["format"] == 2:
        require(report.get("coverage") and report.get("sensitivity") and report.get("reader_policy"),
                "Incomplete decision comparison")
    counts=collections.Counter()
    for outcome in verify(report,archived=args.archive.resolve() == HISTORICAL):
        counts[outcome["status"]]+=1
        print(json.dumps(outcome))
    print(json.dumps(dict(coverage=counts,attempts=len(report["attempts"]),
                          decision=report["decision"],original_criteria=report.get("acceptance",{}).get("original_criteria"),
                          scheduling_summary=report.get("scheduling_summary"),
                          read_only_missing=report["read_only_missing"],
                          diagnostics_missing=report.get("diagnostics_missing"),
                          scheduling_missing=report["scheduling_missing"],verified=True)))
    if args.require_pass:
        sys.exit(int(bool(counts["FAIL"] or counts["UNTESTED"] or report["read_only_missing"]
                          or report["scheduling_missing"] or report["decision"] != "PASS") or
                     any(r["status"]!="PASS" for r in report["matrix"] + report["measured_gates"])))
