"""New disposable demo only. Independent Swamp and filesystem checks."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess as sp
import sys
import uuid

from durable import HERE, ROOT, Take, broker, call, clock, launch, query, repo, root, start, stop, ESC, DOWN, RIGHT
from command_faults import report
from episode_take import cli

library=repo/"payload/library"

def seed():
    path=repo/"extensions/models/_lib/fixture_request_metadata.ts"
    assert path.resolve().is_relative_to(repo)
    path.write_text(path.read_text().replace("Hoardarr Requested","Radio Salt"))
    movie=cli(repo,"request","resolve","--kind","movie","--query","Radio Salt")
    request=cli(repo,"request","submit","--resolution",movie["resolutionId"],"--tmdb-id","3","--text","Get Radio Salt","--scope","movie","--key","radio")
    assert request["execution"]["status"]=="succeeded"
    rid=request["requestId"]
    print("Submitted",rid,flush=True)
    assert cli(repo,"request","run","--id",rid)["execution"]["status"]=="succeeded"
    row,=query('modelName=="movie-catalog" && specName=="movie" && attributes.tmdbId==3')
    assert row["localCleanedAt"] and row["status"]=="transferred"
    stat=library.stat()
    Path("library-volume").write_text(f"{stat.st_dev}:{stat.st_ino}")
    path,=Path(row["remotePath"]).rglob("*.mkv")
    assert path.resolve().is_relative_to(library)
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    receipt,=query('specName=="deliveryReceipt" && attributes.item=="m-3"')
    assert digest==receipt["manifest"]["entries"][0]["sha256"]
    print("Delivered",digest,row["sha256"],flush=True)
    return rid,path,digest

def command(op="library.review",**kw):
    return dict(v=2,op=op,installation=Path("installation").read_text(),generation=Path("identity").read_text(),
                target="m-3",key=str(uuid.uuid4()),**kw)

def submit(c):
    result=call(c)
    if result["state"]=="unknown":
        print(report("requests")[:1600])
        raise AssertionError(c["op"])
    print(c["op"],result["state"],result.get("library",{}).get("choices"),result.get("outcome"))
    return result

def apply(review,i=0,**kw):
    return command("library.apply",review=review["key"],ifMatch=review["library"]["ifMatch"],choice=i,**kw)

def confirm(p,remove=False):
    p.wait("Current",30)
    for _ in range(4):
        p.key("\x1b[6~",.3)
        if "Enter Review" in p.vt.text():
            break
    p.key("\r",.3)
    p.wait("[ Back ]")
    if remove:
        p.key(RIGHT,.3)
        assert "[ Back ]" in p.vt.text()
        p.key(" ",.3)
        p.wait("[x]")
    p.key(RIGHT,.3)
    p.wait("[ Remove" if remove else "[ Report")
    p.key("\r",.1)

def record():
    from episode_take import ssh
    rid,path,sha=seed()
    service=start(sys.argv[1])
    writer=broker()
    p=Take("library.cast","Hoardarr Demo · Radio Salt")
    try:
        check=submit(command())
        assert check["library"]["choices"]==["Report wrong release"]
        shutil.copytree(library,"export")
        assert submit(apply(check))["state"]=="rejected"
        ssh(p,root/"first")
        p.key("4",.4)
        p.wait("Radio Salt",30)
        p.wait("Current",30)
        p.key("M")
        p.wait("Copy · present",45)
        p.wait(sha)
        Path("lose-reply").touch()
        confirm(p)
        p.wait("reply unconfirmed")
        until=clock()+50
        while not Path("committed").exists():
            assert clock()<until,p.vt.text()
            p.hold(.1)
        frame=json.loads(Path("command-owner").read_text())
        assert frame["op"]=="library.apply"
        Path("first/disconnect").touch()
        p.shell()
        stop(writer,service)
        service=start(sys.argv[1])
        writer=broker(False)
        ssh(p,root/"second","Demo / Library")
        p.wait("Reported · still on disk",30)
        assert frame["key"] in p.vt.text() and call(frame)["state"]=="denied"
        assert hashlib.sha256(path.read_bytes()).hexdigest()==sha
        result=cli(repo,"request","status","--id",rid)["requests"][0]
        print("After report",result["status"],result["delivered"])
        assert result["delivered"]==0
        stop(writer)
        writer=broker()
        assert submit(frame)["state"]=="accepted"
        assert call({**frame,"choice":1})["state"]=="conflict"
        definition=json.loads(sp.check_output(["swamp","behavior","get","archives","--json"],cwd=repo))
        assert "archives" in json.dumps(definition)
        p.key(ESC,.4)
        p.wait("Radio Salt")
        p.wait("Current",30)
        p.key("M")
        p.wait("Remove local copy",40)
        confirm(p,True)
        p.wait("Removal queued",45)
        key=json.loads(Path("command-owner").read_text())["key"]
        assert path.is_file()
        assert cli(repo,"run")["status"]=="succeeded"
        p.key("v")
        p.wait("Archive completed",30)
        p.hold(.7)
        assert not path.exists()
        assert cli(repo,"archive","status","--id",key)["status"]=="completed"
        row,=query('modelName=="movie-catalog" && specName=="movie" && attributes.tmdbId==3')
        receipt,=query('specName=="deliveryReceipt" && attributes.item=="m-3"')
        assert receipt["manifest"]["entries"][0]["sha256"]==sha
        assert hashlib.sha256((root/"export"/path.relative_to(library)).read_bytes()).hexdigest()==sha
        p.key("q")
        p.shell()
        print(json.dumps(dict(request=rid,report=frame["key"],archive=key,sha256=sha,receipts=1,
                             delivered=result["delivered"],status=row["status"],removed=True)))
    finally:
        p.close()
        stop(writer,service)

if __name__=="__main__":
    record()
