"""Measure real installed commands, PTY paint and the independent Swamp result."""
import json
import math
import re
import sys
import time
import uuid

from installed import Owner, running, cmd, page, ESC, END, RIGHT, query


def percentiles(samples, attempts):
    return {str(rank):sorted(samples)[math.ceil(attempts*rank/100)-1]
            if len(samples)>=math.ceil(attempts*rank/100) else "Infinity"
            for rank in (50,95,99,100)}


def exercise(reader, attempts=100, size=None):
    prefix="Rehearsal "+uuid.uuid4().hex[:8]+" "
    stamp=time.monotonic
    keys={}
    elapsed=[]
    status=[]
    with running(reader):
        first,_=page()
        if size is not None:
            assert first["titles"]==size and first["total"]==size+1, first["total"]
        p=Owner("inbox.cast","Installed intake and independent command reconciliation")
        try:
            p.launch("inbox"+prefix[-9:-1])
            for i in range(attempts):
                message=prefix+str(i)
                p.key("a",.05)
                p.key(message,.04)
                p.wait(message,4)
                p.key("\r",.07)
                p.wait("Nothing sent",8)
                p.select("Save message","No model call")
                p.wait("[ Back ]")
                p.key(END,.04)
                p.wait("Enter Confirm")
                p.key(RIGHT,.04)
                p.wait(" Back ")
                began=stamp()
                p.key("\r",0)
                p.wait("Read conversation",60)
                observed=round((stamp()-began)*1000,3)
                screen=p.vt.text()
                assert "Recorded" in screen and "messages.put" in screen, screen
                key=re.search(r"Key\s+([a-f0-9-]{36})",screen).group(1)
                assert str(uuid.UUID(key))==key and key not in keys
                elapsed.append(observed)
                started=stamp()
                result=cmd("operations.status",{"key":key})
                delta=round((stamp()-started)*1000,3)
                assert result["key"]==key and result["op"]=="messages.put" and result["state"]=="complete",result
                status.append(delta)
                keys[key]=(result["result"]["id"],message)
                print(json.dumps(dict(trial=i+1,key=key,ms=observed,status_ms=delta)),flush=True)
                p.key(ESC,.08)
                p.wait("a Ask about",6)
                assert "Nothing sent" not in p.vt.text()
                p.wait("Current",25)
            p.leave()
        finally:
            p.close()
            print(json.dumps(dict(requested=attempts,complete=len(elapsed),
                  confirmation=percentiles(elapsed,attempts),lookup=percentiles(status,attempts))),flush=True)
    operations=query('modelName=="requests" && specName=="ownerCommand" && attributes.op=="messages.put"')
    messages=query('modelName=="requests" && specName=="message"')
    rows=[r for r in messages if r["input"]["text"].startswith(prefix)]
    observed={r["id"]:r["input"]["text"] for r in rows}
    effects=[r for r in operations if r["key"] in keys]
    assert len(effects)==len(rows)==len(observed)==len(keys)==attempts
    assert {r["key"]:(r["outcome"]["result"]["id"],observed[r["outcome"]["result"]["id"]])
            for r in effects if r["outcome"]["state"]=="complete"}==keys
    print(json.dumps(dict(writer_oracle=len(effects),keys=len(keys),messages=len(rows))),flush=True)


if __name__=="__main__":
    exercise(sys.argv[1],*(int(value) for value in sys.argv[2:]))
