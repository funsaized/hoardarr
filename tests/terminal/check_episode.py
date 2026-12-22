"""Replay raw PTY output independently of the renderer, socket and Swamp."""
import hashlib
import json
from pathlib import Path
import sys
from take import Terminal

if not __debug__:
    raise RuntimeError("Assertions required")


def check(path, proof):
    payload=b"Hoardarr fixture: harmless text, not an actual media download.\n"
    digest=hashlib.sha256(payload).hexdigest()
    filename="Hoardarr Fixture Series - S01E02 - Fixture 1-2.mkv"
    assert proof["bytes"]==len(payload) and proof["sha256"]==digest
    assert proof["manifest"]==hashlib.sha256((digest+"  "+filename+"\n").encode()).hexdigest()
    assert proof["cli"]==proof["adapter"]=="fulfilled" and proof["subject"]=="e-102"
    assert proof["targets"]==proof["attempts"]==proof["adds"]==proof["receipts"]==1
    screen=Terminal()
    events={}
    elapsed=0
    checks=[
        ("launch",["demo $"]),
        ("first",["first/connect"]),
        ("opening",["██","Demo"]),
        ("ask",["Get Fixture S01E02","Enter Review"]),
        ("years",["2004","2026","Two series"]),
        ("review",["Review   Hoardarr Fixture Series (2026)","S01E02 only","[ Back ]"]),
        ("affirmative",["[ Get once ]"]),
        ("unconfirmed",["reply unconfirmed"]),
        ("lost",["client_loop: send disconnect"]),
        ("second",["second/connect"]),
        ("lookup",["Checking saved key"]),
        ("accepted",["Accepted",proof["request"],proof["key"]]),
        ("verified",["Verified   e-102","63 bytes",proof["verifiedAt"],proof["request"],
                     proof["key"],proof["sha256"],proof["manifest"],"S01E02"]),
        ("restored",[" icanon "," echo ","\ndemo $"]),
    ]
    sizes=[]
    with path.open() as f:
        header=json.loads(next(f))
        assert header["version"]==3 and (header["term"]["cols"],header["term"]["rows"])==(80,24)
        for i,line in enumerate(f,1):
            delay,kind,data=json.loads(line)
            elapsed+=delay
            if kind=="r":
                screen.resize(*map(int,data.split("x")))
                sizes.append(data)
                continue
            assert kind=="o"
            screen.feed(data.encode())
            visible=screen.text()
            if "lookup" not in events:
                assert "Accepted" not in visible and proof["request"] not in visible
            if checks and all(v in visible for v in checks[0][1]):
                if checks[0][0]=="verified":
                    expected="Library/TV/HoardarrFixtureSeries(2026)/Season01/"+filename.replace(" ","")
                    assert expected in "".join(visible.split())
                events[checks.pop(0)[0]]=i
    assert sizes==["100x28","80x24"]
    assert not checks,checks
    return dict(frames=events,seconds=round(elapsed,4),sha256=hashlib.sha256(path.read_bytes()).hexdigest())


if __name__=="__main__":
    path=Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).with_name("milestone3.cast")
    if len(sys.argv)>2:
        result=check(path,json.loads(Path(sys.argv[2]).read_text().splitlines()[-1]))
    else:
        evidence=json.loads(path.with_suffix(".json").read_text())
        result=check(path,evidence["episode"])
        assert result==evidence["recording"]
        first=evidence["first"]
        assert check(path.with_name("milestone3-first.cast"),first["episode"])==first["recording"]
    print(json.dumps(result))
