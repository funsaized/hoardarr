"""Run inside the isolated disposable command fixture only."""
import json
import math
import os
from pathlib import Path
import socket
import subprocess as sp
import sys
import uuid
from take import ROOT, Take, clock, ESC, DOWN, RIGHT

HERE = Path(__file__).resolve().parent
root = Path.cwd()
repo = root / "control"
assert root.parent == Path("/tmp") and root.name.startswith("terminal-qa-")
assert {n for _, n in socket.if_nameindex()} <= {"lo"} and os.getuid()
deno = ["deno","run","--cached-only","--frozen","--config",ROOT/"deno.json","-A"]


def start(reader):
    for file in ("installation","identity"):
        if not Path(file).exists():
            Path(file).write_text(str(uuid.uuid4()))
    p = sp.Popen(deno+[HERE/"command_reader.ts",reader],stdout=sp.PIPE)
    assert p.stdout.readline().startswith(b"Ready")
    return p


def broker(enabled=True):
    p=sp.Popen([sys.executable,HERE/"command_broker.py"]+(["--enable"] if enabled else []),stdout=sp.PIPE)
    assert p.stdout.readline().startswith(b"Ready")
    return p


def stop(*processes):
    for p in processes:
        p.terminate()
        p.wait(5)


def query(where, select="content"):
    data=json.loads(sp.check_output(["swamp","data","query",where,"--select",select,"--limit","1000","--json"],cwd=repo))
    assert not data["limited"]
    return data["results"]


def call(frame, path="command.sock"):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(60)
        sock.connect(path)
        sock.sendall(json.dumps(frame).encode()+b"\n")
        return json.loads(sock.makefile("rb").readline(1048576))


def launch(p,name="owner",options=""):
    p.key(f"terminal/hoardarr --socket {root}/read.sock --session {name} --commands --motion Skip {options}\r",.03)
    p.wait("Current",60)


def choose(p,first=True,year=2026):
    if first:
        p.key("a",.04)
        p.key("Get Fixture S01E02",.04)
    p.key("\r",0)
    p.wait("Two series",30)
    p.hold(.8)
    assert "2004" in p.vt.text() and "2026" in p.vt.text()
    if year==2026:
        p.key(DOWN,.05)
    for _ in range(5):
        p.wait("Current",25)
        p.hold(.2)
        if "Current" in p.vt.text():
            p.key("\r",.17)
            if "[ Back ]" in p.vt.text():
                break
    p.wait("[ Back ]")
    assert f"({year})" in p.vt.text()
    # A write fence clears affirmative focus. Wait for a new Current page.
    for _ in range(4):
        p.wait("Current",25)
        p.key(RIGHT,.14)
        if "[ Get once ]" in p.vt.text():
            return
    raise AssertionError(p.vt.text())


def perf(size,count):
    p=Take()
    times=[]
    ids=[]
    try:
        launch(p,"intake"+uuid.uuid4().hex)
        for i in range(count):
            choose(p,i==0,2004)
            start=clock()
            p.key("\r",0)
            p.hold(.04)
            if "Year   Enter" in p.vt.text():
                raise AssertionError("Confirmation lost focus")
            p.wait("Accepted",30)
            ms=round((clock()-start)*1000,3)
            screen=p.vt.text()
            rid=screen.split("Request r-")[1][:64]
            assert len(rid)==64 and rid not in ids and "Key " in screen
            ids.append(rid)
            times.append(ms)
            print(i+1,ms,flush=True)
            p.key(ESC,.05)
            p.hold(.3)
            p.wait("Current",25)
        p.key(ESC)
        p.key("q")
        p.shell()
        matches=query('modelName=="requests" && specName=="request" && attributes.text=="Get Fixture S01E02"')
        matches=[r for r in matches if r["id"][2:] in ids]
        assert {r["id"][2:] for r in matches}==set(ids) and len(matches)==count
        assert all(r["intent"]["media"]["tmdbId"]==5 and r["targets"] is None for r in matches)
    finally:
        out=dict(size=size,completed=len(times),requested=count,samples=times,
                 percentiles={str(k):sorted(times)[math.ceil(k*count/100)-1] if len(times)>=math.ceil(k*count/100) else "Infinity" for k in (50,95,99,100)})
        print(json.dumps(out),flush=True)
        p.close()


if __name__=="__main__":
    service=start(sys.argv[1])
    writer=broker()
    try:
        perf(int(sys.argv[2]),int(sys.argv[3]))
    finally:
        stop(service,writer)
