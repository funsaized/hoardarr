"""Installed owner rehearsal inside the networkless milestone3.py harness.
Uses the installed programs, real commands and Swamp queries as independent oracles.
"""
from contextlib import contextmanager
from pathlib import Path
import hashlib
import json
import os
import shlex
import shutil
import socket
import stat
import subprocess as sp
import sys
import time
import uuid

from durable import root, repo, Take, ESC, RIGHT, DOWN, query

program=repo/"bin/hoardarr-terminal"
cli=repo/"bin/hoardarr"
END=ESC+"[F"
UP=ESC+"[A"

def data(call):
    return json.loads(sp.check_output(call,cwd=repo,text=True))

def report(label="requests",workflow=False):
    key="workflow" if workflow else "method"
    r=data(["swamp","report","get","@swamp/"+key+"-summary","--workflow" if workflow else "--model",label,"--json"])
    print("Report",key,label,json.dumps(r["json"],ensure_ascii=False)[:1100],flush=True)
    return r["json"]

@contextmanager
def running(reader,enable=True):
    flags=["--paged"] if reader=="paged" else ["--reader",str(reader)]
    argv=[program,"--runtime",root,"--serve",*flags]
    p=sp.Popen(argv+(["--enable"] if enable else []),cwd=repo,stdout=sp.PIPE)
    try:
        assert p.stdout.readline().startswith(b"Ready")
        for path in ("read.sock","command.sock"):
            st=Path(path).lstat()
            assert stat.S_ISSOCK(st.st_mode) and st.st_uid==os.getuid() and not (st.st_mode&0o077)
        result=sp.run(argv,cwd=repo,capture_output=True,timeout=10)
        assert result.returncode!=0 and b"already in use" in result.stderr
        yield p
    finally:
        if p.poll() is None:p.terminate()
        assert p.wait(120)==0

def connect(path):
    connection=socket.socket(socket.AF_UNIX)
    connection.settimeout(120)
    connection.connect(path)
    return connection

def packet(body):return json.dumps(body,ensure_ascii=False,separators=(',',':')).encode()+b'\n'

def cmd(op,params=None,**stamp):
    with connect("command.sock") as conn:
        conn.sendall(packet(dict(v=2,op=op,input=params or {},**stamp)))
        return json.loads(conn.makefile("rb").readline(1048577))

def page(view="library",offset=0,limit=20):
    with connect("read.sock") as conn:
        f=conn.makefile("rb")
        conn.sendall(packet(dict(v=2,op="subscribe")))
        first=json.loads(f.readline())
        conn.sendall(packet(dict(v=2,op="read",queryId=str(uuid.uuid4()),consistency="strict",
            query=dict(view=view,q='',sort='delivery',offset=offset,limit=limit))))
        while True:
            r=json.loads(f.readline())
            assert r["kind"]!="unavailable",r
            if r["kind"]=="page":
                assert r["freshness"]=="current"
                stamp={k:first[k] for k in ("installation","generation")}
                stamp.update(revision=r["revision"],key=str(uuid.uuid4()))
                return r,stamp

def write(op,params=None,expected="complete",conflict=False):
    _,stamp=page()
    start=time.monotonic_ns()
    result=cmd(op,params,**stamp)
    elapsed=(time.monotonic_ns()-start)/1e6
    print("Write",op,result.get("key"),result.get("state"),round(elapsed,2),flush=True)
    if result.get("state")!=expected:
        print(str(result)[:800])
        report("media",True) if op=="operations.run" else report()
        raise AssertionError(op)
    lookup=cmd('operations.status',{"key":stamp["key"]})
    assert lookup==result,(op,str(lookup)[:360])
    assert cmd(op,params,**stamp)==result
    if conflict:
        rejected=cmd(op,{**(params or {}),"changed":True},**stamp)
        assert rejected["state"]=="rejected" and rejected["result"]["error"]=="key conflict"
    return result["result"]

def read(op,**params):
    value=cmd(op,params)
    assert "error" not in value,(op,value)
    return value

def seed():
    assert not query("true")
    (repo/"payload/downloads").mkdir(parents=True,exist_ok=True)
    (repo/"payload/library").mkdir(parents=True,exist_ok=True)
    item=dict(tmdbId=3,title="Radio Salt",year=1986,releaseDate="1986-01-01",overview=None,discoveredAt="2026-12-18T18:36:00Z")
    output=json.loads(sp.check_output(["swamp","behavior","run","movie-catalog","ingest","--stdin","--json"],
                        input=json.dumps({"discoveries":[item]}),text=True,cwd=repo))
    assert output["status"]=="succeeded"

def denied(stamp):
    for op in ["history.get","archives.confirm","work.reply","requests.accept","cases.reply","curator.apply"]:
        assert "error" in cmd(op)
    for op,args in [
            ("briefs.save",dict(settings={"acquisition":"automatic"})),
            ("messages.put",dict(text="/brief automatic")),
            ("copies.remove",dict(id=str(uuid.uuid4()))),
            ("operations.resolve",dict(action="pause",target="m-3",revision="b"*40)),
            ("operations.run",dict(command="???"))]:
        assert cmd(op,args,**stamp)["state"]=="rejected",op
    assert "error" in cmd("files.get",dict(subject="../bad"))
    assert "error" in cmd("library.stats",{"range":"forever"})
    with connect("read.sock") as conn:
        conn.sendall(packet(dict(v=2,op="messages.put",input={"text":"must not be saved"},**stamp)))
        try:data=conn.recv(8192)
        except ConnectionResetError:data=b""
        assert not data or b"error" in data or b"unavailable" in data
    assert not query('modelName=="requests" && specName in ["message","ownerCommand"]')
    print("Denied", "read socket, authority, unknown selectors, unreviewed commands")

class Owner(Take):
    def launch(self,name="primary",opts="--motion Skip"):
        self.key(shlex.join([str(program),"--runtime",str(root),"--session",name])+" "+opts+"\r",.06)
        self.cell("Current")
    def cell(self,text,seconds=35):
        self.wait(text,seconds)
        print("Cell",round(time.monotonic(),4),self.vt.w,self.vt.h,text,flush=True)
    def see(self,k,text,seconds=35):
        self.key(k,.19)
        self.cell(text,seconds)
    def select(self,label,text,limit=42):
        for _ in range(limit):
            focus=next((line.strip() for line in self.vt.text().splitlines() if line.strip().startswith("›")),"")
            if label in focus:
                self.see("\r",text)
                return
            # A constrained link can still be showing the previous selection
            # after a local frame. Never race past an action before its echo.
            old=self.vt.text()
            self.key(DOWN,.04)
            deadline=time.monotonic()+2
            while time.monotonic()<deadline and self.vt.text()==old:
                self.pump(.05)
            self.hold(.025)
        raise AssertionError("Missing "+label+"\n"+self.vt.text())
    def commit(self,text="Recorded",resize=False):
        self.cell("[ Back ]")
        self.key(END)
        self.cell("Enter Confirm")
        self.see(RIGHT," Back ")
        if resize:
            self.resize(60,18);self.cell("[ Back ]")
            self.resize(80,24);self.cell("[ Back ]")
            self.key(END);self.key(RIGHT)
        self.see("\r",text,90)
    def leave(self):
        self.key("q")
        self.shell()

def check_terminal(reader):
    with running(reader,False):
        initial,stamp=page()
        assert initial["total"]==1
        assert cmd("capabilities")["effects"]==[]
        assert "error" in cmd("messages.put",{"text":"not sent"},**stamp)
        assert not query('modelName=="requests" && specName in ["message","ownerCommand"]')
    with running(reader):
        _,stamp=page()
        denied(stamp)
        p=Owner("installed.cast","Hoardarr · an installed demo at 80 × 24")
        try:
            p.launch(opts="--motion Still --mouse")
            p.cell("a Ask about Radio Salt")
            for k,text in [("Z","Cursor readings"),("R","Add title"),("N","Title, year"),("U","All deliveries"),
                  ("B","New brief"),("H","Attempts and last success"),("O","Preview plan"),("Y","Wanted"),
                  ("V","Unread arrivals"),("X","Recent deliveries"),("J","Saved proposals"),("D","of 20"),("P","Conversations"),
                  ("T","Taste and preferences"),("W","Change time zone"),("G","Friday permissions"),("L","Limits and outstanding charges")]:
                p.see(k,text)
                p.see(ESC,"Tonight")
            p.see("3","Radio Salt")
            p.see("r","Dated shortlist")
            p.see("/","Search now")
            p.commit(resize=True)
            p.select("Compare releases","2 of 3 sources")
            p.cell("SOUTH")
            p.see(DOWN,"B saves")
            p.see("i","SOUTH")
            p.see(ESC,"2 of 3")
            p.see("\r","Use SOUTH")
            p.commit()
            p.cell("Choice  choose")
            p.leave()
        finally:
            p.close()
        row,=query('name=="release-choice-m-3"')
        assert row["actor"]=="terminal-owner" and row["candidate"]["name"].endswith("-SOUTH.mkv")
        print("Pin",row["candidate"]["infoHash"])
        deliver(row)

def deliver(pin):
    recorded=pin["candidate"]["infoHash"]
    for tick in range(3):
        movie,=query('modelName=="movie-catalog" && specName=="movie" && attributes.tmdbId==3')
        if movie["status"]=="transferred":break
        run=write("operations.run")
        steps=read("runs.history",id=run["runId"])
        assert steps["status"]=="succeeded"
        print("Cycle",tick+1,run["runId"],len(steps["rows"]))
    movie,=query('specName=="movie" && attributes.tmdbId==3')
    assert movie['infoHash']==recorded and movie['attempts']==1 and movie['status']=='transferred'
    closed,=query('name=="release-choice-m-3"')
    assert closed['mode']=='automatic'
    reservations,=query('name=="media-reservations"')
    assert any(x['target']=='m-3' and x['phase']=='complete' for x in reservations['space'])
    actual,=read("files.get",subject="m-3")
    proof,=query('specName=="deliveryReceipt" && attributes.item=="m-3"')
    assert proof["receipt"]["manifestSha256"]==actual["manifest"]==movie["sha256"]
    f,=actual["files"]
    file=repo/"payload/library"/actual["dir"]/f["path"]
    assert file.resolve()==file and file.is_file() and file.stat().st_size==f["bytes"]==63
    assert hashlib.sha256(file.read_bytes()).hexdigest()==f["sha256"]
    assert hashlib.sha256((f["sha256"]+"  "+f["path"]+"\n").encode()).hexdigest()==movie["sha256"]
    print("Verified",recorded,f["bytes"],f["sha256"],movie["sha256"],flush=True)
    return actual

if __name__=="__main__":
    seed()
    check_terminal(sys.argv[1])
