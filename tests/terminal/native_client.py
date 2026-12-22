"""Check the real native installer entry point and shell restoration over a DevVM SSH PTY."""
import argparse
from pathlib import Path
import shlex
import subprocess as sp
from take import Take
from native_rehearsal import ROOT,machine

def client(vm, name, path, legacy=False):
    fence=(ROOT/"tests/terminal/native_fence.sh").read_text().split('case "$1"')[0]
    vm.shell("bash -c "+shlex.quote(fence+"\nassert_identity\n"),stdin=sp.DEVNULL)
    membership=(ROOT/"tests/terminal/installed.py").read_text()
    controls="def connect("+membership.split("def connect(")[1].split("def write(")[0]
    vm.shell("""cd /run/hoardarr-terminal && python3 - <<'PY'
import socket,json,uuid
from pathlib import Path
"""+controls+"legacy="+repr(legacy)+"\n"+"""
cap=cmd("capabilities")
assert cap["effects"]==[] and cap["reader"]=="companion"
page1,stamp=page()
print("Page",page1["total"],[x["key"] for x in page1["items"]])
assert set(r["key"] for r in page1["items"])=={"m-99123001","m-99123002"}
assert cmd("messages.put",{"text":"Cannot accept"},**stamp)["error"]=="unauthorized"
assert "error" in cmd("work.claim")
if legacy:
    assert not any(Path("/run/hoardarr-board").glob("*.sock"))
    root=Path(json.loads(Path("/etc/hoardarr/instance.json").read_text())["projectRoot"])
    path=root/"state/maintenance/board-history.json"
    original=path.read_bytes()
    history=json.loads(original)["history"]
    assert [r["status"] for r in history]==["Running","Succeeded"]
    projected=cmd("operations.list")
    assert projected["total"]==2,projected.get("error")
    for old,row in zip(history,projected["rows"],strict=True):
        status="Check original operation" if old["status"]=="Running" else old["status"]
        assert row==dict(old,status=status,actor="board")
        for field in ("commandKey","id"):
            key=old[field]
            check=cmd("operations.status",dict(key=key))
            assert check==dict(key=key,state="historical",result=row),check.get("error")
    filtered=cmd("operations.list",dict(subject="m-99123001"))
    assert filtered["rows"]==projected["rows"][:1]
    assert path.read_bytes()==original
    stats=cmd("library.stats",dict(range="24h",summary=True))
    assert stats.get("bytes")==1201 and stats["activeMs"]==3000,list(stats)
    print("Old journal, 4 lookups by key and ID, 1 unresolved operation, 1201 measured bytes")
PY""",stdin=sp.DEVNULL)
    ssh=vm.connect()
    assert ssh[1]=="-T" and name.isalnum()
    ssh[1]="-tt"
    ssh+=["lima-"+vm.name,"exec env PS1='guest $ ' HISTFILE=/dev/null LANG=C.UTF-8 bash --noprofile --norc -i"]
    p=Take(path,"Native installation over SSH · shadow mode",shell=(ssh,dict(vm.vm,TERM="xterm-256color")))
    try:
        for i in range(2):
            p.key("hoardarr-terminal --session "+name+(" --motion Skip" if i else "")+"\r",.05)
            p.wait("Current",15)
            p.hold(.2)
            if not i:
                p.wait("a Ask about Synthetic Delta",15)
                if legacy:
                    p.key("O")
                    p.wait("Command journal · 2 operations",60)
                    p.wait("Check original operation",10)
                    p.key("\x1b")
                    p.wait("a Ask about Synthetic Delta",10)
                p.key("3")
            p.wait("Synthetic Delta",15)
            print("Library",p.bytes,flush=True)
            p.key("q")
            p.shell()
    finally:p.close()

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("work",type=Path)
    parser.add_argument("id")
    parser.add_argument("name")
    parser.add_argument("out",type=Path)
    parser.add_argument("--legacy",action="store_true")
    a=parser.parse_args()
    a.work=a.work.resolve()
    assert __debug__
    client(machine(a).verify(),a.name,a.out,a.legacy)
