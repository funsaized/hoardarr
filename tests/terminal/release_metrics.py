"""Export measured values and explicit failures without pooling profiles or attempts."""
import argparse
from collections import defaultdict
import csv
import json
import math
import sys
from pathlib import Path

from gates import deadline_ranks, timed_returns, verify_changes
from release_profiles import collect, digest, require, runtime_sources


def stress_gaps(stress):
    """Retain every missed deadline and distinguish delayed input from delayed echo."""
    from benchmark import quantiles
    timeline = stress["edits_s_and_sample_ms"]
    require(len(timeline) == stress["keys_offered"] >= 2, "Incomplete edit trace")
    sent, painted, live = zip(*timeline, strict=True)
    for i, (start, finish, sample) in enumerate(timeline):
        require(math.isfinite(start) and math.isfinite(finish) and start <= finish and
                (not i or painted[i-1] <= start), "Invalid edit clock")
        require((sample is not None) == (i%5 in (0, 2)) and
                (sample is None or math.isfinite(sample) and sample >= 0), "Missing sample")
    intervals = [1000*(b-a) for a,b in zip(sent,sent[1:])]
    gaps = [1000*(b-a) for a,b in zip(painted,painted[1:])]
    echoes = [1000*(b-a) for a,b in zip(sent,painted)]
    for field, values in (("input_interval_ms", intervals), ("gap_ms", gaps),
                          ("echo_ms", echoes), ("sample_all_active_ms", [v for v in live if v is not None])):
        require(quantiles(values) == stress[field], "Changed stress readings for "+field)
    late = [i for i, gap in enumerate(gaps) if gap > 100]
    return dict(gaps_over_100ms=len(late),
                with_input_interval_over_100ms=sum(intervals[i] > 100 for i in late),
                with_preceding_sample_over_100ms=sum((live[i] or 0) > 100 for i in late),
                with_echo_over_100ms=sum(echoes[i+1] > 100 for i in late))


def series(value, prefix=""):
    """Yield summary series, leaving large individual trials in their original log."""
    if not isinstance(value,dict):
        return
    if {"n","p50","p95","p99","max"} <= value.keys():
        yield prefix,value
        return
    if {"50","95","99","100"} <= value.keys():
        yield prefix,dict(p50=value["50"],p95=value["95"],p99=value["99"],max=value["100"])
        return
    for k,v in value.items():
        if k not in {"sources","comparisons","comparison","comparison_after","propagation_ms",
                     "reads","evidence","cumulative_evidence","memory_breakdown_KiB"}:
            yield from series(v,prefix+"."+k if prefix else k)


def observed_changes(row):
    """Separate slow commits, notifications and paints. Never replace the deadline series."""
    verify_changes(row)
    stages = defaultdict(list)
    for kind, _, start, resource, ack, cells, *_ in row["writes_ms"]["samples"]:
        stages[kind, "start_to_commit"].append(resource-start)
        stages[kind, "commit_to_ack"].append(ack-resource)
        stages[kind, "start_to_cells"].append(cells-start)
    # Notices can be missing or arrive *after* the client paints. The stages
    # are offsets from a common boundary, not additive components of latency.
    if trace := row.get("propagation_ms"):
        for sample in trace["samples"]:
            record = dict(zip(trace["fields"], sample, strict=True))
            for key in ("notice","inventory","target","reconcile","publish","serialize",
                        "socket","pty_read","cells"):
                if record.get(key) is not None:
                    stages[record["kind"], "commit_to_"+key].append(record[key])
    for (kind, name), samples in stages.items():
        require(all(map(math.isfinite, samples)), "Invalid measured stage")
        values = sorted(round(value, 3) for value in samples)
        n = len(values)
        ordered = {"p"+str(p): values[(n*p+99)//100-1] for p in (50,95,99)}
        yield kind+"."+name+"_ms", dict(n=n, **ordered, max=values[-1])


def numbers(attempt,path,extras):
    """Read each observation once, even when a later phase never completed."""
    require(digest(path)==attempt["sha256"],"Changed measurement")
    base = [attempt["file"],attempt["status"],*attempt["key"]]
    def measurement(group,name,value,count=""):
        if isinstance(value,dict):
            return [*base,group,name,value.get("n",count),value["p50"],value["p95"],value["p99"],
                    value["max"],""]
        return [*base,group,name,"","","","","",value]
    phase=attempt["key"][-1]
    for i,line in enumerate(path.read_text().splitlines(),1):
        if not line.lstrip().startswith("{"):
            continue
        try:
            row=json.loads(line)
        except ValueError:
            require(attempt["status"]=="FAIL","Unreadable measurement")
            yield measurement(phase,"unreadable_record_at_line",i)
            break
        if "phase" in row:
            phase=row["phase"]
            continue
        if "guest_offset_ms" in row:
            for key in ("guest_offset_ms","uncertainty_ms","clock_samples"):
                yield measurement("clock",key,row[key])
            for minutes, load in zip((1, 5, 15), row.get("host_load", [])):
                yield measurement("clock",f"host_load_{minutes}m",load)
            continue
        if "failed" in row:
            yield measurement(phase,"failed."+row["failed"],"Infinity")
            phase="partial."+row["failed"]
        if "pressure_trial" in row:
            continue
        label=phase
        if "viewers" in row:
            label="idle."+str(row["viewers"])
            yield measurement(label,"elapsed_s",row["seconds"])
            if row.get("service_attribution"):
                from idle import attribution
                split = row["service_attribution"]
                require(split == attribution(split["first"],split["last"],row["seconds"],split["hz"]),
                        "CPU attribution disagrees with raw counters")
                for field in ("parent_percent","children_percent","parent_cpu_s","children_cpu_s",
                              "user_cpu_s","system_cpu_s","steal_s"):
                    yield measurement(label+".service",field,split[field])
                for kind,seconds in split["some_pressure_s"].items():
                    yield measurement(label+".system",kind+"_pressure_s",seconds)
            for field in ("processes","inventory","publish","page","hint"):
                if field in row.get("reads",{}):
                    yield measurement(label+".service","reads."+field,row["reads"][field])
            for index,scope in enumerate(row["scopes"]):
                group=label+(".client."+str(index) if index else ".service")
                yield measurement(group,"cpu_percent",scope["cpu_percent"])
                yield measurement(group,"peak_private_KiB",row["sampled_private_peak_KiB"][index])
                yield measurement(group,"growth_KiB",row["private_growth_KiB"][index])
                yield measurement(group,"memory_peak_bytes",scope["memory_peak_bytes"])
                pss=row.get("pss_peak_KiB") or [v["sampled_pss_peak_KiB"] for v in row["scopes"]]
                yield measurement(group,"peak_pss_KiB",pss[index])
                if index:
                    yield measurement(group,"idle_bytes",row["idle_bytes"][index-1])
                    yield measurement(group,"samples_not_current",row["samples_not_current"][index-1])
            continue
        if "rtt_ms" in row:
            label="ssh."+row["mode"]+"."+str(row["rtt_ms"])
            for key in ("active_wire_bytes_s","opening_wire_bytes","idle_wire_bytes"):
                for direction,amount in row.get(key,{}).items():
                    yield measurement(label,key+"."+direction,amount)
            for key in ("idle_s","opening_ms","elapsed_s"):
                if key in row:
                    yield measurement(label,key,row[key])
        elif "socket_ms" in row:
            label="recovery"
        elif "writes_ms" in row:
            label="active"
            for name, value in observed_changes(row):
                yield measurement(label+".observed",name,value)
        elif "opening" in row:
            label="opening"
        elif "keys_s" in row:
            label="continuous"
        elif "stress" in row:
            label="interaction"
            stress = row["stress"]
            if "edits_s_and_sample_ms" in stress:
                for key, value in stress_gaps(stress).items():
                    yield measurement(label,"stress."+key,value)
            for key in ("keys_offered","seconds","stalled_catchup_ms","burst_visible_by_ms"):
                if key in stress:
                    yield measurement(label,"stress."+key,stress[key])
            for index, value in enumerate(stress.get("bytes_per_active_pty_second", [])):
                yield measurement(label,"stress.bytes_per_second."+str(index),value)
            for key, value in stress.get("burst",{}).items():
                yield measurement(label,"stress.burst."+key,value)
        for key in ("missed_inputs","timeouts","dropped_frames","skipped_prefixes",
                    "missed_active_samples","read_after_write","inventories_during_keys"):
            for section,prefix in ((row,""),(row.get("stress",{}),"stress.")):
                if key in section:
                    yield measurement(label,prefix+key,section[key])
        timings=deadline_ranks(row) if "change_timeouts" in row else {}
        parked=timed_returns(row) if "returns" in row and "paths" in row else {}
        if parked:
            for seconds,values in parked.items():
                if values["draft_ms"]["timeouts"]:
                    yield measurement(label,"timeouts."+seconds,values["draft_ms"]["timeouts"])
                    for key,stats in values.items():
                        yield measurement(label,"deadline_ms."+seconds+"."+key,stats)
        for name,stats in series(row):
            if name.startswith("ms.") and timings.get(name[3:],{}).get("timeouts"):
                name="recovery_only."+name
            if name.startswith("paths."):
                _,delay,metric=name.split(".")
                if parked.get(delay,{}).get(metric,{}).get("timeouts"):
                    name="recovery_only."+name
            yield measurement(label,name,stats,row.get("requested",""))
        if row.get("change_timeouts") or "launch_timeouts" in row:
            for kind, stats in timings.items():
                yield measurement(label,"deadline_ms."+kind,stats)
                yield measurement(label,"timeouts."+kind,stats["timeouts"])
    if "elapsed" in attempt:
        yield measurement(attempt["failed_phase"],"aborted",attempt["elapsed"])
    for tag,data in extras.items():
        if tag!=attempt["file"]+"#pressure":
            continue
        for group in data["groups"]:
            kind="pressure."+group["reader"]+"."+str(group["competitors"])
            yield measurement(kind,"timeouts",group["timeouts"])
            for name,values in series(group):
                yield measurement(kind,name,values,group["timeouts"] if name=="after_pressure_ms" else group["trials"])


def write_csv(report,root,stream):
    writer=csv.writer(stream,lineterminator="\n")
    writer.writerow(["evidence","attempt_status","profile","reader","titles","mode","phase",
                    "metric","samples","p50","p95","p99","max","value"])
    for row in report["attempts"]:
        writer.writerows(numbers(row,root/row["file"],report["additional"]))


def export(manifest,stream):
    spec=json.loads(manifest.read_text())
    require(spec["sources"]==runtime_sources(),"Use the corresponding release checkout")
    report=collect(manifest.parent,spec["logs"],spec["sources"])
    write_csv(report,manifest.parent,stream)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest",type=Path)
    export(parser.parse_args().manifest,sys.stdout)
