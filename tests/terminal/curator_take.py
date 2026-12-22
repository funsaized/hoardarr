"""Real SSH, PTYs and behavior methods. The synthetic reader and resource store are doubles."""
import json, subprocess as sp, sys, os, hashlib, socket
from shared import Library, Take, ROOT, DOWN, ESC, clock
from take import RIGHT
from pathlib import Path
HERE=ROOT/"tests/terminal"
assert {n for _,n in socket.if_nameindex()} <= {"lo"}
out=Path(sys.argv[1]).resolve()
out.mkdir(mode=0o700)
reserved=sys.argv[2:]==["--reserved-cut"]
with Library(5000,notices=True,prefix="terminal-qa-") as lib:
    root=lib.root
    os.chdir(root)
    from episode_take import ssh
    from durable import stop
    rows=json.loads(Path("seed").read_text())
    for i,title,year in [(4000,"Cold Salt",2000),(4001,"The Snow Line",2019),(4002,"Radio Salt",1986),(4003,"The Visitor",1978),(4005,"Amber",1988),(4006,"Midnight",1998)]:
        assert rows[i-1][1]["tmdbId"]==i
        rows[i-1][1].update(title=title,year=year)
    for n in range(40):rows[4100+n][1].update(title="Night Train "+str(n+1),year=1980+n)
    Path("seed").write_text(json.dumps(rows))
    Path("installation").write_text("40000000-0000-4000-8000-000000000001")
    Path("control").mkdir()
    deno=["deno","run","--cached-only","--frozen","--config",ROOT/"deno.json","-A",HERE/"curator_engine.ts"]
    sp.run(deno+["init"],check=True)
    def broker():
        proc=sp.Popen([sys.executable,"-c","import asyncio,command_broker;asyncio.run(command_broker.serve('enabled',simulation=True))"],
            env=dict(os.environ,PYTHONPATH=str(HERE)),stdout=sp.PIPE)
        assert proc.stdout.readline().startswith(b"Ready")
        return proc
    lib.start()
    writer=broker()
    p=Take(out/"curator.cast","Personal curator · synthetic method harness")
    def press(k,expected):
        p.key(k)
        p.wait(expected,6)
    def confirm(label):
        press("\r","[ Back ]")
        press(RIGHT,"[ "+label+" ]")
        press("\r","SOUTH locked" if "SOUTH" in label else "accepted")
    def find(q,title):
        p.key("/"+q,.6)
        press("\r","EXPLORE")
        p.wait(title)
        p.wait("Current")
    def snapshot():
        return json.loads(Path("simulation.json").read_text())
    try:
        p.key(lib.launch("owner","--motion Skip --commands --mouse")+"\r")
        p.wait("Current",10)
        find("snow","The Snow Line")
        press("+","Taste r0")
        confirm("+ The Snow Line")
        p.key(ESC)
        find("salt","Radio Salt")
        p.key(DOWN)
        p.key(" ")
        p.key("\r")
        press("aDraft + : / salt","Draft + : / salt")
        # A real Pi parser with a scripted child. Its private output cannot edit the PTY.
        tokens=sp.Popen([sys.executable,HERE.parent/"pi_stream_test.py"],stdout=sp.PIPE,stderr=sp.PIPE)
        lib.sample(86)
        lib.update(lateSalt=True,burst=1,notify=False)
        p.resize(120,36)
        p.hold(2)
        print(p.vt.text(),flush=True)
        assert tokens.wait(5)==0
        assert any("›" in row and "Radio Salt" in row for row in p.vt.text().splitlines())
        p.wait("A Better Salt")
        p.wait("Radio Salt")
        p.wait("Draft + : / salt")
        p.key(ESC)
        p.key(ESC)
        p.key("fCold")
        p.key("\r")
        press("g","Show marks")
        p.key(DOWN)
        press("\r","Radio Salt")
        p.key("x")
        p.resize(80,24)
        press("a","Draft + : / salt")
        p.key("\x15")
        p.key(ESC)
        p.key("q")
        p.shell()
        ssh(p,root/"first","Personal curator")
        p.key(ESC)
        find("snow","The Snow Line")
        press("asomething weirder, under 90 minutes","something weirder")
        press("\r","This search only")
        press("\r","EXPLORE · Mystery")
        p.wait("The Visitor")
        for title in ["Radio Salt","The Visitor"]:
            for step in range(10):
                if any("›" in row and title in row for row in p.vt.text().splitlines()): break
                p.key(DOWN)
            else: raise AssertionError(title)
            p.key(" ")
        press("a","2 marked")
        p.key("get these, and bring me one surprise like this every Friday")
        press("\r","Saved for review")
        p.wait("The Visitor")
        press("\r","[ Back ]")
        press(" ","[x] Hold for my choice")
        press(RIGHT,"[ Get once")
        # Leave the transport before sending. No request may exist.
        Path("first/disconnect").touch()
        p.shell()
        assert not any(r["spec"]=="request" for r in snapshot()["requests"].values())
        ssh(p,root/"before","Personal curator")
        p.wait("Saved for review")
        p.hold(.7)
        press("\r","[ Back ]")
        press(" ","[x] Hold for my choice")
        press(RIGHT,"[ Get once")
        if reserved:Path("interrupt-reserve").touch()
        Path("lose-reply").touch()
        press("\r","reply unconfirmed")
        until=clock()+12
        if reserved:
            while not Path("pending").exists():
                assert clock()<until
                p.hold(.05)
            assert not any(r["spec"]=="request" for r in snapshot()["requests"].values())
            Path("before/disconnect").touch()
            p.shell()
            Path("detached").touch()
        while not Path("committed").exists():
            assert clock()<until
            p.hold(.1)
        frame=json.loads(Path("command-owner").read_text())
        if not reserved:
            Path("before/disconnect").touch()
            p.shell()
        stop(writer)
        lib.stop()
        lib.start()
        writer=broker()
        before=clock()
        ssh(p,root/"second","Personal curator")
        p.wait("accepted")
        elapsed=round((clock()-before)*1000,2)
        p.wait(frame["key"])
        p.key(ESC)
        press("P","Save Friday suggestion")
        confirm("Save Friday suggestion")
        p.key(ESC)
        for n in (1,2):
            press("L","Review source "+str(n))
            confirm("Review source "+str(n))
            p.key(ESC)
        press("G","Authorize Fridays")
        confirm("Authorize Fridays · held")
        p.key(ESC)
        press("G","Pause Fridays")
        other=Take(out/"owner.cast","Second owner · synthetic method harness")
        try:
            other.key(lib.launch("other","--motion Skip --commands")+"\r")
            other.wait("Current",10)
            other.hold(.6)
            other.key("G")
            other.wait("Pause Fridays")
            other.key("\r")
            other.wait("[ Back ]")
            other.key(RIGHT)
            other.key("\r")
            other.wait("accepted")
            other.key("q")
            other.shell()
        finally:
            other.close()
        press("\r","[ Back ]")
        press(RIGHT,"[ Pause Fridays ]")
        press("\r","rejected")
        p.wait("Was · Friday · held r1")
        p.wait("Now · Friday · paused r2")
        p.key(ESC)
        press("G","paused r2")
        p.key(ESC)
        press("D","19 current")
        p.key(ESC+"[6~")
        p.key(ESC+"[6~")
        press("\t","Keep for Monday")
        confirm("Keep for Monday")
        p.key(ESC)
        find("radio salt","Radio Salt")
        press("r","Dated shortlist")
        p.hold(.4)
        press("/","Coast timed out")
        press(DOWN,"B saves")
        confirm("Use SOUTH once")
        with sp.Popen(deno+["deliver"],stdin=sp.PIPE,stdout=sp.PIPE) as worker:
            until=clock()+12
            while not Path("added").exists():
                assert clock()<until and worker.poll() is None
                p.hold(.05)
            Path("second/disconnect").touch()
            p.shell()
            worker.communicate(b"1",timeout=10)
            assert worker.returncode==0
        p.key("clear\r")
        p.shell()
        assert "SOUTH locked" not in p.vt.text()
        ssh(p,root/"after","SOUTH locked")
        p.hold(.6)
        db=snapshot()
        def records(model,spec):
            return [x["attributes"] for x in db[model].values() if x["spec"]==spec]
        req,=records("requests","request")
        rec,=records("pipeline","deliveryReceipt")
        led,=records("requests","reservation")
        charge,=led["account"]["charges"]
        assert req["id"]==charge["requestId"] and charge["attempt"]==frame["key"]
        target,=req["targets"]
        assert target["tmdbId"]==4002 and req["ingestedAt"]
        assert req["intent"]["media"]["tmdbId"]==4002 and charge["source"]=="direct"
        adds=[r for r in db["fixture"]["operation-add"]["attributes"]["results"] if r["outcome"]=="added"]
        assert len(adds)==1 and adds[0]["key"]==rec["item"]=="m-4002"
        row,=[x for x in records("movie-catalog","movie") if x["tmdbId"]==4002]
        path=Path("control/payload/library/Movies/Radio Salt (1986)/Radio Salt (1986).mkv")
        assert path.resolve().is_relative_to(root) and not path.is_symlink()
        size=path.stat().st_size
        sha=hashlib.sha256(path.read_bytes()).hexdigest()
        manifest=hashlib.sha256((sha+"  "+path.name+"\n").encode()).hexdigest()
        entry,=rec["manifest"]["entries"]
        assert entry["bytes"]==charge["actual"]==row["bytes"]==size and sha==entry["sha256"]
        assert manifest==row["sha256"]==rec["receipt"]["manifestSha256"]
        assert row["attempts"]==1 and row["releaseName"].endswith("-SOUTH.mkv")
        assert led["desk"]["rules"][-1]["status"]=="paused"
        result=dict(cut="reserved" if reserved else "committed",key=frame["key"],request=req["id"],target=charge["target"],attempts=1,adds=1,targets=1,
            restartSSHms=elapsed,receipts=1,bytes=size,sha256=sha,manifest=manifest,
            verifiedAt=rec["receipt"]["verifiedAt"],reserved=charge["reserved"],automatic=0,inlineChanges=True)
        (out/"oracle.json").write_text(json.dumps(result))
        p.key("q")
        p.shell()
        p.key("stty -a | grep -oE ' (icanon|echo) '\r")
        p.shell()
    finally:
        print(p.vt.text(),flush=True)
        stop(writer)
        for path in root.glob("*/connect"):path.with_name("disconnect").touch()
        p.close()
