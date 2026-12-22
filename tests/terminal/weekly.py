"""Run only inside milestone3.py's disconnected, disposable demo installation."""
from installed import (sys, Path, json, shutil, hashlib, sp, uuid, repo, cli, running, read, page, cmd,
                       write, report, query, Owner, ESC, RIGHT, END)

zone="America/New_York"

def prepare():
    assert not query("true")
    assert str(repo).startswith("/tmp/terminal-qa-") and repo.name=="control"
    (repo/"payload/downloads").mkdir(parents=True,exist_ok=True)
    (repo/"payload/library").mkdir(parents=True,exist_ok=True)
    # The normal demo contributes one more movie, and one episode outside this batch.
    rows=[dict(tmdbId=n,title="Friday Parcel "+str(n),year=2025,
        releaseDate="2025-01-02",overview=None,discoveredAt="2026-12-18T14:00:00.000Z")
        for n in range(101,119)]
    r=sp.run(["swamp","behavior","run","movie-catalog","ingest","--stdin","--json"],
       cwd=repo,input=json.dumps({"discoveries":rows}),text=True,capture_output=True)
    if r.returncode or json.loads(r.stdout)["status"]!="succeeded":
        report("movie-catalog");raise AssertionError("Ingest failed")
    for tick in range(15):
        result=sp.run([cli,"run","--json"],cwd=repo,capture_output=True,text=True)
        if result.returncode:
            report("media",True)
            raise AssertionError(result.stderr[:600])
        receipts=query('modelName=="pipeline"&&specName=="deliveryReceipt"&&attributes.item.startsWith("m-")')
        print("Tick",tick+1,"receipts",len(receipts),flush=True)
        if len(receipts)==19:break
    assert len(receipts)==19

def verify_current():
    before=read("week.read",zone=zone)
    assert before["receipts"]==before["unique"]==len(before["recent"])==19,before
    assert not before["held"] and before["localStorage"]
    before["members"]=sorted(row["subject"] for row in before["recent"])
    assert before["members"]==sorted(["m-1"]+["m-"+str(n) for n in range(101,119)])
    assert "error" in cmd("week.read",{"zone":"../bad"})
    assert "error" in cmd("lineups.read",{"zone":zone,"grant":True})
    print("Clock",zone,before["asOf"],before["revision"])
    return before

def preview(before):
    args={key:before[key] for key in ("zone","asOf","revision")}
    args.update(expected=20,count=19,reviewed=True)
    _,stamp=page()
    assert cmd("copies.week",dict(args,reviewed=False),**stamp)["state"]=="rejected"
    assert not query('modelName=="archives"&&specName=="verifiedSelection"')
    value=cmd("copies.week",args,**stamp)
    if value.get("state")!="complete":report("archives")
    assert value["state"]=="complete",str(value)[:500]
    assert cmd("copies.week",args,**stamp)==value
    record=value["result"]
    assert not record["needsReview"] and record["files"]==len(record["manifest"])==19
    assert sorted(e["subject"] for e in record["manifest"])==before["members"]
    assert record["bytes"]==sum(f["bytes"] for f in record["manifest"])==19*63
    files=[]
    library=repo/"payload/library"
    for row in record["manifest"]:
        file=library/row["path"]
        assert file.is_relative_to(library) and file.resolve()==file and file.stat().st_nlink==1
        assert file.stat().st_size==row["bytes"]
        assert next(x for x in before["recent"] if x["subject"]==row["subject"])["verifiedAt"]==row["verifiedAt"]
        raw=file.read_bytes()
        assert hashlib.sha256(raw).hexdigest()==row["sha256"]==row["recorded"]
        saved=repo.parent/"independent"/row["path"]
        saved.parent.mkdir(parents=True,exist_ok=True)
        assert not saved.exists()
        shutil.copyfile(file,saved)
        assert saved.read_bytes()==raw and not file.samefile(saved)
        receipt,=read("files.get",subject=row["subject"],verifiedAt=row["verifiedAt"])
        assert receipt["manifest"]==row["manifest"]
        files.append((file,saved,row["sha256"]))
    print("Independently verified and copied",len(files),record["bytes"],flush=True)
    return dict(id=record["id"],preview=stamp["key"],exported=True),files

def review():
    p=Owner("weekly.cast","Different suggestions and a separate count mismatch")
    try:
        p.launch("weekly")
        p.see("D","of 20")
        p.cell("no files removed")
        p.see(ESC,"Tonight")
        p.see("W","19 verified local films")
        p.see(ESC+"[6~","Next allowance")
        p.select("Remove local copies","Number of films")
        p.see("20","20▌")
        p.see("\r","Count mismatch")
        p.cell("Review these 19")
        p.see("\r","Verify 19")
        p.key(END)
        p.cell("[ Back ]")
        p.see("\r","Count mismatch")
        p.leave()
        assert not query('modelName=="archives"&&specName=="verifiedSelection"')
    finally:p.close()

def check():
    with running(sys.argv[1]):
        before=verify_current()
        review()
        args,files=preview(before)
        _,stamp=page()
        assert cmd("copies.remove",dict(args,exported=False),**stamp)["state"]=="rejected"
        assert all(f.exists() for f,_,_ in files)
        result=write("copies.remove",args,conflict=True)
        assert result["bytesRemoved"]==19*63 and result["status"]=="completed",result
        after=read("copies.status",id=args["id"])
        assert len(after["files"])==19 and all(f["state"]=="removed" for f in after["files"])
        for file,saved,digest in files:
            assert not file.exists() and hashlib.sha256(saved.read_bytes()).hexdigest()==digest
        assert len(query('modelName=="archives"&&specName=="request"'))==1
        assert len(query('modelName=="pipeline"&&specName=="deliveryReceipt"&&attributes.item.startsWith("m-")'))==19
        status=read("week.read",zone=zone)
        assert status["recent"]==[] and status["removed"]==19
        assert not query('modelName=="requests" && specName=="request"')
        print("Verified 19 exact exports and 1197 bytes removed once. 19 receipts retained. No new requests.")

if __name__=="__main__":
    prepare()
    check()
