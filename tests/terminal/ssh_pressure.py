"""Timestamp the single-use SSH peer's PTY boundary. Keep the real cell observer and all misses."""
import json


def boundary(sent, trace):
    """One ASCII byte per synthetic edit. Multiple bytes in one write share a timestamp."""
    from benchmark import quantiles
    if (len(sent) < 2 or sent[0] != 0 or any(type(t) is not int for t in sent) or
            sent != sorted(sent) or any(type(t) is not int or type(n) is not int or
            t < 0 or not 0 < abs(n) <= 16384 for t,n in trace) or
            [t for t,_ in trace] != sorted(t for t,_ in trace)):
        raise ValueError("Invalid SSH boundary timestamps or lengths")
    incoming = [(t,n) for t,n in trace if n > 0]
    outgoing = [(t,-n) for t,n in trace if n < 0]
    if sum(n for _,n in incoming) != len(sent) or not outgoing:
        raise ValueError("Unmatched SSH peer input or no PTY output")
    delivered = [t for t,n in incoming for _ in range(n)]
    latencies = [(t-s)/1000 for t,s in zip(delivered,sent)]
    if min(latencies) < 0:
        raise ValueError("Input reached the PTY before the driver sent it")
    gaps = [(b-a)/1000 for a,b in zip(delivered, delivered[1:])]
    # A gap below 10 ms marks clustering for diagnosis only. Even tightly
    # clustered keys must still pass the original independent cell checks.
    return dict(input_writes=len(incoming), largest_input_bytes=max(n for _,n in incoming),
                output_reads=len(outgoing), output_bytes=sum(n for _,n in outgoing),
                driver_to_peer_ms=quantiles(latencies), peer_interval_ms=quantiles(gaps),
                clustered_edits=[i for i,gap in enumerate(gaps,2) if gap < 10])


def trace_window(folder, edits, end):
    """Record even an unfinished edit stream. Only capture() proves delivery."""
    start = edits.sent[0]
    sent = [round((t-start)*1e6) for t in edits.sent]
    trace = []
    for line in (folder/"peer.times").read_text().splitlines():
        t, amount = line.split()
        if start <= float(t) <= end:
            trace.append([round((float(t)-start)*1e6),int(amount)])
    result=dict(sent_us=sent,peer_us_bytes=trace)
    wire=folder/"wire-forward.jsonl"
    if wire.exists():
        # Retain only timestamps and encrypted lengths. No one-to-one
        # relationship between TCP/pipe chunks and SSH keystrokes is assumed.
        events=[]
        for line in wire.read_text().splitlines():
            received,due,sent_at,side,n=json.loads(line)
            if start<=received<=end:
                events.append([*(round((v-start)*1e6) for v in (received,due,sent_at)),
                               n if side=="up" else -n])
        result["wire_us_bytes"]=events
    stalls = folder / "relay-stalls.jsonl"
    if stalls.exists():
        events = []
        for line in stalls.read_text().splitlines():
            row = json.loads(line)
            if row["start"]+row["seconds"]>=start and row["start"]<=end:
                row["start"]=round((row["start"]-start)*1000,3)
                row["start_unit"]="ms"
                events.append(row)
        result["relay_stalls"]=events
    return result


def capture(folder, edits, end):
    observation=trace_window(folder,edits,end)
    return dict(**observation,boundary=boundary(observation["sent_us"],observation["peer_us_bytes"]))


def compare(lib, peer):
    from ssh import measure
    from stability import competition
    from read_only import inventory_probe

    with lib:
        census = inventory_probe(lib)
        before, count, kinds = census()
        for workers in (0, 4):
            with competition(workers):
                measure(lib,5000,1000,60,peer=peer,competitors=workers)
            lib.stop()
        after, final, groups = census()
        assert before == after and count == final and kinds == groups
    print(json.dumps(dict(before=before, after=after, resources=count, kinds=kinds,
                          reads=lib.reads(), evidence=lib.evidence())),flush=True)


def validate(sample):
    from gates import transport_misses

    sent, trace = sample["sent_us"], sample["peer_us_bytes"]
    if (sample["reader"] != "companion" or sample["size"] != 5000 or
            sample["mode"] not in ("direct","tmux") or sample["competitors"] not in (0,4) or
            len(set(sample["cpus"])) != 4 or len(sent) != len(sample["echo_samples_ms"]) or
            boundary(sent,trace) != sample["boundary"] or
            "cpu_some_us" not in sample["delta"] or "memory_full_us" not in sample["delta"] or
            sample["reads"].get("inventory",0) == 0 or not sample["cumulative_evidence"]):
        raise ValueError("Wrong SSH control, samples or PTY timings")
    return transport_misses(sample)


def score(cases, jobs):
    """Require both links directly and through tmux. Retain any earlier miss."""
    links, names, failures = set(), [], []
    for name, rows in cases.items():
        for row in rows[1:-1]:
            if row["competitors"] == jobs:
                check = validate(row)
                links.add((check["rtt"],check["mode"]))
                if check["misses"]:
                    failures.append(check)
                names.append(name)
    status = "FAIL" if failures else "PASS" if len(links)==4 else "UNTESTED"
    return status, sorted(set(names))
