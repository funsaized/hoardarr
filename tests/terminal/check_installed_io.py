"""Verify sealed terminal recordings with a separate libvterm state machine, without a broker."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from take import Terminal


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream,"sha256").hexdigest()


def events(path):
    with path.open() as stream:
        header=json.loads(next(stream))
        assert header["version"]==3 and header["term"]["cols"]==80 and header["term"]["rows"]==24
        vt=Terminal(80,24)
        elapsed=0
        for line in stream:
            delta,kind,value=json.loads(line)
            assert delta>=0 and kind=="o"
            elapsed+=delta
            vt.feed(value.encode())
            yield elapsed,vt.text()


def reported(log,cast):
    assert __debug__
    rows=[]
    for line in log.read_text().splitlines():
        if not line.startswith("{"):continue
        try:
            data=json.loads(line)
        except json.JSONDecodeError:
            continue
        if "recording" in data:
            assert data["recording"]==digest(cast) and data["bytes"]==cast.stat().st_size
        if "trial" in data or "completed" in data or "complete" in data or "writer_oracle" in data:
            rows.append(data)
    return rows


def messages(log,cast):
    *rows,summary,effects=reported(log,cast)
    assert effects==dict(keys=100,writer_oracle=100,messages=100)
    assert summary["complete"]==summary["requested"]==len(rows)==100
    assert [r["trial"] for r in rows]==list(range(1,101)) and len({r["key"] for r in rows})==100
    phase=seen=0
    prefix=None
    for elapsed,screen in events(cast):
        match=re.search(r"Rehearsal ([a-f0-9]{8}) (\d+)\b",screen)
        result=re.search(r"\bKey\s+([a-f0-9-]{36})",screen)
        if match and "Nothing sent." in screen and phase==0:
            prefix=prefix or match[1]
            assert match[1]==prefix and int(match[2])==seen
            phase=1
        if phase in (1,2) and "Enter Confirm" in screen:
            assert match and match[1]==prefix and int(match[2])==seen and "No model call" in screen
            if "[ Back ]" in screen:phase=2
            if "[ Save message ]" in screen:
                assert phase==2
                phase=3
        if phase in (3,4) and "Saving · reply unconfirmed" in screen:
            assert result and result[1]==rows[seen]["key"]
            phase=4
        if "Read conversation" in screen and "messages.put · complete" in screen:
            if phase==5:continue
            assert phase==4 and "Recorded" in screen
            assert result and result[1]==rows[seen]["key"]
            seen+=1
            phase=5
        elif phase==5 and "Ask about" in screen:
            phase=0
    assert seen==100 and phase==0 and "demo $" in screen,(seen,phase)
    return dict(status="PASS",messages=seen,reviewed=seen,confirmed=seen,held_until_reply=seen,
                first=rows[0]["key"],last=rows[-1]["key"],seconds=round(elapsed,2))


def daemon(log,cast):
    *rows,summary=reported(log,cast)
    observed=[]
    last=None
    for elapsed,screen in events(cast):
        match=re.search(r" (\d+)% ",screen.splitlines()[0])
        if not match:continue
        current=int(match[1])
        if current!=last:
            observed.append(current)
            last=current
    assert summary["completed"]==summary["requested"]==len(rows)
    assert [r["trial"] for r in rows]==list(range(1,len(rows)+1))
    assert observed==[r["pct"] for r in rows]==[51+i%40 for i in range(len(rows))]
    assert "demo $" in screen
    return dict(status="PASS",changes=len(rows),seconds=round(elapsed,2))


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log",type=Path)
    parser.add_argument("cast",type=Path)
    parser.add_argument("--daemon",action="store_true")
    args=parser.parse_args()
    data=(daemon if args.daemon else messages)(args.log,args.cast)
    print(json.dumps(dict(data,log=digest(args.log),recording=digest(args.cast))))
