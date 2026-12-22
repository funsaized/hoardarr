"""Installed compatibility and denial checks. Run through milestone3.py matrix only."""
from installed import (sys,os,Path,shutil,read,write,cmd,page,running,denied,seed,query,sp,repo,cli,
                       report,uuid,json,hashlib,Owner,DOWN,RIGHT,ESC,deliver)
from contextlib import contextmanager
from time import monotonic

checks={}
def record(row,success,blocked,replay):
    checks[row]={"success":success,"denial":blocked,"revisit":replay}
    print("Verified",row,success,blocked,replay,flush=True)

def reject(op,params):
    _,stamp=page()
    out=cmd(op,params,**stamp)
    assert out["state"]=="rejected",(op,str(out)[:240])
    return stamp["key"]

def adapter(op,**args):
    return json.loads(sp.check_output([cli,"library","adapter-call","--json"],
        cwd=repo,text=True,input=json.dumps({"version":1,"op":op,"input":args})))

def owner(op,**args):
    return json.loads(sp.check_output([cli,"library","call","--json"],
        cwd=repo,text=True,input=json.dumps({"version":1,"op":op,"input":args})))

def selection(row):
    h=row["hunt"]
    eligible=[r for r in h["rows"] if not r["reasons"]]
    assert len(h["rows"])==4 and len(eligible)==2 and len(eligible[0]["variants"])==2
    south=next(x for x in eligible if x["name"].endswith("-SOUTH.mkv"))
    return dict(target=h["target"],review=row["key"],ifMatch=h["ifMatch"],edition=h["edition"],mode="choose",infoHash=south["infoHash"])

def compare():
    shortlist=read("release.saved",target="m-3")
    assert shortlist["hunt"]["title"]=="Radio Salt"
    def refresh():
        return read("release.edition",key=write("release.compare",dict(target="m-3",fresh=True))["comparison"])
    old=refresh()
    target=selection(old)
    result=write("release.pin",target,conflict=True)
    assert result["confirmed"]==target["infoHash"]
    next=refresh()
    assert "SOUTH" in next["hunt"]["current"]
    assert next["hunt"]["edition"]!=target["edition"]
    stale=write("release.pin",target,expected="rejected")
    assert stale["error"]=="conflict"
    pin,=query('name=="release-choice-m-3"')
    assert pin["candidate"]["infoHash"]==target["infoHash"]
    return deliver(pin)

def review_arrival(receipt):
    stamp=dict(subject="m-3",verifiedAt=receipt["verifiedAt"],manifest=receipt["manifest"])
    def arrivals():return [r["key"] for r in read("owner.read",view="today")["arrivals"]]
    before=arrivals()
    assert "m-3" in before
    assert not read("files.get",subject="m-3",verifiedAt="2011-01-02T00:00:00.000Z")
    assert arrivals()==before
    write("arrivals.ack",dict(receipts=[stamp]),conflict=True)
    assert arrivals()==[s for s in before if s!="m-3"]
    record("arrivals",receipt["verifiedAt"],"stale bookmark stayed unread","same key, only shown receipt marked")

def messages():
    message=write("messages.put",dict(text="When was this file verified?",subject="m-3"),conflict=True)
    first=read("messages.get",id=message["id"])
    assert first["actor"]=="terminal-owner"
    other=write("messages.put",dict(text="And which copy?",previous=first["id"],subject="m-3"))
    assert read("messages.get",id=other["id"])["previous"]==first["id"]
    assert "error" in cmd("messages.get",{"id":"msg-"+"e"*64})
    assert len([m for m in read("messages.list") if m["id"]==message["id"]])==1
    record("threads",first["id"],"missing message","original actor and previous turn")

def request():
    resolved=write("titles.resolve",dict(query="Hoardarr Fixture Series",mediaKind="tv"))
    c=resolved["candidates"][0]
    request=write("titles.request",dict(resolutionId=resolved["resolutionId"],tmdbId=c["tmdbId"],
        text="Get Hoardarr Fixture Series S01E02",selection=dict(scope="episode",season=1,episode=2)),conflict=True)
    rid=request["requestId"]
    assert read("requests.get",id=rid)["requests"][0]["selection"]["episode"]==2
    assert adapter("requests.get",id=rid)["requests"][0]["id"]==rid
    local=write("titles.resolve",dict(query="A Paper City",year=1981,mediaKind="movie",local=True))
    assert local["candidates"][0]["localId"]==local["resolutionId"]
    reject("titles.request",dict(selection=dict(scope="movie",downloadAgain=True)))
    record("identity",rid,"implicit repeat download denied","v1 adapter returned exact episode")
    return rid

def labels():
    assert any(x["key"]=="m-3" for x in read("owner.read",view="library",filter="all",q="Radio Salt",kind="movie",sort="release")["items"])
    write("library.rename",dict(subject="m-3",previous="Radio Salt",name="Salt at Sea"))
    row=read("owner.read",item="m-3")["detail"]["row"]
    assert row["title"]=="Salt at Sea" and row["providerName"]=="Radio Salt"
    assert "error" in cmd("owner.read",dict(filter="deleted"))
    record("shelf",row["title"],"invalid filter","alias and provider retained")
    art=write("artwork.change",dict(subject="m-3",revision=None,
           source="https://image.tmdb.org/t/p/w500/fixture.jpg",attribution="Local test"))
    assert read("owner.read",item="m-3")["detail"]["row"]["artworkRevision"]==art["revision"]
    bad=write("artwork.change",dict(subject="m-3",source="file:///not-a-source",revision=art["revision"],attribution="Local"),expected="rejected")
    assert bad["error"]=="invalid"
    write("artwork.change",dict(subject="m-3",revision=art["revision"],reset=True))
    assert read("owner.read",item="m-3")["detail"]["row"]["artworkRevision"] is None
    record("artwork",art["revision"],"local path denied","reset against revision")

def briefs():
    taste=read("taste.get")
    for action in ["+","-","undo","forget","preferences"]:
        params=dict(action=action,revision=taste["revision"])
        if action=="preferences":params["preferences"]=["thriller"]
        else:params["subject"]="m-3"
        taste=write("taste.change",params)
    settings=dict(text="Thrillers every Friday",cadence="friday",timezone="America/New_York",limit=3,
                 genres=["Thriller"],region="US",acquisition="suggestions")
    preview=read("briefs.preview",**settings)
    assert preview["next"]
    id=str(uuid.uuid4())
    write("briefs.save",dict(settings=settings,id=id,revision=0,useTaste=True))
    write("briefs.pause",dict(id=id,revision=1))
    write("briefs.resume",dict(id=id,revision=2))
    write("briefs.run",dict(id=id,revision=3))
    reject("briefs.save",dict(id=id,revision=3,settings=dict(settings,acquisition="automatic")))
    try:
        evidence=json.loads(sp.check_output(["swamp","workflow","run","hoardarr-briefs","--json"],cwd=repo))
        assert evidence["status"]=="succeeded"
    except Exception:
        report("hoardarr-briefs",True);raise
    original=read("briefs.get",id=id)
    edition=original["runs"][0]
    assert edition["state"]=="complete" and edition["brief"]["revision"]==3
    assert edition["tasteRevision"]==taste["revision"]
    pick=edition["picks"][0]
    for revision,decision in enumerate(("save","undo","pass","undo","useful")):
        result=write("briefs.decide",dict(run=edition["id"],pick=pick["id"],revision=revision,decision=decision))
        assert result["decision"]==decision and result["actor"]=="terminal-owner"
    assert read("briefs.get",id=id,section="feedback")["page"]["total"]>=1
    record("briefs",edition["id"],"automatic escalation denied","edition revision preserved through five decisions")

def transfers(rid):
    for _ in range(3):
        request=read("requests.get",id=rid)["requests"][0]
        if request["status"]=="fulfilled":break
        write("operations.run")
        item=read("owner.read",view="transfers",item="e-102")["detail"]
        assert any(link["id"]==rid for link in item["intents"])
        assert "rows" in read("transfers.history",subject="e-102")
    status=adapter("requests.get",id=rid)["requests"][0]
    assert status["status"]=="fulfilled" and status["delivered"]==status["total"]==1
    old=read("owner.read",view="deliveries",item="e-102")["detail"]
    assert old["receiptCount"]==1 and old["row"]["verified"]
    assert "error" in cmd("transfers.history",dict(subject="u-111"))
    record("transfers",status["items"][0]["infoHash"],"unknown transfer denied","v1 fulfilled and linked receipt")
    for stage in ("downloading","queued","finishing","seeding"):
        assert read("owner.read",view="transfers",stage=stage)["items"]==[]

def routine():
    preview=write("operations.preview")
    assert preview["status"]=="succeeded"
    run=read("runs.history",id=preview["runId"])
    assert run["id"]==preview["runId"] and run["rows"]
    assert "error" in cmd("runs.history",dict(id="unsafe"))
    refreshed=write("operations.discover")
    assert refreshed["runId"]!=preview["runId"]
    record("operations",preview["runId"],"invalid run denied","same-key replay and step lookup")
    stats=read("library.stats",range="24h")
    retained=query('modelName=="pipeline" && specName=="deliveryReceipt"')
    for period in ("1h","24h","7d"):
        snap=read("library.stats",range=period)
        assert snap["transfers"]==len(retained)
        assert snap["verifiedBytes"]==sum(x["receipt"]["totalBytes"] for x in retained)
        assert snap["partialHistory"] and snap["bytes"] is None
    reference=read("reference.get")
    assert len(reference["operations"])>=7
    assert read("history.find",text="Radio")["rows"]==[]
    assert cmd("history.get")["error"]=="unauthorized"
    record("stats",stats["verifiedBytes"],"operator-only raw history","three ranges compared with receipts")
    feed=read("service.feed")
    assert feed["entries"]
    assert read("automation.get")["profile"]=="demo"
    assert read("automation.history")["components"]
    assert "error" in cmd("service.feed",dict(kind="credentials"))
    record("automation",len(feed["entries"]),"invalid feed denied","component history and rules")
    assert "incidents" in read("owner.read",view="repairs")
    reject("operations.resolve",dict(target="m-3",action="retry",revision="obsolete"))
    assert read("owner.read",view="repairs",item="m-3")["detail"]["timeline"]
    record("repairs","timeline","malformed retry revision denied","incident query")
    assert "decisions" in read("owner.read",view="decisions")
    reject("operations.confirm",dict(id=1,revision="obsolete",review="closed"))
    assert read("owner.read",view="decisions",item="m-3")["detail"]["row"]["verified"]
    record("decisions","case evidence","obsolete confirmation denied","verified identity unchanged")

def removal(receipt):
    checked=write("copies.inspect",dict(subject="m-3",verifiedAt=receipt["verifiedAt"]))
    assert checked["state"]=="present"
    command=cmd("copies.preview",dict(subject="m-3"),**page()[1])
    assert command["state"]=="complete"
    preview=command["result"]
    assert not preview["needsReview"] and preview["files"]==len(preview["manifest"])==1
    entry,=preview["manifest"]
    actual=repo/"payload/library"/entry["path"]
    assert actual.resolve()==actual and actual.is_relative_to(repo/"payload/library")
    assert actual.is_file() and entry["subject"]=="m-3" and actual.stat().st_size==entry["bytes"]==63
    saved=repo.parent/"copy-outside-library"
    assert not saved.exists()
    shutil.copyfile(actual,saved)
    assert hashlib.sha256(saved.read_bytes()).hexdigest()==entry["sha256"]==receipt["files"][0]["sha256"]
    reject("copies.remove",dict(id=preview["id"],preview=command["key"],exported=False))
    reject("copies.remove",dict(id=preview["id"],preview=str(uuid.uuid4()),exported=True))
    assert actual.is_file()
    result=write("copies.remove",dict(id=preview["id"],preview=command["key"],exported=True))
    print("Removal",result,flush=True)
    if actual.exists():write("operations.run")
    assert not actual.exists() and saved.exists()
    assert read("files.get",subject="m-3",verifiedAt=receipt["verifiedAt"])==[receipt]
    record("receipts",preview["id"],"false or wrong export proof rejected","receipt survived removal, independent bytes still match")

def check():
    seed()
    with running(sys.argv[1]):
        denied(page()[1])
        receipt=compare()
        review_arrival(receipt)
        messages()
        rid=request()
        labels()
        briefs()
        transfers(rid)
        routine()
        removal(receipt)
        assert len(checks)==13
        Path("matrix.json").write_text(json.dumps(checks,indent=2))
        print("Matrix",len(checks),"groups",flush=True)

if __name__=="__main__":check()
