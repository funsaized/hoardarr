"""Check the measured PTY subset of the proposal. This cannot grant qualification."""
import json
import math
from pathlib import Path
import sys


def verify_series(values, stats):
    """Recompute nearest ranks from the recorded millisecond observations."""
    ordered = sorted(values)
    count = len(ordered)
    if not count or count != stats["n"] or not all(map(math.isfinite, ordered)):
        raise ValueError("Incomplete raw sample series")
    for key, percentile in (("p50",50),("p95",95),("p99",99),("max",100)):
        sample = ordered[(count*percentile+99)//100 - 1]
        # Each of two raw timestamps and the reported result was rounded
        # independently to 0.001 ms. Gate comparisons still use the reported p95.
        if not math.isfinite(stats[key]) or abs(sample-stats[key]) > .001501:
            raise ValueError("Recorded percentile does not match samples: "+key)


def verify_changes(run):
    """Check the independent writer boundary, including paints before CLI exit."""
    if "missed_write_ack_paint_ms" in run and run["read_after_write"]:
        values = run["missed_write_ack_paint_ms"]
        if len(values) != run["read_after_write"] or any(
                w < -2 or min(a,p) < w-2 for w,a,p in values):
            raise ValueError("Invalid missed-notification series")
        verify_series([p-w for w,_,p in values], run["ms"]["missed_single"])
    if "writes_ms" not in run:
        return
    writes = run["writes_ms"]
    fields = ["kind","cut","start","last_resource","ack","current_cells"]
    if writes["fields"] not in (fields, fields+["pty_read"]):
        raise ValueError("Unknown writer timing format")
    samples = writes["samples"]
    seen = set()
    durations = {"single":[], "burst":[]}
    for row in samples:
        if len(row) != len(writes["fields"]):
            raise ValueError("Incomplete writer observation")
        kind,cut,start,written,ack,cells,*pty = row
        if (kind not in durations or (kind,cut) in seen or
                not all(map(math.isfinite,(start,written,ack,cells,*pty))) or
                written < start-2 or min(ack,cells,*pty) < written-2 or
                (pty and pty[0] > cells+.001)):
            raise ValueError("Invalid or repeated writer observation")
        seen.add((kind,cut))
        durations[kind].append(cells-written)
    for kind, values in durations.items():
        verify_series(values, run["ms"][kind])
    if "propagation_ms" in run:
        trace = run["propagation_ms"]
        if len(trace["samples"]) != len(samples):
            raise ValueError("Missing propagation samples")
        for event,(kind,cut,_,written,_,cells,pty) in zip(trace["samples"],samples):
            span = dict(zip(trace["fields"],event,strict=True))
            # Early runs recorded one clock adjustment for the entire batch.
            if "clock_delta_ms" in span:
                bounded = abs(span["clock_delta_ms"]) <= 2
            else:
                bounded = 0 <= span["clock_span_ms"] <= 2 and 0 <= span["bracket_ms"] <= 200
            if ((span["kind"],span["cut"]) != (kind,cut)
                    or not bounded or not math.isfinite(span["cells"]) or not math.isfinite(span["pty_read"])
                    or abs(span["cells"]-(cells-written)) > .001501
                    or abs(span["pty_read"]-(pty-written)) > .001501):
                raise ValueError("Writer clocks and terminal timestamps disagree")


def deadline_ranks(run):
    """Keep recovery durations separate from deadline-inclusive nearest ranks."""
    if "change_timeouts" not in run:
        return {}
    late = {(row["kind"],row["cut"]):row for row in run["change_timeouts"]}
    launches = run.get("launch_timeouts",[])
    if len(late)+len(launches) != run["timeouts"] or len(late) != len(run["change_timeouts"]):
        raise ValueError("Inconsistent timeout count")
    series = {"single":[],"burst":[]}
    for kind,cut,start,written,ack,cells,*_ in run["writes_ms"]["samples"]:
        row = late.pop((kind,cut), None)
        if row is None:
            if cells-start > 60000.001:
                raise ValueError("Missing timeout")
            series[kind].append(cells-written)
        else:
            if (row["limit_ms"]!=60000 or row["elapsed"]!="Infinity"
                    or row["recovered_ms"]<60000 or
                    any(abs((value-start)-row[name])>.001501 for name,value in
                        (("write_ms",written),("ack_ms",ack),("recovered_ms",cells)))):
                raise ValueError("Inconsistent timeout timeline")
            series[kind].append(math.inf)
    if late:
        raise ValueError("Unidentified recovery")
    if "launch_timeouts" in run:
        waits = run["checkpoint_wait_ms"]
        if set(waits)!={"cold","corrupt","restart"}:
            raise ValueError("Missing checkpoint series")
        expected=[]
        for state in ("cold","corrupt","restart","warm"):
            samples=[r[3] for r in run["launch_ms"]["samples"] if r[0]==state]
            if len(samples)!=run["ms"][state]["n"] or (state in waits and len(waits[state])!=len(samples)):
                raise ValueError("Missing launch timestamps")
            for i,sample in enumerate(samples):
                values=[(state,sample,60000)]
                if state in waits:
                    values.append((state+"_checkpoint",waits[state][i],2000))
                for name,value,limit in values:
                    if not math.isfinite(value) or value<0:
                        raise ValueError("Invalid launch timestamps")
                    if value>=limit:
                        expected.append(dict(kind=name, trial=i, elapsed="Infinity",
                                             limit_ms=limit, recovered_ms=value))
                        value=math.inf
                    series.setdefault(name,[]).append(value)
        if launches!=expected:
            raise ValueError("Inconsistent launch timeouts")
    results={}
    for kind, samples in series.items():
        if not samples:
            continue
        samples.sort()
        report = dict(n=len(samples), timeouts=samples.count(math.inf))
        for stat,pct in (("p50",50),("p95",95),("p99",99),("max",100)):
            value=samples[math.ceil(len(samples)*pct/100)-1]
            report[stat]=round(value,3) if math.isfinite(value) else "Infinity"
        results[kind]=report
    return results


def misses(run):
    verify_changes(run)
    size = run["size"]
    if size not in (500, 5000):
        raise ValueError("Expected a 500 or 5000 title benchmark")
    index = int(size == 5000)
    failed = []

    def check(metric, value, limits):
        limit = limits[index]
        if not math.isfinite(value) or value < 0 or value > limit:
            failed.append(dict(metric=metric, observed=value, limit=limit))

    def timing(label, limits, required):
        stats = run["ms"][label]
        if stats["n"] < required:
            failed.append(dict(metric=label, samples=stats["n"], required=required))
        check(label + "_p95_ms", stats["p95"], limits)

    for state in ("cold", "corrupt", "restart", "warm"):
        timing("input_armed_" + state, (50, 70), 30)
        # Keep visible echo as a separate conservative check on key acceptance.
        timing("first_echo_" + state, (50, 70), 30)
    timing("warm", (150, 250), 30)
    timing("historical", (500, 800), 30)
    timing("restart_strict", (2000, 3000), 30)
    for state in ("cold", "corrupt"):
        timing(state, (4000, 13000), 30)
    timing("edit", (16, 25), 1000)
    check("longest_edit_ms", run["ms"]["edit"]["max"], (100, 100))
    timing("preview", (120, 200), 100)
    timing("sample", (150, 250), 100)
    timing("single", (1000, 1500), 100)
    timing("burst", (2000, 3000), 100)
    deadlines=deadline_ranks(run)
    for kind, stats in deadlines.items():
        if stats["timeouts"]:
            failed.append(dict(metric=kind+"_timeouts",observed=stats["timeouts"],limit=0))
    for name in ("missed_inputs", "dropped_frames", "timeouts"):
        if name in run:
            check(name, run[name], (0, 0))
    client, service = run["sampled_private_peak_KiB"]
    check("client_private_KiB", client, (48*1024, 64*1024))
    check("service_private_KiB", service, (512*1024, 1024*1024))
    # Short probe only. The separate 30-minute run uses cgroup CPU.
    client, service = run["cpu_percent"]
    check("client_short_idle_percent", client, (.5, .5))
    check("service_short_idle_percent", service, (5, 10))
    return dict(reader=run["reader"], size=size, misses=failed,
                **(dict(including_timeouts_ms=deadlines) if deadlines else {}))


def verify_memory(run):
    details = run["memory_breakdown_KiB"]
    if len(details) != run["viewers"]+1:
        raise ValueError("Missing process tree")
    for tree,peak,growth in zip(details,run["sampled_private_peak_KiB"],
                                run["private_growth_KiB"],strict=True):
        def total(name):
            if not tree[name]:
                raise ValueError("Missing private memory sample")
            return sum(row["Private_Clean"] + row["Private_Dirty"] for row in tree[name])
        first, last = total("start"), total("end")
        if (total("peak") != peak or peak != tree["peak_KiB"] or
                max(first,last) > peak or last-first != growth):
            raise ValueError("Private memory totals do not match the process samples")


def idle_misses(run):
    size, n = run["size"], run["viewers"]
    if size not in (500, 5000) or n not in (0, 1, 4):
        raise ValueError("Unexpected idle profile")
    failures = []

    def limit(metric, value, cap):
        if not math.isfinite(value) or value > cap:
            failures.append(dict(metric=metric, observed=value, limit=cap))

    if not math.isfinite(run["seconds"]) or run["seconds"] < 1800:
        failures.append(dict(metric="seconds", observed=run["seconds"], required=1800))
    scoped = bool(run["scopes"])
    fields = ["scopes" if scoped else "cpu_percent", "sampled_private_peak_KiB", "private_growth_KiB"]
    if any(len(run[key]) != n + 1 for key in fields):
        raise ValueError("Expected a service and each client in separate cgroups")
    if "memory_breakdown_KiB" in run:
        verify_memory(run)
    if n and (len(run.get("samples_not_current", [])) != n or len(run.get("idle_bytes", [])) != n):
        raise ValueError("Missing idle PTY counters")
    for i in range(n):
        limit(f"client_{i+1}_samples_not_current", run["samples_not_current"][i], 0)
        limit(f"client_{i+1}_idle_bytes_per_minute",
              60*run["idle_bytes"][i]/run["seconds"], 12*1024)
    for i in range(n+1):
        name = f"client_{i}" if i else "service"
        cpu = run["scopes"][i]["cpu_percent"] if scoped else run["cpu_percent"][i]
        limit(name+"_cpu_percent", cpu, .5 if i else (5 if size == 500 else 10))
        cap = (48 if size == 500 else 64) if i else (512 if size == 500 else 1024)
        limit(name+"_private_KiB", run["sampled_private_peak_KiB"][i], cap*1024)
        limit(name+"_growth_KiB", run["private_growth_KiB"][i], (5 if i else 32)*1024)
    return dict(reader=run["reader"], size=size, viewers=n, misses=failures,
                untested=[] if scoped else ["separate_cgroup_cpu"])


def recovery_misses(run):
    """Read-only reattachment ends at the confirmed identity and the restored draft."""
    verify_changes(run)
    if run["size"] not in (500, 5000):
        raise ValueError("Unknown fixture size")
    index = int(run["size"] == 5000)
    failed = []
    paths = {"warm": (1000,1500), "restart": (3000,4000),
             "reconnect": (3000,4000), "missed_single": (1000,1500),
             "socket": (1000,1500)}
    if "restored" in run["ms"]:
        paths["restored"] = (2000,3000)
    for key, limits in paths.items():
        stats = run["socket_ms"] if key == "socket" else run["ms"][key]
        if stats["n"] < 100:
            failed.append(dict(metric=key, samples=stats["n"], required=100))
        value = stats["p95"]
        if not math.isfinite(value) or value < 0 or value > limits[index]:
            failed.append(dict(metric=key+"_p95_ms", observed=value, limit=limits[index]))
    for key in ("timeouts", "missed_inputs"):
        if run[key]:
            failed.append(dict(metric=key, observed=run[key], limit=0))
    return dict(reader=run["reader"], size=run["size"], recovery=True, misses=failed)


def checks(run):
    if run["size"] not in (500, 5000):
        raise ValueError("Unknown library size")
    failures = []

    def limit(key, value, small, large=None):
        cap = small if large is None or run["size"] == 500 else large
        if value == "Infinity" or not math.isfinite(value) or value < 0 or value > cap:
            failures.append(dict(metric=key, observed=value, limit=cap))

    def timing(key, stats, n, small, large=None):
        if stats["n"] < n:
            failures.append(dict(metric=key, samples=stats["n"], required=n))
        limit(key+"_p95_ms", stats["p95"], small, large)

    return failures, limit, timing


def transport_misses(run):
    failures, limit, timing = checks(run)
    rtt = run["rtt_ms"]
    if (rtt,run["down_KiB_s"],run["up_KiB_s"]) not in [(80,512,128),(160,64,64)]:
        raise ValueError("Unknown link profile")
    if "echo_samples_ms" in run:
        times = run["echo_samples_ms"]
        missing = [i for i,v in enumerate(times,1) if v == "Infinity"]
        if (missing != [s["edit"] for s in run["skipped"]]
                or len(missing) != run["dropped_frames"]
                or sum(not s["confirmed_input"] for s in run["skipped"]) != run["missed_inputs"]
                or len(times) != run["echo_ms"]["n"]):
            raise ValueError("SSH prefix observations disagree")
        ranked = sorted(math.inf if t == "Infinity" else t for t in times)
        for key, percentile in (("p50",50), ("p95",95), ("p99",99), ("max",100)):
            value = ranked[(len(ranked)*percentile+99)//100-1]
            if (value if math.isfinite(value) else "Infinity") != run["echo_ms"][key]:
                raise ValueError("Invalid SSH percentile: "+key)
    timing("remote_echo", run["echo_ms"], 1000, *( (130,150) if rtt==80 else (300,300) ))
    if run["idle_s"] < 60:
        failures.append(dict(metric="idle_s", observed=run["idle_s"], required=60))
    def both(field):
        counts = run[field]
        return counts["up"]+counts["down"]
    limit("idle_bytes_minute", 60*both("idle_wire_bytes")/run["idle_s"], 12*1024)
    limit("active_bytes_second", both("active_wire_bytes_s"), 12*1024, 16*1024)
    limit("opening_bytes", both("opening_wire_bytes"), 32*1024)
    limit("opening_ms", run["opening_ms"], 2100)
    limit("early_handoffs",int(run["opening_ms"] < 1920),0)
    for field in ("missed_inputs","timeouts","dropped_frames"):
        limit(field,run[field],0)
    return dict(reader=run["reader"],size=run["size"],rtt=rtt,mode=run["mode"],misses=failures)


def interaction_misses(run):
    failures, limit, timing = checks(run)
    nav = run["navigation"]
    if run["rows"] != run["size"]+1:
        failures.append(dict(metric="rows", observed=run["rows"], required=run["size"]+1))
    for key in ("move_ms","mark_ms"):
        timing(key[:-3],nav[key],1000,16,25)
    for key in ("first_detail_ms","filter_ms"):
        if key in nav:
            timing(key[:-3],nav[key],100,120,200)
        else:
            failures.append(dict(metric=key, samples=0, required=100))
    stress = run["stress"]
    timing("continuous_echo",stress["echo_ms"],1000,16,25)
    timing("all_live",stress["sample_all_active_ms"],400,150,250)
    timing("reconnect",stress["reconnect_ms"],100,1000,1500)
    limit("gap_ms",stress["gap_ms"]["max"],100)
    limit("missed_inputs",stress["missed_inputs"],0)
    limit("missed_active_samples",stress["missed_active_samples"],0)
    if "burst" in stress:
        burst=stress["burst"]
        count=stress["keys_offered"]
        timeout=burst["elapsed_ms"]=="Infinity"
        if (count<1000 or count%5 or count!=stress["echo_ms"]["n"]+stress["missed_inputs"]
                or 2*(count//5)!=stress["sample_all_active_ms"]["n"]+stress["missed_active_samples"]
                or stress["timeouts"]!=burst["timeouts"] or int(timeout)!=burst["timeouts"]
                or not 0<=burst["first_window_ms"]<math.inf
                or not 0<=burst["committed_ms"]<=burst["ack_ms"]+2
                or abs(burst["recovered_ms"]-burst["committed_ms"]-stress["burst_visible_by_ms"])>.001501
                or (not timeout and (burst["ack_ms"]>burst["first_window_ms"]+15000.001
                                      or burst["recovered_ms"]>burst["first_window_ms"]+.001))):
            raise ValueError("Unaccounted four-viewer write")
        limit("timeouts",stress["timeouts"],0)
    limit("stalled_catchup_ms",stress["stalled_catchup_ms"],1000,1500)
    return dict(reader=run["reader"],size=run["size"],interaction=True,misses=failures)


def presentation_misses(run, art):
    failures, limit, timing = checks(run)
    timing("input_armed",run["input_armed_ms"],30,50,70)
    timing("first_echo",run["first_echo_ms"],30,50,70)
    timing("cold_typing",run["key_to_paint_ms"],1200,16,25)
    limit("gap_ms",run["gap_ms"]["max"],100)
    for key in ("skipped_prefixes","missed_inputs","timeouts"):
        limit(key,run[key],0)
    timing("warm_socket",art["opening"]["socket_ms"],30,150,250)
    timing("warm_animation",art["opening"]["visible_ms"],30,2100)
    limit("slowest_opening_ms",art["opening"]["visible_ms"]["max"],2100)
    runs = art["opening"]["samples"]
    if len(runs) != art["opening"]["visible_ms"]["n"]:
        raise ValueError("Missing opening measurements")
    limit("early_handoffs",sum(row[1] < 1920 for row in runs),0)
    return dict(reader=run["reader"],size=run["size"],presentation=True,misses=failures)


def timed_returns(run):
    """Retain the actual post-timeout reconciliation without scoring it as successful."""
    if not any("deadline_ms" in row or "timeout" in row for row in run["returns"]):
        return {}
    results={}
    for seconds in (90,600):
        rows=[row for row in run["returns"] if row["restart"]==(seconds==600)]
        if not rows:
            raise ValueError("Incomplete return trials")
        for row in rows:
            if (row.get("deadline_ms")!=5000 or type(row.get("timeout")) is not bool
                    or not 0<=row["selection_ms"]<=row["draft_ms"]<math.inf
                    or (row["timeout"] and row["selection_ms"]<4999.999)):
                raise ValueError("Invalid return deadline")
        results[str(seconds)]={}
        for key in ("selection_ms","draft_ms"):
            samples=sorted(math.inf if r["timeout"] else r[key] for r in rows)
            stats=dict(n=len(samples),timeouts=samples.count(math.inf))
            for stat,percentile in (("p50",50),("p95",95),("p99",99),("max",100)):
                value=samples[(len(samples)*percentile+99)//100-1]
                stats[stat]=value if math.isfinite(value) else "Infinity"
            results[str(seconds)][key]=stats
    return results


def return_misses(run):
    failures, _, timing = checks(run)
    ranked=timed_returns(run)
    for seconds, limits in [(90,(1000,1500)),(600,(3000,4000))]:
        samples = [row for row in run["returns"] if row["restart"] == (seconds == 600)]
        if len(samples) < 100 or any(row["parked_s"] < seconds for row in samples):
            failures.append(dict(metric="parked_s", samples=len(samples), required=100,
                                 seconds=seconds))
        for key in ("selection_ms","draft_ms"):
            stats = run["paths"][str(seconds)][key]
            if stats["n"] != len(samples):
                raise ValueError("Incomplete return series")
            timing(str(seconds)+"_"+key[:-3],ranked[str(seconds)][key] if ranked else stats,100,*limits)
        if ranked and (expired:=ranked[str(seconds)]["draft_ms"]["timeouts"]):
            failures.append(dict(metric=str(seconds)+"_timeouts",observed=expired,limit=0))
    return dict(reader=run["reader"],size=run["size"],returns=True,misses=failures,
                **(dict(including_timeouts_ms=ranked) if ranked else {}))


def outage_misses(run):
    failures, limit, timing = checks(run)
    if "hold_deadlines_ms" in run:
        for deadline, check in zip(run["hold_deadlines_ms"],run.get("strict_checks_ms",[]),strict=True):
            _, published, wall, elapsed, refreshed = check
            if (type(deadline) is not int or deadline < published + 20000 or
                    min(wall, elapsed, refreshed) < deadline):
                raise ValueError("Strict check before expiration of the in-flight inventory")
    if "strict_checks_ms" in run:
        for check, _ in zip(run["strict_checks_ms"],run["samples"],strict=True):
            displayed, published, wall, elapsed, refreshed = check
            if (not all(map(math.isfinite, check)) or published < displayed or
                    min(wall, elapsed, refreshed) < published + 20000):
                raise ValueError("Strict check before expiration of the service lease")
    if "deadline_lags_ms" in run:
        for (wall,monotonic),row in zip(run["deadline_lags_ms"],run["samples"],strict=True):
            if (not all(map(math.isfinite,(wall,monotonic))) or row[0] != max(wall,monotonic)):
                raise ValueError("Missing or incorrect expiry deadline")
    if any(len(run["samples"]) != run[field]["n"] for field in
           ("strict_recovery_ms","recovery_cells_ms","stale_after_expiry_ms")):
        raise ValueError("Incomplete source recovery series")
    for key in ("strict_recovery_ms","recovery_cells_ms"):
        timing(key[:-3],run[key],100,2000,3000)
    # A paint after expiry uses the same local budget as a key paint.
    lag = run["stale_after_expiry_ms"]["max"]
    if run.get("fault") != "missing launcher":
        # The client can reserve one local frame to send the dated cells.
        limit("premature_stale_ms",max(0,-min(row[0] for row in run["samples"])),41)
    if lag < 0 and math.isfinite(lag):
        lag = 0  # Already visibly stale at the original deadline.
    limit("latest_stale_badge_ms",lag,16,25)
    return dict(reader=run["reader"],size=run["size"],outages=True,misses=failures)


def check_file(path):
    return check_rows(list(map(json.loads,path.read_text().splitlines())))


def check_rows(rows):
    for row in rows:
        for field in ("evidence","cumulative_evidence"):
            if field in row:
                proof = row[field]
                if (min(proof["confirmed"],proof["current"]) < 1
                        or proof["age_ms"]["n"] != proof["current"]
                        or not 0 <= proof["age_ms"]["max"] < 20000):
                    raise ValueError("Incomplete or expired source evidence")
    guest = bool(rows and "guest_offset_ms" in rows[0])
    if guest:
        if (len(rows)<3 or rows[1].get("storage")!="9p" or rows[1]["cpus"]!=4
                or rows[1]["swap"] or not 3500*1024 < rows[1].get("memory_KiB",0) <= 4096*1024):
            raise ValueError("Incomplete reference guest identification")
        rows=rows[2:]
    if len(rows) == 1 and "viewers" in rows[0]:
        return [idle_misses(rows[0])]
    if rows and all("socket_ms" in r for r in rows):
        return list(map(recovery_misses,rows))
    if rows and all("returns" in r for r in rows):
        return list(map(return_misses,rows))
    if len(rows) < 2:
        raise ValueError("Missing measurements")
    meta, *runs = rows
    if "comparison" in meta:
        if any((r["size"], r["reader"]) != (meta["size"], meta["reader"]) for r in runs):
            raise ValueError("Wrong CLI profile")
        reports = []
        if len(runs) == 1 and "strict_recovery_ms" in runs[0]:
            return [outage_misses(runs[0])]
        if len(runs) == 1 and "returns" in runs[0] and "comparison_after" in runs[0]:
            return [return_misses(runs[0])]
        if (len(runs) == 2 and "strict_recovery_ms" in runs[0]
                and "returns" in runs[1] and "comparison_after" in runs[1]):
            return [outage_misses(runs[0]), return_misses(runs[1])]
        if runs and "rtt_ms" in runs[0]:
            if sorted((r["mode"], r["rtt_ms"]) for r in runs[:4]) != [
                    (m,r) for m in ("direct","tmux") for r in (80,160)]:
                raise ValueError("Incomplete SSH matrix")
            reports.extend(map(transport_misses,runs[:4]))
            runs = runs[4:]
            if len(runs) == 3 and "opening" in runs[1] and "comparison_after" in runs[2]:
                reports.extend([presentation_misses(*runs[:2]), interaction_misses(runs[2])])
            elif runs or guest:
                raise ValueError("Incomplete client matrix")
            return reports
        if len(runs)==1 and "stress" in runs[0] and "comparison_after" in runs[0]:
            return [interaction_misses(runs[0])]
        if len(runs)==2 and "opening" in runs[1]:
            return [presentation_misses(*runs)]
        if runs and "viewers" in runs[0]:
            if sorted(r.get("viewers",-1) for r in runs[:3]) != [0,1,4]:
                raise ValueError("Incomplete idle measurements")
            reports.extend(map(idle_misses,runs[:3]))
            runs = runs[3:]
        if runs:
            if len(runs)==1 and "ms" in runs[0] and "comparison_after" in runs[0]:
                check = recovery_misses if "socket_ms" in runs[0] else misses
                reports.append(check(runs[0]))
            elif len(runs)==3 and "comparison_after" in runs[2]:
                reports.extend([misses(runs[0]), recovery_misses(runs[1])])
            else:
                raise ValueError("Incomplete CLI run or final parity check")
        if not reports:
            raise ValueError("Missing CLI measurements")
        return reports
    if [r["size"] for r in runs] != [500, 5000] or runs[0]["reader"] != runs[1]["reader"]:
        raise ValueError("Expected both sizes from one reader")
    return list(map(misses, runs))


if __name__ == "__main__":
    if not sys.argv[1:]:
        sys.exit("Supply guest, Compose, CLI or scoped idle measurements")
    failed = False
    for name in sys.argv[1:]:
        for result in check_file(Path(name)):
            print(json.dumps(result))
            failed |= bool(result["misses"] or result.get("untested"))
    sys.exit(int(failed))
