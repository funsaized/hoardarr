"""Diagnostic only. Sample the subprocess tree for ordinary v2 admission and status."""
import json
from pathlib import Path
import sys
import threading
import time
from installed import running, page, cmd, query
from installed_io import percentiles


def measure(label, broker, op, data, **stamp):
    seen={}
    count=0
    done=threading.Event()
    start=time.monotonic()
    def walk(pid,level):
        path=Path("/proc",str(pid))
        try:
            if level:
                name=(path/"comm").read_text().strip()
                row=seen.setdefault((pid,name),dict(level=level,program=name,begin=time.monotonic()))
                row["end"]=time.monotonic()
            for child in (path/"task"/str(pid)/"children").read_text().split():
                walk(int(child),level+1)
        except (ProcessLookupError,FileNotFoundError):
            pass
    def sample():
        nonlocal count
        while not done.is_set():
            walk(broker.pid,0)
            count+=1
            done.wait(.005)
    watcher=threading.Thread(target=sample)
    watcher.start()
    try:
        result=cmd(op,data,**stamp)
        elapsed=time.monotonic()-start
    finally:
        done.set()
        watcher.join()
    def ms(s):return round(1000*s,3)
    rows=[dict(kind=r["program"],depth=r["level"],start=ms(r["begin"]-start),
            until=ms(r["end"]-start),duration=ms(r["end"]-r["begin"])) for r in seen.values()]
    print(json.dumps(dict(sample=label,op=op,elapsed=ms(elapsed),count=count,children=rows)),flush=True)
    return result,ms(elapsed)


def run(reader,count):
    writes=[]
    reads=[]
    keys=set()
    before={m["id"]:m for m in query('modelName=="requests" && specName=="message"')}
    receipt={}
    with running(reader) as service:
        for i in range(count):
            _,stamp=page()
            result,w=measure(i,service,"messages.put",dict(text="Offline diagnostic "+str(i)),**stamp)
            assert result["state"]=="complete" and result["key"]==stamp["key"]
            lookup,r=measure(i,service,"operations.status",dict(key=result["key"]))
            assert lookup==result
            keys.add(result["key"])
            receipt[result["key"]]=result["result"]["id"]
            writes.append(w)
            reads.append(r)
    rows=query('modelName=="requests" && specName=="ownerCommand"')
    assert {o["key"] for o in rows}==keys and len(rows)==len(keys)==count
    assert {o["key"]:o["outcome"]["result"]["id"] for o in rows}==receipt
    messages=query('modelName=="requests" && specName=="message"')
    assert {r["id"]:r for r in messages if r["id"] in before}==before
    assert len(messages)==len(before)+count and len(set(receipt.values()))==count
    assert {r["input"]["text"] for r in messages if r["id"] in receipt.values()}=={
        "Offline diagnostic "+str(i) for i in range(count)}
    print(json.dumps(dict(writes=percentiles(writes,count),lookup=percentiles(reads,count),count=count)))


if __name__=="__main__":
    run(sys.argv[1],20)
