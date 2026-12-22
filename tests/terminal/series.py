"""Use the installed tracked-TV writer with synthetic guide choices and no refresh."""
from library_take import repo,command,apply,submit,broker,stop,query,sp,Path,uuid,json,hashlib
from command_faults import report

for file in ("installation","identity"):
    Path(file).write_text(str(uuid.uuid4()))

def sw(*args, frame=None):
    raw=sp.check_output(["swamp",*args,"--json"],cwd=repo,text=True,
                        input=json.dumps(frame) if frame is not None else None)
    return json.loads(raw)

tracked=dict(name="Orbit",category="tv",tmdbId=62)
base=["Orbit",None,"tv",62,None,None,None]
target="tracked-"+hashlib.sha256(json.dumps(base,separators=(",",":")).encode()).hexdigest()[:32]+"-status"
kind="@funsaized/hoardarr/tracked-tv"
guard=str(uuid.uuid4())
with (repo/"extensions/models/guide_seed.ts").open("x") as f:
    f.write('''import {z} from "npm:zod@4.5.1";
export const extension={type:"@funsaized/hoardarr/tracked-tv",methods:[{seedGuide:{
 description:"Single disconnected guide snapshot",
 arguments:z.object({guard:z.string(),name:z.string(),snapshot:z.record(z.string(),z.unknown())}),
 execute:async(a,c)=>{
   if(a.guard!==''' + json.dumps(guard) + '''||c.repoDir!==''' + json.dumps(str(repo)) + ''') throw Error("Wrong demo");
   return {dataHandles:[await c.writeResource("refreshStatus",a.name,a.snapshot)]};
 }
}}]};
''')
sw("behavior","type","describe",kind)
sw("behavior","create",kind,"tracked-tv")
definition=sw("behavior","get","tracked-tv")
settings={k:definition[k] for k in ("id","name","type","typeVersion","version","tags") if k in definition}
sw("behavior","edit","tracked-tv",frame=dict(**settings,methods={},globalArguments=dict(shows=[tracked])))

def seed(revision):
    snapshot=dict(title="Orbit",state="confirm-series",retryAt=revision,choices=[
        dict(id=i,name="Orbit",premiered=str(year)+"-04-05",externals=dict(imdb=None,thetvdb=None))
        for i,year in [(41,2001),(42,2026)]])
    try:
        sw("behavior","run","tracked-tv","seedGuide","--stdin",frame=dict(name=target,snapshot=snapshot,guard=guard))
    except Exception:
        print(report("tracked-tv")[:1100])
        raise

def review():
    return submit({**command(),"target":target})

def choose(r,i):
    return {**apply(r,i),"target":target}

writer=broker()
try:
    seed("2026-12-19T10:00:00Z")
    stale=review()
    seed("2026-12-19T11:00:00Z")
    assert submit(choose(stale,0))["state"]=="rejected"
    current=review()
    choice=choose(current,1)
    assert submit(choice)["state"]=="accepted" and submit(choice)["state"]=="accepted"
    assert submit(choose(current,0))["state"]=="rejected"
    decision,=query('modelName=="tracked-tv" && specName=="seriesDecision"')
    assert decision["id"]==42 and decision["revision"]=="2026-12-19T11:00:00Z"
    print("One tracked series confirmed. Stale and competing choices rejected.")
finally:
    stop(writer)
