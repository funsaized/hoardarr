"""Measure the local CLI and query sessions on an unchanged synthetic seed."""
import collections
import hashlib
import json
import os
import resource
import select
import subprocess
import sys

from benchmark import quantiles
from shared import ROOT, clock


def cpu():
    use = resource.getrusage(resource.RUSAGE_CHILDREN)
    return use.ru_utime + use.ru_stime


def check_inventory(page, oracle, expected_match=None):
    if page.get("limited") is not False:
        raise ValueError("Incomplete inventory")
    if expected_match is not None:
        if page != {"limited":False,"matched":expected_match,"count":oracle["resources"]}:
            raise ValueError("Expected a complete match in this session")
        return
    rows = page.get("results")
    if not isinstance(rows,list) or len(rows) != oracle["resources"]:
        raise ValueError("Unexpected session inventory length")
    body = json.dumps(rows,ensure_ascii=False,separators=(",",":")).encode()
    if hashlib.sha256(body).hexdigest()!=oracle["descriptorsSha256"]:
        raise ValueError("Session differs from ordered official descriptors")


def timed_reply(child, start):
    """Keep payloads local. Limit both the frame and time to receive it."""
    data = bytearray()
    first = None
    while select.select([child.stdout],[],[],max(0,start+60-clock()))[0]:
        chunk = os.read(child.stdout.fileno(),65536)
        last = clock()
        if first is None:
            first = last
        if not chunk or last>start+60 or len(data)+len(chunk)>128*1024*1024:
            raise ValueError("Missing or unbounded session response")
        data.extend(chunk)
        if b"\n" in chunk:
            if not data.endswith(b"\n") or data.count(b"\n")!=1:
                raise ValueError("Unexpected extra session output")
            reply = json.loads(data)
            return reply, dict(first_ms=(first-start)*1000, output_ms=(last-first)*1000,
                               decode_ms=(clock()-last)*1000,wall_ms=(last-start)*1000,bytes=len(data))
    raise TimeoutError("Session frame timed out")


def sessions(lib, count):
    """Repeat cold handshakes and two transactional reads per connection."""
    assert lib.reader in ("session","companion")
    oracle = lib.profile["comparison"]
    models = json.loads(subprocess.check_output(
        lib.deno+[ROOT/"tests/terminal/query_shapes.ts","--models"],
        env=dict(lib.env,HOARDARR_SWAMP=lib.session_path)))
    request = dict(models=models,limit=150001)
    compare = lib.reader=="companion"
    metrics = collections.defaultdict(lambda:collections.defaultdict(list))
    for i in range(count):
        before = cpu()
        start = clock()
        with subprocess.Popen([lib.session_path,"data","query","--session","--json"],
                              cwd=lib.control,env=dict(lib.env,SWAMP_DATA_TIMINGS="1"),
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE) as child:
            def exchange(name, frame=None):
                began = start
                if frame is not None:
                    line = json.dumps(frame,separators=(",",":")).encode()+b"\n"
                    began = clock()
                    child.stdin.write(line)
                    child.stdin.flush()
                reply,timing = timed_reply(child,began)
                for key,value in timing.items():
                    metrics[name][key].append(value)
                return reply
            try:
                hello = exchange("launch")
                assert hello["session"]==1 and (hello.get("compareInventory")==1)==compare
                assert "hint" in exchange("hint",dict(hint=True))
                page = exchange("inventory",request)
                check_inventory(page,oracle)
                seq = page["inventory"] if compare else None
                assert not compare or type(seq) is int and seq>0
                follow = exchange("repeat",dict(request,compare=seq) if compare else request)
                check_inventory(follow,oracle,seq)
                child.stdin.close()
                assert child.wait(timeout=15)==0
                auth = [json.loads(line)["authGateMs"] for line in child.stderr
                        if line.startswith(b'{"authGateMs":')]
                assert len(auth) == int(compare)
                if auth:
                    metrics["launch"]["auth_gate_ms"].extend(auth)
            finally:
                if child.poll() is None:
                    child.kill()
        metrics["connection"]["cpu_ms"].append(1000*(cpu()-before))
        if (i+1)%10==0:
            print("Session rounds",i+1,file=sys.stderr,flush=True)
    return dict(processes=count,untimed_scope_probe=1,matched_rows=oracle["resources"],
                compared=compare,shapes={k:{s:quantiles(v) for s,v in row.items()}
                                         for k,row in metrics.items()})


def latest(lib, count):
    """Price a one-row scheduling signal on the original session with a null tracker."""
    assert lib.reader=="session" and not lib.revisions
    shapes = json.loads(subprocess.check_output(
        lib.deno+[ROOT/"tests/terminal/query_shapes.ts"], env=lib.env))
    scope = shapes["ids"][2]
    requests = {label:dict(predicate=predicate,select="id",limit=1,descending=True)
                for label,predicate in (("scoped",scope),("any","true"))}
    report = {}
    last = {}
    with subprocess.Popen([lib.session_path,"data","query","--session","--json"],
                          cwd=lib.control,env=lib.env,stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as child:
        def exchange(frame):
            line = json.dumps(frame,separators=(",",":")).encode()+b"\n"
            began = clock()
            child.stdin.write(line)
            child.stdin.flush()
            return timed_reply(child,began)
        def head(frame):
            reply,metrics = exchange(frame)
            assert reply["limited"] and len(reply["results"])==1
            value = reply["results"][0]
            assert isinstance(value,str) and value
            return value, metrics["wall_ms"]
        def cpu_s():
            with open(f"/proc/{child.pid}/stat") as stat:
                ticks = stat.read().rsplit(")",1)[1].split()
            return (int(ticks[11])+int(ticks[12]))/os.sysconf("SC_CLK_TCK")
        try:
            hello,_ = timed_reply(child,clock())
            assert hello["session"]==1 and not hello.get("compareInventory")
            assert exchange(dict(hint=True))[0] == {"hint":None}
            for label,frame in requests.items():
                last[label],first = head(frame)
                begin = cpu_s()
                samples = [head(frame) for _ in range(count)]
                total = cpu_s()-begin
                assert all(value==last[label] for value,_ in samples)
                report[label] = dict(first_ms=round(first,3),quiet_ms=quantiles([t for _,t in samples]),
                                     quiet_cpu_s=round(total,4),changed=0)
            times = collections.defaultdict(list)
            for i in range(count):
                lib.update(single=i+1,notify=False)
                for label,frame in requests.items():
                    value,elapsed = head(frame)
                    times[label].append(elapsed)
                    if value!=last[label]:
                        report[label]["changed"] += 1
                    last[label]=value
                if (i+1)%10==0:
                    print("Latest ID trials",i+1,file=sys.stderr,flush=True)
            child.stdin.close()
            assert child.wait(timeout=10)==0
            for label in requests:
                report[label]["after_write_ms"] = quantiles(times[label])
        finally:
            if child.poll() is None:
                child.kill()
    return dict(processes=1,writes=count,shapes=report)


def one(lib, args):
    """Measure until first byte, last byte, exit and JSON decode, with no saved content."""
    before = cpu()
    start = clock()
    child = subprocess.Popen([lib.official, *args], cwd=lib.control, env=lib.env,
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    raw = bytearray()
    first = last = None
    try:
        while select.select([child.stdout],[],[],max(0,start+60-clock()))[0]:
            chunk = os.read(child.stdout.fileno(),65536)
            if not chunk:
                break
            last = clock()
            if first is None:
                first = last
            raw.extend(chunk)
            if len(raw) > 128*1024*1024 or last > start+60:
                raise ValueError("Exceeded bounded page")
        else:
            raise TimeoutError("CLI response timed out")
        if child.wait(timeout=max(0,start+60-clock())) or first is None:
            raise ValueError("Unsuccessful official CLI")
        end = clock()
    finally:
        child.stdout.close()
        if child.poll() is None:
            child.kill()
            child.wait()
    used = cpu()-before
    decode = clock()
    if args == ["--version"]:
        assert raw.decode().strip() == lib.profile["official"]
        page = None
    else:
        page = json.loads(raw)
    return page, dict(first_ms=(first-start)*1000, output_ms=(last-first)*1000,
                      exit_ms=(end-last)*1000, wall_ms=(end-start)*1000, cpu_ms=used*1000,
                      decode_ms=(clock()-decode)*1000, bytes=len(raw))


def original_pages(lib, args, page, sample, n):
    """Include the older 5,000-descriptor paging strategy on the very same seed."""
    seen = set()
    rows = list(page["results"])
    totals = collections.Counter(sample)
    while page["limited"]:
        cursor = page.get("nextCursor")
        assert cursor and cursor not in seen and len(seen)<3
        seen.add(cursor)
        page, metrics = one(lib, [*args[:-1],"--cursor",cursor,"--json"])
        assert page["results"] and len(page["results"]) <= 5000
        totals.update(metrics)
        rows.extend(page["results"])
    assert len(rows) == n
    totals["processes"] = len(seen)+1
    return rows, totals


def measure(lib, count):
    if lib.reader != "paged" or lib.executable != lib.official:
        raise ValueError("The component trial requires the pinned official executable")
    shapes = json.loads(subprocess.check_output(
        lib.deno+[ROOT/"tests/terminal/query_shapes.ts"], env=lib.env))
    shapes = [("version", ["--version"]), *shapes.items()]
    n = lib.profile["comparison"]["resources"]
    measures = collections.defaultdict(lambda:collections.defaultdict(list))
    fingerprints = {}
    processes = 0
    for i in range(count):
        # Rotate the order so identical phases don't always follow each other.
        shift = i % len(shapes)
        for name, args in shapes[shift:] + shapes[:shift]:
            page, sample = one(lib,args)
            processes += 1
            if name != "version":
                limit = int(args[args.index("--limit")+1])
                expected = 0 if name=="empty" else min(limit,n)
                assert len(page["results"]) == expected
                assert page["limited"] == (expected == limit)
                body = json.dumps(page["results"],separators=(",",":"),sort_keys=True).encode()
                fingerprint = hashlib.sha256(body).hexdigest()
                assert fingerprints.setdefault(name,fingerprint) == fingerprint
                if name == "first_page_metadata" and n>limit:
                    rows, total = original_pages(lib,args,page,sample,n)
                    processes += total["processes"]-1
                    body = json.dumps(rows,separators=(",",":"),sort_keys=True).encode()
                    fingerprints["original"] = hashlib.sha256(body).hexdigest()
                    for key,value in total.items():
                        measures["original_inventory"][key].append(value)
            for key, value in sample.items():
                measures[name][key].append(value)
        if n>5000:
            assert fingerprints["original"] == fingerprints["inventory"]
        if (i+1)%10 == 0:
            print("CLI component rounds",i+1,file=sys.stderr,flush=True)
    return dict(processes=processes,matched_rows=n,
                shapes={k:{s:quantiles(v) for s,v in row.items()} for k,row in measures.items()})
