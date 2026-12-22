"""Automated rehearsal of the study card. Never include these runs in human scores."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
from take import Take, ESC, RIGHT, DOWN


def run(folder, still, packaged=False):
    assert __debug__ and os.getuid() and {n for _,n in socket.if_nameindex()} <= {"lo"}
    name="study-"+secrets.token_hex(10)
    store=Path("/tmp",f"hoardarr-demo-{os.getuid()}",name)
    assert not store.exists()
    folder.mkdir(mode=0o700)
    launcher = "terminal/hoardarr"
    if packaged:
        package=Path("/opt/hoardarr-demo")
        assert package.resolve(strict=True)==package and not os.access(package,os.W_OK)
        assert all(not os.getenv(k) for k in ("HOARDARR_SWAMP","HOARDARR_DENO","SWAMP_CONFIG_DIR"))
        launcher=str(package/"tour")
    command=launcher+" --preset friday --session "+name+(" --motion Still" if still else "")
    p=Take(folder/"study.cast","Study card · automated offline walkthrough")
    def state():
        return json.loads((store/"decisions.json").read_text())
    try:
        p.key(command+"\r",.06)
        p.wait("a Ask about The Snow Line",8)
        if still:
            p.action("theme")
            p.key(DOWN)
            p.key("\r")
        p.key(":")
        p.wait("See sources and selection reasons")
        p.key(ESC)
        p.key("/salt",.55)
        p.wait("1 local match")
        p.key("\t")
        p.wait("Radio Salt")
        p.key("\r")
        p.wait("› Radio Salt▌")
        p.key("\r",.6)
        p.wait("a Ask about Radio Salt")
        p.key("g")
        p.key("\r")
        p.wait("Hold for my choice")
        p.key(" ")
        p.wait("[x] Hold")
        p.key("\r")
        p.wait("no recurrence")
        p.key(RIGHT)
        p.key("\r")
        p.wait("Radio Salt accepted")
        p.key("4")
        p.wait("a Ask about Radio Salt")
        p.key("r",.55)
        p.wait("NORTH")
        p.wait("42 seeders")
        p.key(DOWN)
        p.wait("0.6 GiB smaller")
        p.key("\r")
        p.wait("SOUTH")
        p.key(RIGHT)
        p.key("\r")
        p.wait("SOUTH locked")
        p.wait("100% · Seeding",8)
        assert not state().get("receipt")
        p.wait("verified · v Receipt",10)
        p.key("v")
        p.wait("Manifest SHA-256")
        p.wait("real test bytes")
        p.key(ESC)
        p.key(ESC+"[F")
        p.key(ESC+"[A")
        p.wait("Paper Machines")
        p.action("check transfer")
        p.wait("VPN checked")
        p.action("resume")
        p.wait("384 MiB retained")
        p.key(RIGHT)
        p.key("\r")
        p.wait("Paper Machines resumed")
        p.key("q")
        p.shell()
        p.key(command+" --resume\r",.5)
        p.wait("Demo")
        p.key("4")
        p.key("v")
        p.wait("Manifest SHA-256")
        p.key(ESC)
        p.key("q")
        p.shell()
    finally:
        if p.prompt not in p.vt.text():print(p.vt.text(),flush=True)
        p.close()
    decision=state()
    assert decision["resumed"] and decision["pin"]=="SOUTH"
    assert not decision["plans"] and not decision.get("rule")
    receipt=decision["receipt"]
    path="Movies/Radio Salt (1986)/Radio Salt (1986).mkv"
    assert receipt["path"]==path
    data=(store/path).read_bytes()
    assert data==b"Hoardarr Demo\nRadio Salt (1986)\nSynthetic test bytes only.\n"
    digest=hashlib.sha256(data).hexdigest()
    assert receipt["sha"]==digest and receipt["bytes"]==len(data)
    value=json.dumps([path,len(data),digest],separators=(",",":"))
    assert receipt["manifest"]==hashlib.sha256(value.encode()).hexdigest()
    print(json.dumps(dict(automated=True,packaged=packaged,still=still,pin=decision["pin"],
          resumed=decision["resumed"],receipt=receipt)),flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder",type=Path)
    parser.add_argument("--packaged",action="store_true")
    options=parser.parse_args()
    for mode in ("normal","still"):
        run(options.folder/mode,mode=="still",options.packaged)
