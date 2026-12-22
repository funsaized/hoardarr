"""Disconnect the installed PTY at real intake boundaries on a synthetic, offline installation."""
import json
import os
from pathlib import Path
import socket
import stat
import sys
import time
import uuid

from installed import (Owner, END, ESC, RIGHT, query, cmd, page, read, report, repo, running,
    seed, write, root, sp, connect)
from check_mapping import digest


def cut(p, stage):
    # Temporarily place the PTY's end of the command wire under the driver's
    # control. No simulated replies. Read subscriptions stay on the real socket.
    server=root/"command.sock"
    upstream=root/"interrupted.sock"
    assert stat.S_ISSOCK(server.lstat().st_mode) and not upstream.exists()
    server.rename(upstream)
    try:
        with socket.socket(socket.AF_UNIX) as gate:
            gate.bind(str(server))
            server.chmod(0o600)
            gate.listen()
            gate.settimeout(12)
            p.key(END)
            p.cell("Enter Confirm")
            p.see(RIGHT," Back ")
            p.see("\r","reply unconfirmed")
            wire,_=gate.accept()
            with wire:
                wire.settimeout(15)
                raw=wire.makefile("rb").readline(32769)
                frame=json.loads(raw)
                assert frame["op"]=="titles.request" and "recovery" not in frame
                pending=json.loads(Path("pending-"+stage).read_text())
                assert pending["frame"]==frame
                if stage=="commit":
                    with connect(str(upstream)) as remote:
                        remote.sendall(raw)
                        reply=json.loads(remote.makefile("rb").readline(65536))
                        assert reply["state"]=="complete",reply
                if stage=="reserve":
                    stamp={k:frame[k] for k in ("installation","generation","key","revision","op")}
                    stamp.update(digest=digest(frame),actor="terminal-owner",uid=os.getuid(),
                        nonce=str(uuid.uuid4()),subject=frame["input"]["resolutionId"])
                    saved=sp.run(["swamp","behavior","run","requests","recordOwner","--json","--stdin"],
                           input=json.dumps(stamp),text=True,capture_output=True,cwd=repo)
                    if saved.returncode or json.loads(saved.stdout)["status"]!="succeeded":
                        report();raise AssertionError("Reservation not recorded")
                # Closing the controlling PTY is a hangup, not an orderly quit.
                p.log.close()
                os.close(p.fd)
                os.waitpid(p.pid,0)
                p.fd=None
                print("Cut",stage,frame["key"],flush=True)
                return frame
    finally:
        if server.is_socket():server.unlink()
        upstream.rename(server)


def send(reader,stage):
    with running(reader):
        p=Owner("send-"+stage+".cast","Reviewed intake and disconnected wire · "+stage)
        try:
            p.launch(stage)
            p.see("N","Title, year or episode")
            p.see("Hoardarr Fixture Series S01E02","S01E02▌")
            p.see("\r","Find episode")
            p.see("\r","Resolve series")
            p.commit("compare before requesting")
            p.see("\r","Compare identity")
            p.see("\r","Get episodes")
            return cut(p,stage)
        finally:
            if p.fd is not None:p.close()


def reopen(reader,stage,frame):
    with running(reader):
        count=len(query('modelName=="requests"&&specName=="request"'))
        key=frame["key"]
        prior=read("operations.status",key=key)
        assert prior["state"]==dict(before="unknown",withdraw="unknown",reserve="reserved",commit="complete")[stage],prior
        if prior["state"]=="unknown":assert prior["result"]["notRecorded"]
        p=Owner("reopen-"+stage+".cast","Reconcile installed key · "+stage)
        try:
            p.launch(stage)
            if stage=="withdraw":
                p.select("Withdraw if not started","Close this key")
                p.commit("Withdrawn before intake")
            elif stage!="commit":
                p.cell("Review the same key")
                p.select("Review the same key","Finish same command")
                p.commit()
            if stage!="withdraw":
                p.select("Track request","Membership and attempts")
                p.see(ESC,"Recorded")
            p.leave()
        finally:p.close()
        status=read("operations.status",key=key)
        if status["state"] not in ("complete","rejected"):
            report();raise AssertionError(status)
        repeated=cmd(frame["op"],frame["input"],**{k:frame[k] for k in ("key","installation","generation","revision")})
        assert repeated==status
        assert len(query('modelName=="requests"&&specName=="request"'))==count+int(stage in ("before","reserve"))
        _,stamp=page()
        stamp["key"]=key
        conflict=cmd(frame["op"],dict(frame["input"],text="Other command"),**stamp)
        assert conflict["state"]=="rejected" and conflict["result"]["error"]=="key conflict"
        assert json.loads(Path("pending-"+stage).read_text())["last"]==key
        assert status["state"]==("rejected" if stage=="withdraw" else "complete")
        print("Reconciled",stage,key,status["state"],flush=True)
        if stage!="withdraw":return status["result"]["requestId"]


def check(reader):
    seed()
    ids=set()
    for stage in ("commit","before","reserve","withdraw"):
        frame=send(reader,stage)
        rid=reopen(reader,stage,frame)
        if rid:ids.add(rid)
    assert len(ids)==3
    with running(reader):
        for _ in range(3):
            write("operations.run")
            completed=[read("requests.get",id=i)["requests"][0] for i in ids]
            if all(r["status"]=="fulfilled" for r in completed):break
        assert all(r["total"]==r["delivered"]==1 for r in completed)
        target,={r["items"][0]["key"] for r in completed}
        assert len(query('modelName=="pipeline"&&specName=="deliveryReceipt"&&attributes.item=="'+target+'"'))==1
        turns=query('modelName=="requests"&&specName=="message"&&attributes.actor=="terminal-owner"')
        assert len(turns)==3 and {t["requestId"] for t in turns}==ids
        print("Three accepted keys, one withdrawn, one overlapping episode and one verified receipt",target)

if __name__=="__main__":check(sys.argv[1])
