"""One unedited shell, two fresh authenticated SSH transports, a fresh Swamp fixture."""
import json
import hashlib
import os
import shlex
import socket
import subprocess as sp
import sys
from pathlib import Path
from durable import HERE, ROOT, Take, broker, call, choose, clock, query, root, start, stop, ESC
sys.path.insert(0,str(ROOT/"tests"))
from library_smoke import cli, call as v1


def ssh(p,folder,expected=None,mode="episode",rtt=80):
    folder.mkdir()
    sp.run(["cc","-Wall","-Wextra","-Werror",HERE/"ssh_peer.c","-o",folder/"peer","-lssh","-lutil"],check=True)
    assert rtt in (80,160)
    proxy=shlex.join(["python3",str(HERE/"ssh.py"),"relay",str(folder),str(rtt),mode])
    options=["BatchMode=yes","IdentityAgent=none","IdentityFile=none","PubkeyAuthentication=no",
             "PasswordAuthentication=no","KbdInteractiveAuthentication=no","UpdateHostKeys=no",
             "StrictHostKeyChecking=yes","GlobalKnownHostsFile=/dev/null",
             "UserKnownHostsFile="+str(folder/"known_hosts"),"ProxyCommand="+proxy]
    args=["ssh","-F","none","-tt","-e","none","-o","LogLevel=ERROR"]
    script=folder/"connect"
    script.write_text("#!/bin/bash\nexec "+shlex.join(args+["-o"+v for v in options]+["fixture@fixture.invalid","demo"])+"\n")
    script.chmod(0o700)
    # An abrupt SSH loss can leave the entire last sheet visible behind
    # the prompt. Only accept cells painted by this new connection.
    entries=p.entries
    p.key(str(script)+"\r",.04)
    deadline=clock()+30
    while p.entries==entries:
        assert clock()<deadline and p.pump(.1), "No new remote screen"
    p.wait(expected or ("Demo / Episode" if folder.name=="second" else "a Ask"),30)
    p.wait("Current",30)


def oracle(rid):
    direct=cli("control","request","status","--id",rid)["requests"][0]
    adapter=cli("control","library","adapter-call",frame={"version":1,"op":"requests.get","input":{"id":rid}})["requests"][0]
    files=v1("control","files.get",subject="e-102")
    requests=query('modelName=="requests" && specName=="request"')
    effects=query('name=="operation-add" && version>=0')
    receipts=query('modelName=="pipeline" && specName=="deliveryReceipt"')
    assert len(requests)==1 and requests[0]["id"]==rid
    target,=requests[0]["targets"]
    assert target["tmdbEpisodeId"]==102 and target["showTmdbId"]==1
    additions=[r for op in effects for r in op["results"] if r["outcome"]=="added"]
    assert len(additions)==1 and additions[0]["key"]=="e-102",additions
    row,=query('specName=="episode" && modelName=="episode-catalog"')
    assert row["attempts"]==1 and row["tmdbEpisodeId"]==102
    record,=receipts
    file,=files
    assert record["item"]=="e-102" and file["verifiedAt"]==record["receipt"]["verifiedAt"]
    path,=(root/"control/payload/library").rglob("*S01E02*.mkv")
    assert path.resolve().is_relative_to(root) and not path.is_symlink()
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    entry,=record["manifest"]["entries"]
    assert digest==file["files"][0]["sha256"]==entry["sha256"]
    manifest=hashlib.sha256((digest+"  "+entry["relativePath"]+"\n").encode()).hexdigest()
    assert manifest==row["sha256"]==record["receipt"]["manifestSha256"]
    for item in [direct,adapter]:
        assert item["id"]==rid and item["status"]=="fulfilled" and item["total"]==item["delivered"]==1
        assert item["items"][0]["key"]=="e-102" and item["items"][0]["verifiedAt"]==file["verifiedAt"]
    return dict(request=rid,targets=1,subject="e-102",attempts=row["attempts"],adds=len(additions),
                receipts=len(receipts),sha256=digest,bytes=path.stat().st_size,manifest=manifest,
                verifiedAt=file["verifiedAt"],cli=direct["status"],adapter=adapter["status"])


def record(reader):
    service=start(reader)
    writer=broker()
    p=Take("episode.cast","Hoardarr Demo · Recover a reviewed episode")
    with socket.socket(socket.AF_UNIX) as stalled:
        stalled.connect("read.sock")
        stalled.sendall(b'{"v":2,"op":"subscribe"}\n')
        try:
            p.resize(100,28)
            p.hold(.4)
            p.resize(80,24)
            ssh(p,root/"first")
            p.hold(1)
            choose(p)
            p.hold(.6)
            Path("lose-reply").touch()
            p.key("\r")
            p.wait("reply unconfirmed")
            until=clock()+30
            while not Path("committed").exists():
                assert clock()<until,p.vt.text()
                p.hold(.05)
            assert "Accepted" not in p.vt.text()
            frame=json.loads(Path("command-owner").read_text())
            assert frame["op"]=="episode.get" and Path("command-owner").stat().st_mode&0o777==0o600
            Path("first/disconnect").touch()
            p.shell()
            stop(writer,service)
            # The compatible status reader remains available with intake closed.
            service=start(reader)
            writer=broker(False)
            before=clock()
            ssh(p,root/"second")
            p.wait("Accepted",30)
            elapsed=round((clock()-before)*1000,2)
            assert frame["key"] in p.vt.text()
            rid=p.vt.text().split("Request ")[1][:66]
            assert call(frame)["state"]=="denied"
            assert cli("control","library","tick")["run"]["status"]=="succeeded"
            assert cli("control","request","run","--id",rid)["execution"]["status"]=="succeeded"
            p.key("v")
            p.wait("Verified   e-102",30)
            p.hold(1)
            evidence=oracle(rid)
            for value in [rid,evidence["sha256"],evidence["manifest"]]:
                assert value in p.vt.text(),p.vt.text()
            p.key("q")
            p.shell()
            p.key("stty -a | grep -oE \" (icanon|echo) \"\r")
            p.shell()
            print(json.dumps(dict(**evidence,key=frame["key"],restartSSHms=elapsed,disabled=True)))
        finally:
            p.close()
            stop(writer,service)


if __name__=="__main__":
    record(sys.argv[1])
