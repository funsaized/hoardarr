"""Recheck unedited release logs, with one row per attempt, including failed trials."""
import argparse
import collections
import datetime as dt
import json
import math
import re
import uuid
from pathlib import Path

from gates import idle_misses, misses, transport_misses
from score_profiles import fixture_projections
from storage import runtime_sources
from verify_results import (APPROVED, measurement_bytes, GATES, HERE, ROOT, calibration, category, digest, loss_samples, measured_gates,
                            proof_identity, qualify, require, required, result, source_identity,
                            summarize, unchanged_inventory)


class InterruptedTrial(ValueError):
    def __init__(self, record):
        self.phase = record["failed"]
        super().__init__(f"Failed trial {self.phase}, elapsed Infinity")


def records(path):
    """Leave stderr in the original artifact. Never skip an invalid JSON record."""
    for line in path.read_text().splitlines():
        if line.lstrip().startswith("{"):
            record = json.loads(line)
            if "failed" in record:
                raise InterruptedTrial(record)
            yield record


def interrupted(attempt, path, key, error):
    """An incomplete process can supply evidence of a miss, never of a pass."""
    attempt.update(id=attempt["file"], qualification=list(key))
    if key not in set(required()):
        return
    phase = error.phase if isinstance(error, InterruptedTrial) else None
    gate = {
        "cold": "cold", "corrupt": "corrupt", "restart": "strict_restart",
        "warm": "reattach" if key[-1]=="recovery" else "warm_list",
        "edit": "local_edit_movement_marks", "preview": "search_and_detail",
        "sample": "live_samples", "single": "single_change", "burst": "batch_change",
        "short idle": "short_idle_probe", "process accounting": "private_memory",
        "ssh": "ssh_echo", "missed_single": "lost_notice", "reconnect": "reattach",
        "restored": "source_restored", "offline": "stale_badge",
    }.get(phase,"current_evidence")
    failed = {gate}
    checks = []
    try:
        for row in records(path):
            if "viewers" in row:
                checks.append(idle_misses(row))
            elif "rtt_ms" in row:
                checks.append(transport_misses(row))
            elif "launch_ms" in row and "writes_ms" in row:
                checks.append(misses(row))
    except InterruptedTrial:
        pass
    except (ValueError, TypeError, KeyError, AssertionError, AttributeError, IndexError):
        failed.add("current_evidence")
    for check in checks:
        for name, (kinds, pattern) in GATES.items():
            if category(check) in kinds.split() and any(
                    re.match(pattern, miss["metric"]) for miss in check["misses"]):
                failed.add(name)
    attempt.update(interrupted_trial=phase, partial_checks=checks, failed_gates=sorted(failed))


def joined(it, meta):
    """Check the actual post-write census at each phase boundary on a shared 9p seed."""
    def block(name, count, mutations):
        start = next(it, {})
        require(start.get("phase") == name and start["size"] == meta["size"],
                "Missing start of "+name)
        rows = [next(it, {}) for _ in range(count)]
        stop = next(it, {})
        require(stop.get("phase") == name and stop["end"] > start["start"]
                and stop["writer_commands"] == mutations, "Incomplete "+name)
        return rows

    def finish(rows, oracle):
        end = next(it, {})
        require(end.get("oracle") == oracle and "comparison_after" in end
                and "comparison_after" not in rows[-1], "Missing oracle for "+str(oracle))
        rows[-1] = dict(rows[-1], comparison_after=end["comparison_after"])
        return rows

    yield "read-only", block("read-only", 1, 0)
    yield "clients", finish(block("clients", 7, 1), "clients")
    rows = block("expiry", 1, 0) + block("returns", 1, 2)
    if meta["reader"] == "companion":
        yield "continuity", finish(rows, "continuity")
        yield "hint-loss", finish(block("hint-loss", 1, 100), None)
        yield "intake", block("intake", 2, 0)
    else:
        yield "continuity", finish(rows, None)
    require(next(it, None) is None, "Unexpected extra phase")


def ranks(values):
    ordered = sorted(float(v) for v in values)
    require(ordered and all(0 < v <= math.inf for v in ordered), "Invalid duration")
    def rank(percent):
        v = ordered[(len(ordered)*percent+99)//100-1]
        return v if math.isfinite(v) else "Infinity"
    return {str(p):rank(p) for p in (50,95,99,100)}


def pressure(meta, data, pins):
    """Keep the two loads and the two binaries separate, even when every trial times out."""
    size = meta["size"]
    expected = [(load,n,r) for load in (0,4) for n in range(30)
                for r in (("session","companion") if n%2 == 0 else ("companion","session"))]
    *trials, summary = data
    rows = [r["pressure_trial"] for r in trials]
    require([(r["competitors"],r["trial"],r["reader"]) for r in rows] == expected
            and len(rows) == summary["total"]
            and sum(r["timeout"] for r in rows) == summary["timeouts"]
            and summary["comparison_after"] is None, "Unpaired trials or unexpected writes")
    for row in rows:
        require(row["size"] == size and row["pressure"] and row["armed_ms"] > 0
                and row["echo_ms"] > 0 and type(row["timeout"]) == bool
                and ((row["current_ms"] == "Infinity" and "recovery_ms" in row) if row["timeout"]
                     else 0 < row["current_ms"] <= 60000), "Unaccounted cold start")
    groups = []
    for load in (0,4):
        for reader in ("session","companion"):
            runs = [r for r in rows if r["competitors"] == load and r["reader"] == reader]
            times = ranks([r["current_ms"] for r in runs])
            timed = [r for r in runs if r["timeout"]]
            limit = 4000 if size == 500 else 13000
            groups.append(dict(reader=reader, size=size, competitors=load, trials=len(runs),
                program=pins["reader" if reader=="companion" else "derivative"]["sha256"],
                timeouts=len(timed), cold_ms=times, limit=limit,
                after_pressure_ms=ranks([r["recovery_ms"] for r in timed]) if timed else None,
                status="FAIL" if timed or float(times["95"]) > limit else "PASS"))
    return groups


def auxiliary(name, profile, meta, data, pins):
    size, reader = meta["size"], meta["reader"]
    if name in ("installed-v2", "daemon-paint"):
        overlay, *observations, summary, oracle, cast = data
        require(profile == "devvm" and reader == "companion" and meta["checkout"] == "new demo with data on 9p"
                and re.fullmatch("[a-f0-9]{64}",meta["binding"])
                and overlay["overlay"] == name and overlay["program"] == digest(ROOT/"bin/hoardarr-terminal")
                and re.fullmatch("[a-f0-9]{64}",overlay["manifest"])
                and re.fullmatch(f"owner-{size}-[a-f0-9]{{32}}",overlay["path"])
                and overlay["size"] == size and overlay["reader"] == "companion"
                and overlay["sha256"] == pins["reader"]["sha256"]
                and overlay["writer_sha256"] == pins["derivative"]["sha256"]
                and overlay["requested"] == 100 and cast["bytes"]>0
                and re.fullmatch("[a-f0-9]{64}",cast["recording"]), "Unidentified installed test")
        if name=="daemon-paint":
            binary,*samples=observations
            require(binary["daemon"]=="Torlink" and binary["overlay"]=="paused sessions"
                    and binary["requested"]==100 and binary["lead"]=="1"*40
                    and re.fullmatch("[a-f0-9]{64}",binary["sha256"]), "Unknown telemetry source")
            for field in ("resources","descriptorsSha256","projectionSha256","entriesSha256"):
                require(meta["comparison"][field]==oracle["comparison_after"][field],
                        "Telemetry changed the catalog")
            return daemon(samples,summary,size) | dict(overlay=overlay,cast=cast,daemon=binary)
        return installed(observations, summary, oracle, size) | dict(overlay=overlay,cast=cast)
    if name == "pressure":
        require(profile == "devvm" and reader == "companion", "Expected a paired reference VM")
        tests = pressure(meta, data, pins)
        return dict(status="FAIL" if any(t["status"]=="FAIL" for t in tests) else "PASS", groups=tests)
    if name == "intake":
        run, evidence = data
        require(run["size"] == size and run["requested"] == run["completed"] == len(run["samples"]) == 100
                and run["percentiles"] == ranks(run["samples"]), "Missing intake observations")
        proof_identity([dict(evidence=evidence)], reader)
        limit = 1500 if size == 500 else 2000
        return dict(status="PASS" if float(run["percentiles"]["95"]) <= limit else "FAIL",
                    samples=100, limit=limit, intake_ms=run["percentiles"])
    run, = data
    require(run["reader"] == reader and run["size"] == size, "Mixed reader witnesses")
    if name == "read-only":
        require(run.get("profile","demo") == profile, "Wrong read-only environment")
        unchanged_inventory(run["read_only"], meta["starting_resources"])
        proof_identity([run["read_only"]],reader)
        return dict(status="PASS", inventory=run["read_only"]["before"])
    require(name == "hint-loss", "Unknown extra test")
    loss_samples(meta, run)
    proof_identity([run],reader)
    elapsed = run["hint_loss"]["latency_ms"]
    limit = 1000 if size == 500 else 1500
    return dict(status="FAIL" if elapsed["p95"] > limit else "PASS", limit=limit, latency_ms=elapsed)


def installed(samples, summary, oracle, size):
    require(size in (500,5000) and summary["requested"] == summary["complete"] == 100
            and [r["trial"] for r in samples] == list(range(1,101))
            and all(str(uuid.UUID(r["key"]))==r["key"] for r in samples)
            and len({r["key"] for r in samples}) == 100
            and oracle == dict(writer_oracle=100,keys=100,messages=100), "Unverified effects")
    for field,key in (("confirmation","ms"),("lookup","status_ms")):
        require(summary[field] == ranks([r[key] for r in samples]), "Bad "+field+" ranks")
    limit = 1500 if size == 500 else 2000
    return dict(status="FAIL" if float(summary["confirmation"]["95"])>limit else "PASS",
                size=size, limit=limit, summary=summary, oracle=oracle)


def daemon(samples, summary, size):
    require(size in (500,5000) and summary["requested"]==summary["completed"]==len(samples)==100
            and [r["trial"] for r in samples]==list(range(1,101))
            and [r["pct"] for r in samples]==[51+i%40 for i in range(100)],
            "Missing daemon changes")
    previous=seq=0
    for row in samples:
        observed=dt.datetime.fromisoformat(row["observed"])
        require(observed.utcoffset()==dt.timedelta(0),"Expected UTC sample")
        sampled=round(observed.timestamp()*1000)*1_000_000
        end=max(row["after_ns"],row["before_ns"]+row["painted_ns"]-row["launch_ns"])
        require(row["before_ns"]-1_000_000<=sampled<=end and
                round((end-sampled)/1e6,3)==row["from_sample_ms"],"Invalid sample clock")
        require(previous<row["launch_ns"]<=row["notice_ns"]<=row["painted_ns"] and seq<row["seq"]
                and round((row["painted_ns"]-row["launch_ns"])/1e6,3)==row["from_launch_ms"],
                "Invalid daemon timeline")
        previous,seq=row["painted_ns"],row["seq"]
    limits=dict(from_launch_ms=4500 if size==500 else 5000,from_sample_ms=150 if size==500 else 250)
    for field in limits:
        require(summary[field]==ranks([r[field] for r in samples]),"Bad telemetry ranks")
    return dict(status="FAIL" if any(summary[k]["95"]>cap for k,cap in limits.items()) else "PASS",
                size=size,limits=limits,summary=summary)


def additional():
    for profile,reader,size,mode in required():
        if mode!="suite":
            continue
        yield profile,reader,size,"read-only"
        if reader=="companion":
            yield profile,reader,size,"hint-loss"
            if profile=="devvm":
                for name in ("pressure","intake","installed-v2","daemon-paint"):
                    yield profile,reader,size,name


def extra_coverage(seen):
    rows = []
    for key in additional():
        states = seen.get(key,[])
        rows.append(dict(zip(("profile","reader","size","mode"),key),
                         status="FAIL" if "FAIL" in states else "PASS" if states and
                         all(s=="PASS" for s in states) else "UNTESTED"))
    return rows


def completion(attempts):
    """A failure against a threshold still measures it. An aborted trial alone never does."""
    aborted = collections.defaultdict(list)
    complete = collections.defaultdict(list)
    for trial in attempts:
        prefix = tuple(trial["key"][:3])
        failed = trial.get("failed_phase")
        for part in trial["parts"]:
            key = (*prefix, part["name"])
            if part["name"] != failed:
                complete[key].append(trial["file"])
        if failed:
            aborted[(*prefix, failed)].append(trial["file"])
    expected = [*required(), *additional()]
    require((complete.keys() | aborted.keys()) <= set(expected), "Unknown measurement phase")
    rows = [dict(key=key, completed=complete[key], interrupted=aborted[key]) for key in expected]
    return dict(expected=len(rows), completed=sum(bool(row["completed"]) for row in rows),
                missing=[row["key"] for row in rows if not row["completed"]], paths=rows)


def resumed_idle(root, prior, entry, header, meta):
    """Pair a fresh active repeat only with its complete, independently measured idle run."""
    profile, reader, size, mode = entry["key"]
    require(profile=="devvm" and mode=="active_recovery", "Unexpected split run")
    donor = next((a for a in prior if a["file"]==entry.get("idle_from")), None)
    require(donor and donor["key"]==[profile, reader, size, "suite"]
            and donor["exit"]!=0
            and digest(root/donor["file"])==donor["sha256"], "No matching interrupted suite")
    if not donor.get("interrupted_trial"):
        # An interrupted host cannot append a failure record in the guest.
        # Keep that attempt failed. Only the three independently decoded idle
        # measurements can accompany a complete, fresh active run.
        require(donor.get("exit")==-1 and donor.get("status")=="FAIL"
                and donor.get("failed_phase")=="suite" and donor.get("elapsed")=="Infinity"
                and [r.get("viewers") for r in donor.get("partial_checks",[])]==[0,1,4]
                and donor.get("interruption"),
                "No verified interruption after the idle series")
        witness = root/"interruptions.json"
        require(witness.is_file() and not witness.is_symlink() and
                digest(witness)==donor["interruption"], "Wrong interruption inventory")
        info = json.loads(witness.read_bytes())["files"].get(donor["file"],{})
        require(info.get("sha256")==donor["sha256"] and
                info.get("bytes")==(root/donor["file"]).stat().st_size,
                "Interrupted trial differs from inventory")
    it = records(root/donor["file"])
    calibration_row, vm, original = next(it), next(it), next(it)
    calibration(calibration_row, vm)
    for key in ("cpus","storage","kernel","swap","programs"):
        require(vm[key]==header[1][key], "Wrong reference guest "+key)
    # Linux MemTotal excludes reserved pages, which can vary between boots
    # of the same 4 GiB image. Retain both KiB readings and match whole MiB.
    require(vm["memory_KiB"]//1024==header[1]["memory_KiB"]//1024
            and all(3500*1024 < r["memory_KiB"] <= 4096*1024 for r in (vm,header[1])),
            "Wrong reference guest memory")
    for key in ("binaries","kernel","official_sha256","pinned","reader","seed","sha256","size",
                "sources","starting_resources","storage","writer_sha256"):
        require(original[key]==meta[key], "Wrong split measurement "+key)
    for key in ("size","resources","projectionSha256","oracle"):
        require(original["comparison"][key]==meta["comparison"][key], "Wrong split catalog "+key)
    idle = [next(it) for _ in range(3)]
    require([r["viewers"] for r in idle]==[0,1,4] and all(r["seconds"]>=1800 for r in idle),
            "Incomplete idle prerequisite")
    return idle


def collect(root, entries, sources):
    programs = json.loads(measurement_bytes(APPROVED))["recording"]["profile"]["binaries"]
    projections = fixture_projections()
    pins = json.loads((ROOT/"deploy/devvm/pins.json").read_text())["swamp"]
    seen = collections.defaultdict(list)
    runs, extra, attempts = {}, {}, []
    for entry in entries:
        profile,reader,size,mode = entry["key"]
        expected = ["suite" if mode=="active_recovery" else mode]
        if mode=="release" and profile=="devvm":
            expected = ["read-only","clients","continuity"]
            if reader=="companion":
                expected += ["hint-loss","intake"]
        require(all((profile,reader,size,n) in set(required()) | set(additional()) for n in expected),
                "Unknown measurement")
        label = entry["file"]
        path = root/label
        require(path.resolve().is_relative_to(root.resolve()) and path.is_file()
                and entry["sha256"] == digest(path), "Artifact changed: "+label)
        require(type(entry["exit"]) == int and not any(a["file"]==label for a in attempts),
                "Missing exit status or duplicate file")
        attempt = dict(entry, status="UNTESTED", parts=[])
        attempts.append(attempt)
        try:
            it = records(path)
            header = [next(it),next(it)] if profile=="devvm" else []
            meta = next(it)
            require(meta["reader"] == reader and meta["size"] == size and meta["binaries"] == programs
                    and meta["comparison"]["projectionSha256"] == projections[str(size)],
                    "Wrong program or synthetic catalog")
            binary = source_identity(meta,profile,pins,sources)
            if "seed_import" in meta:
                from seed_import import verify_seed
                verify_seed(meta["seed_import"],meta["comparison"])
                require(profile=="devvm" and (meta["seed_import"]["method"]=="swamp-filesystem-tar-v1")
                        ==("checkout" in meta),"Wrong seed import method")
            if header:
                calibration(*header)
                vm = header[1]
                require(vm["storage"]=="9p" and vm["cpus"]==4 and not vm["swap"]
                        and 3500*1024 < vm["memory_KiB"] <= 4096*1024
                        and vm["programs"][binary["version"]]==binary["sha256"], "Wrong guest")
                for key in ("reader","derivative"):
                    require(vm["programs"][pins[key]["version"]] == pins[key]["sha256"],
                            "Missing paired program")
                require(("checkout" in meta)==(mode in ("installed-v2","daemon-paint")),"Wrong fixture configuration")
            if mode == "release":
                require(profile=="devvm", "Unrecognized combined measurement")
                parts = joined(it,meta)
            elif mode=="active_recovery":
                idle = resumed_idle(root,attempts[:-1],entry,header,meta)
                active = list(it)
                proof_identity([meta,*active],reader)
                qualify([*header,meta,*active], profile, mode, pins, sources)
                parts = [("suite",[*idle,*active])]
            else:
                parts = [(mode,list(it))]
            for name, data in parts:
                tag = label+"#"+name
                key = profile, reader, size, name
                if key in required():
                    rows = [*header, meta, *data]
                    proof_identity(rows,reader)
                    actual, checks = qualify(rows,profile,name,pins,sources)
                    require(actual==key,"Unexpected measurement")
                    state = result(checks)
                    runs[tag] = dict(profile=profile, stage="qualification", mode=name,
                                     checks=checks,status=state)
                else:
                    extra[tag] = dict(key=key,**auxiliary(name,profile,meta,data,pins))
                    state = extra[tag]["status"]
                seen[key].append(state)
                attempt["parts"].append(dict(name=name,status=state))
            require(entry["exit"] == 0, "Failed process, elapsed Infinity")
            require([p["name"] for p in attempt["parts"]]==expected,"Incomplete measurement")
            states = {p["status"] for p in attempt["parts"]}
            attempt["status"] = "FAIL" if "FAIL" in states else "PASS" if states=={"PASS"} else "UNTESTED"
        except (ValueError,IndexError,KeyError,TypeError,StopIteration,AssertionError,AttributeError) as error:
            attempt.update(status="FAIL", error=type(error).__name__+" "+str(error), elapsed="Infinity")
            # Keep completed independent phases. If a process exited badly
            # after printing all results, its last phase is still a failure.
            failed = expected[min(len(attempt["parts"]),len(expected)-1)]
            seen[(profile,reader,size,failed)].append("FAIL")
            attempt["failed_phase"] = failed
            interrupted(attempt, path, (profile,reader,size,failed), error)
            tag = label+"#"+failed
            if tag in runs:
                runs[tag].update(stage="interrupted",status="FAIL")
            if tag in extra:
                extra[tag].update(status="FAIL")
    return dict(attempts=attempts, runs=runs, additional=extra, coverage=summarize(seen),
                completion=completion(attempts),
                additional_coverage=extra_coverage(seen),
                measured_gates=measured_gates(dict(runs=runs,attempts=attempts)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest",type=Path)
    args = parser.parse_args()
    spec = json.loads(args.manifest.read_text())
    require(spec["sources"] == runtime_sources(), "Run against the corresponding release checkout")
    print(json.dumps(collect(args.manifest.parent,spec["logs"],spec["sources"]),indent=2,allow_nan=False))
