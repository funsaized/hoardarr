"""Offline storage vs absence and two further deliveries of the same title."""
from library_take import (seed,command,submit,apply,broker,stop,library,cli,repo,shutil,Path,query,sp,hashlib,json,root,uuid)

def review(line):
    r=submit(command())
    assert any(line in text for text in r["library"]["lines"]),r["library"]["lines"]
    return r

def replace(r,count):
    c=apply(r)
    accepted=submit(c)
    assert accepted["state"]=="accepted" and accepted==submit(c)
    rid=accepted["requestId"]
    for _ in range(3):
        assert cli(repo,"request","run","--id",rid)["execution"]["status"]=="succeeded"
        if cli(repo,"request","status","--id",rid)["requests"][0]["status"]=="fulfilled":
            break
    assert len(query('specName=="deliveryReceipt" && attributes.item=="m-3"'))==count
    assert len([line for line in review("Copy · present")["library"]["lines"] if line.startswith("Receipt ")])==count

if __name__=="__main__":
    rid,path,sha=seed()
    for file in ("installation","identity"):
        Path(file).write_text(str(uuid.uuid4()))
    writer=broker()
    try:
        original=review("Copy · present")
        library.rename("unmounted")
        assert not review("Storage offline")["library"]["choices"]
        library.mkdir()
        assert not review("Storage offline")["library"]["choices"]
        assert submit(apply(original))["state"]=="rejected"
        library.rmdir()
        Path("unmounted").rename(library)
        path.rename("missing")
        stale=review("Copy · absent")
        Path("missing").rename(path)
        assert submit(apply(stale))["state"]=="rejected"
        path.rename("missing")
        replace(review("Copy · absent"),2)
        shutil.copytree(library,"export")
        exported=root/"export"/path.relative_to(library)
        r=review("Independent export")
        data=exported.read_bytes()
        exported.write_bytes(b"x"*len(data))
        assert submit(apply(r,r["library"]["choices"].index("Remove local copy"),exportConfirmed=True))["state"]=="rejected"
        exported.write_bytes(data)
        r=review("Independent export")
        sp.run(["swamp","behavior","get","archives","--json"],cwd=repo,stdout=sp.DEVNULL,check=True)
        approval=apply(r,r["library"]["choices"].index("Remove local copy"),exportConfirmed=True)
        assert submit(approval)["state"]=="accepted"
        assert not review("Removal pending")["library"]["choices"]
        assert cli(repo,"run")["status"]=="succeeded" and not path.exists()
        replace(review("Copy · archived"),3)
        assert hashlib.sha256(path.read_bytes()).hexdigest()==sha
        path.write_bytes(b"x"*path.stat().st_size)
        assert not review("Copy · changed")["library"]["choices"]
        print(json.dumps(dict(deliveries=3,absence=True,archived=True,replacedVolume=True,drift=True)))
    finally:
        stop(writer)
