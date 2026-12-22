"""Decode a complete owner_take recording without calling the renderer or projections."""
import argparse
import hashlib
import json
from pathlib import Path
import time
from take import Terminal


def sha(blob):
    return hashlib.sha256(blob).hexdigest()


def check(folder, realtime=False):
    proof=[json.loads(line) for line in (folder/"run.log").read_text().splitlines()
           if line.startswith(('{"resizes":','{"receipt":'))]
    command, outcome=proof
    assert command["mode"] in ("tour","still")
    key=command["key"]
    chosen=command["effect"]
    assert chosen["key"]==key and chosen["op"]=="release.pin" and chosen["state"]=="complete"
    assert chosen["actor"]=="terminal-owner" and chosen["subject"]=="m-3"
    assert chosen["result"]["target"]=="m-3" and chosen["result"]["mode"]=="choose"
    assert outcome["adds"]==["m-3"] and outcome["unread"]==outcome["commands"]==1
    receipt=outcome["receipt"]
    payload=b"Hoardarr fixture: harmless text, not an actual media download.\n"
    file="Radio Salt (1986).mkv"
    checksum=sha(payload)
    manifest=sha((checksum+"  "+file+"\n").encode())
    assert receipt["manifest"]==manifest and receipt["dir"]=="Movies/Radio Salt (1986)"
    assert receipt["files"]==[dict(path=file,bytes=len(payload),sha256=checksum)]
    path=folder/"tour.cast"
    rows=path.read_text().splitlines()
    header=json.loads(rows[0])
    assert header["version"]==3 and header["term"]==dict(cols=80,rows=24,type="xterm-256color")
    vt=Terminal()
    stages=[
      ("launch",["demo $","begin/connect"]),
      ("tonight",["Tonight","a Ask about Radio Salt","Current"]),
      ("actions",["Actions / Tonight"]),
      *(([("light",["Contrast  light"])] if command["mode"]=="still" else [])),
      ("found",["EXPLORE","Radio Salt"]),
      ("shortlist",["Dated shortlist","Radio Salt"]),
      ("pick",["NORTH","Agent pick","SOUTH","B saves 0.6 GiB","Coast timed out","2 of 3"]),
      ("armed",["[ Use SOUTH once ]"]),
      ("narrow",["[ Back ]","Use SOUTH"]),
      ("wide",["[ Back ]","Use SOUTH"]),
      ("returned",["[ Back ]","Use SOUTH"]),
      ("reviewed",["[ Use SOUTH once ]"]),
      ("pending",["reply unconfirmed",key]),
      ("disconnected",["demo $","resume/connect"]),
      ("reconciled",["Recorded",key,"Choice  choose",chosen["result"]["confirmed"],"m-3"]),
      ("linked",["All receipts and files","Radio Salt"]),
      ("verified",["receipt:m-3@"+receipt["verifiedAt"],"File receipt",file,receipt["dir"],
                   "63 bytes", "Mark this receipt seen", "Manifest SHA-256"]),
      ("shell",[" icanon "," echo ","demo $"]),
    ]
    sizes=[]
    times={}
    elapsed=0
    first=time.monotonic()
    for index,line in enumerate(rows[1:],1):
        delay,kind,data=json.loads(line)
        assert delay>=0
        elapsed+=delay
        if realtime:
            time.sleep(max(0,first+elapsed-time.monotonic()))
        if kind=="r":
            sizes.append("resize "+data)
            vt.resize(*map(int,data.split("x")))
            continue
        assert kind=="o"
        vt.feed(data.encode())
        visible=vt.text()
        if not stages:continue
        step,expected=stages[0]
        if not all(text in visible for text in expected):continue
        if step in ("narrow","wide","returned"):
            assert (vt.w,vt.h)==dict(narrow=(60,18),wide=(120,36),returned=(80,24))[step]
        if step=="verified":
            joined="".join(visible.split())
            assert manifest in joined and checksum in joined
        times[step]=dict(frame=index,seconds=round(elapsed,4))
        stages.pop(0)
    assert not stages,stages[:1]
    assert sizes==command["resizes"]==["resize 60x18","resize 120x36","resize 80x24"]
    links={}
    for part in ("begin","resume"):
        wire=[json.loads(r) for r in (folder/(part+"-wire.jsonl")).read_text().splitlines()]
        assert all(n>0 and way in ("up","down") for _,way,n in wire)
        links[part]={way:sum(n for _,d,n in wire if d==way) for way in ("up","down")}
        assert all(links[part].values())
    return dict(sha256=sha(path.read_bytes()),duration=round(elapsed,3),mode=command["mode"],
                frames=times,key=key,receipt=checksum,wire_bytes=links,realtime=realtime)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder",type=Path)
    parser.add_argument("--realtime",action="store_true")
    options=parser.parse_args()
    assert __debug__
    print(json.dumps(check(options.folder,options.realtime)))
