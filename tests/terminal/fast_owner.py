"""Run late results and lost-acknowledgement tests on a real isolated 5,000-title Swamp demo.

Additional overlay, separate from the performance census. The encrypted peer
accepts a fixed fixture username on its inherited descriptor, never a listener.
"""
import json
import os
from pathlib import Path
import socket
import stat
import time
import threading
import sys
import hashlib
from contextlib import contextmanager

from durable import deno, HERE, root, repo, sp, query
from installed import Owner, cmd, connect, read, write, page, running, END, ESC, DOWN, RIGHT
from episode_take import ssh

name="Radio Salt"
target="m-4002"
draft="Draft + : / salt 夜"
msg="msg-"+"a"*64

def change(phase):
    return sp.Popen(deno+[HERE/"late_titles.ts",phase])

def seed():
    for path in (repo/"payload/downloads",repo/"payload/library"):
        path.mkdir(exist_ok=True,parents=True)
    assert change("seed").wait()==0
    (root/"seeded").write_text("5000")

def current(p):
    p.cell("Current",60)
    p.hold(.2)

def search(p,query,expected):
    p.key("/"+query,.65)
    p.see("\r","EXPLORE")
    p.cell(expected)
    current(p)

def feed():
    with connect("chat.sock") as channel:
        for i in range(100):
            body=dict(id=msg,phase="Checking the library",text=f"Test reply {i}",done=False)
            channel.sendall((json.dumps(body)+"\n").encode())
            time.sleep(.04)

def stable(p):
    assert "Radio Salt" in p.vt.text() and draft in p.vt.text()
    assert any(name in r and ("✓" in r or "›" in r) for r in p.vt.text().splitlines()),p.vt.text()
    assert "Test reply" not in p.vt.text()

def arrivals(reader,label):
    p=Owner(label+".cast","Late discovery · one subject, one draft")
    try:
        with running(reader):
            data,_=page()
            print("First",data["total"],list(data["items"][0]),flush=True)
            p.launch("race")
            search(p,"salt",name)
            p.cell("Cold Salt")
            p.key(DOWN)
            p.key(" ")
            p.see("\r","Compare releases")
            p.cell(target)
            p.see("a"+draft,draft)
            p.cell(name)
            print("Draft",p.vt.text(),flush=True)
            events=threading.Thread(target=feed)
            events.start()
            process=change("burst")
            for w,h in [(120,36),(68,20),(106,34),(80,24)]*5:
                p.resize(w,h)
                p.hold(.16)
            events.join()
            while process.poll() is None:
                p.hold(.1)
            assert process.returncode==0
            assert read("messages.progress",id=msg)["event"]["text"]=="Test reply 99"
            p.cell(draft)
            p.cell(name)
            p.key(ESC)
            p.key(ESC)
            p.cell("A Better Salt",60)
            p.cell(name)
            assert any(name in r and "✓" in r and "›" in r for r in p.vt.text().splitlines()),p.vt.text()
            p.key("fCold")
            p.key("\r")
            p.see("g","Show marks")
            p.key(DOWN)
            p.see("\r",name)
            p.see("a",draft)
            print("Reopened",p.vt.text(),flush=True)
            stable(p)
            p.key(ESC)
            p.key("x")
            p.key("1")
            search(p,"snow","Snow Line")
            late=change("late")
            while late.poll() is None:p.hold(.1)
            assert late.returncode==0
            p.hold(3)
            current(p)
            p.cell("Snow Line")
            assert not any("Salt" in r for r in p.vt.text().splitlines() if "draft" not in r.lower()),p.vt.text()
            p.leave()
            saved=json.loads(Path("client-race").read_text())
            print("Stored fields",list(saved))
            assert saved["draft"]["value"]==draft and saved["draft"]["ids"]==[target]
            assert saved["draft"]["labels"]==[name]
            assert not query('modelName=="requests" && specName in ["request","message","ownerCommand"]')
            print("5000 titles, 250 changes, 100 reply fragments, late title excluded, saved subject",target)
    finally:
        p.close()

@contextmanager
def delayed():
    server=root/"command.sock"
    upstream=root/"interrupted.sock"
    assert stat.S_ISSOCK(server.lstat().st_mode) and not upstream.exists()
    server.rename(upstream)
    try:
        with socket.socket(socket.AF_UNIX) as gate:
            gate.bind(str(server))
            server.chmod(0o600)
            gate.listen()
            gate.settimeout(15)
            yield gate,upstream
    finally:
        if server.is_socket():server.unlink()
        upstream.rename(server)

def commit(p,folder):
    p.key(END)
    p.cell("Enter Confirm")
    p.see(RIGHT," Back ")
    with delayed() as (gate,upstream):
        p.see("\r","reply unconfirmed")
        wire,_=gate.accept()
        with wire:
            wire.settimeout(10)
            raw=wire.makefile("rb").readline(32769)
            frame=json.loads(raw)
            assert frame["op"]=="copies.request" and frame["input"]=={"subject":target},frame
            assert json.loads(Path("pending-race").read_text())["frame"]==frame
            with connect(str(upstream)) as remote:
                remote.sendall(raw)
                reply=json.loads(remote.makefile("rb").readline(65536))
                assert reply["state"]=="complete",reply
            assert "Recorded" not in p.vt.text()
            print("Committed",frame["key"],reply["result"],flush=True)
            (folder/"disconnect").touch()
            p.shell()
            return frame,reply


def verify(rid):
    # The three oracles do not read the UI's local session or ledger.
    from episode_take import cli,v1
    requests=query('modelName=="requests" && specName=="request"')
    assert len(requests)==1 and requests[0]["id"]==rid
    member,=requests[0]["targets"]
    assert member["tmdbId"]==4002 and member["title"]==name
    commands=query('specName=="ownerCommand" && attributes.op=="copies.request"')
    assert len(commands)==1 and commands[0]["outcome"]["result"]["id"]==rid
    additions=[r for row in query('name=="operation-add" && version>=0') for r in row["results"]
                if r["outcome"]=="added" and r["key"]==target]
    assert len(additions)==1,additions
    receipts=query('modelName=="pipeline" && specName=="deliveryReceipt" && attributes.item=="m-4002"')
    receipt,=receipts
    file,=v1("control","files.get",subject=target)
    movie,=query('modelName=="movie-catalog" && specName=="movie" && attributes.tmdbId==4002')
    assert movie["attempts"]==1 and movie["status"]=="transferred"
    entry,=receipt["manifest"]["entries"]
    path=repo/"payload/library"/file["dir"]/entry["relativePath"]
    assert path.resolve()==path and path.is_file() and path.is_relative_to(repo/"payload/library")
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    assert digest==file["files"][0]["sha256"]==entry["sha256"]
    aggregate=hashlib.sha256((digest+"  "+entry["relativePath"]+"\n").encode()).hexdigest()
    assert aggregate==movie["sha256"]==receipt["receipt"]["manifestSha256"]==file["manifest"]
    direct=cli("control","request","status","--id",rid)
    adapter=cli("control","library","adapter-call",frame={"version":1,"op":"requests.get","input":{"id":rid}})
    for reply in [direct,adapter]:
        request,=reply["requests"]
        assert request["id"]==rid and request["status"]=="fulfilled"
        assert request["delivered"]==request["total"]==1 and request["items"][0]["key"]==target
    print(json.dumps(dict(subject=target,requests=1,targets=1,adds=1,debit=0,
         receipts=1,sha256=digest,manifest=aggregate,bytes=path.stat().st_size)),flush=True)

def delivery(reader,label):
    p=Owner(label+".cast","SSH reattachment after a committed request · same subject")
    try:
        with running(reader),connect("read.sock") as slow:
            slow.sendall(b'{"v":2,"op":"subscribe"}\n')
            folder=root/(label+"first")
            ssh(p,folder,"Current","owner")
            p.hold(.5)
            p.key("1")
            search(p,"radio salt",name)
            p.see("g","Compare releases")
            p.hold(.25)
            p.cell(target)
            p.see(DOWN,"›  Get missing copies")
            p.see("\r","Request copy")
            frame,reply=commit(p,folder)
        # Restart the whole service and resolve the saved key in a fresh SSH PTY.
        with running(reader):
            start=time.monotonic()
            ssh(p,root/(label+"second"),"Current","owner")
            p.cell("Recorded",90)
            p.cell(frame["key"])
            print("Reconnected with key",frame["key"],round((time.monotonic()-start)*1000,2),flush=True)
            p.select("Track request","Membership and attempts")
            p.cell(name)
            p.leave()
            old={k:frame[k] for k in ("key","revision","installation","generation")}
            assert cmd(frame["op"],frame["input"],**old)==reply
            assert cmd(frame["op"],dict(subject="m-4001"),**old)["result"]["error"]=="key conflict"
            rid=reply["result"]["id"]
            finish(rid)
        verify(rid)
    finally:
        p.close()

def finish(rid):
    for _ in range(4):
        r,=read("requests.get",id=rid)["requests"]
        if r["status"]=="fulfilled":return
        write("operations.run")
    assert read("requests.get",id=rid)["requests"][0]["status"]=="fulfilled"

if __name__=="__main__":
    reader=sys.argv[1]
    if len(sys.argv)==2:
        seed()
        arrivals(reader,"salt")
        from brief_edit import check
        check(reader)
        delivery(reader,"reconnect")
    elif sys.argv[2]=="check":
        with running(reader):
            rid,=query('modelName=="requests" && specName=="request"','attributes.id')
            finish(rid)
        verify(rid)
    else:delivery(reader,sys.argv[2])
