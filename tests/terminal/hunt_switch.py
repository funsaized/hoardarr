"""Exercise both serialized writers and independently verify the retained payload."""
from hunting import (seed,repo,sp,json,run,uuid,broker,start,stop,sys,submit,choose,command,query)
import time
import hashlib

def sw(*args,frame=None):
    return json.loads(sp.check_output(["swamp",*args,"--json"],cwd=repo,text=True,
                     input=json.dumps(frame) if frame is not None else None))

def config(name,**options):
    d=sw("behavior","get",name)
    head={k:d[k] for k in ("id","name","type","typeVersion","version","tags") if k in d}
    g=d["globalArguments"]
    g["huntSettings"].update(options)
    sw("behavior","edit",name,frame=dict(**head,methods={},globalArguments=g))

def enable_seed(name,spec):
    guard=str(uuid.uuid4())
    kind="hoardarr/episode-catalog" if name=="episode-catalog" else "@funsaized/hoardarr/"+name
    with (repo/("extensions/models/stall_"+name+".ts")).open("x") as f:
        f.write('''import {z} from "npm:zod@4.5.1";
export const extension={type:"'''+kind+'''",methods:[{seedStall:{
 description:"Single disconnected transfer snapshot",
 arguments:z.object({guard:z.string(),name:z.string(),snapshot:z.record(z.string(),z.unknown())}),
 execute:async(a,c)=>{
   if(a.guard!==''' + json.dumps(guard) + '''||c.repoDir!==''' + json.dumps(str(repo)) + ''') throw Error("Wrong demo");
   return {dataHandles:[await c.writeResource("'''+spec+'''",a.name,a.snapshot)]};
 }
}}]};
''')
    sw("behavior","type","describe",kind)
    return lambda key,**data:run(name,"seedStall",guard=guard,name=key,snapshot=data)

def identity(path):
    s=path.stat()
    with path.open("rb") as f:
        return s.st_dev,s.st_ino,s.st_size,hashlib.file_digest(f,"sha256").hexdigest()

def confirm():
    from hunting import Take,ssh,root,DOWN,RIGHT,Path
    p=Take("switch.cast","Hoardarr Demo · Keep TIDE and switch to SOUTH")
    try:
        ssh(p,root/"first")
        p.key("4")
        p.wait("Radio Salt",30)
        p.hold(.5)
        p.key("r")
        p.wait("Dated shortlist",30)
        for _ in range(4):
            p.hold(.5)
            p.wait("Current",30)
            p.key("/",.45)
            if "Dated shortlist" not in p.vt.text():break
        p.wait("Coast timed out",30)
        p.wait("384 MiB")
        p.key(DOWN,.6)
        p.wait("B saves 0.6 GiB")
        for _ in range(4):
            p.wait("Current",30)
            p.key("\r",.35)
            if "[ Back ]" in p.vt.text():break
        p.wait("Retain 402653184 bytes")
        p.hold(.8)
        p.key(RIGHT,.4)
        p.wait("[ Switch to SOUTH ]")
        p.key("\r")
        p.wait("SOUTH locked · waiting for switch",30)
        pin=json.loads(Path("command-owner").read_text())
        assert pin["mode"]=="switch" and pin["target"]=="m-3"
        p.hold(.5)
        p.key("q")
        p.shell()
        return pin
    finally:
        print(p.vt.text())
        p.close()

def main():
    seed("TIDE")
    for name in ("requests","pipeline"):
        config(name,switching=dict(enabled=True,titles=["m-3"]))
    fixture=enable_seed("fixture","evidence")
    pipeline=enable_seed("pipeline","transferObservation")
    session=str(uuid.uuid4())
    old,=query('specName=="movie"')
    path=repo/"payload/downloads"/old["releaseName"]
    with path.open("xb") as f:
        chunk=bytes(range(256))*4096
        for _ in range(384): f.write(chunk)
    before=identity(path)
    n=before[2]
    assert n==384*2**20
    fixture("fixture-session",session=session)
    fixture("fixture-state",torrents=[dict(infoHash="a"*40,name=path.name,kind="torrent",status="downloading",
        progress=15,metadataReady=True,downloadedBytes=n,totalBytes=old["bytes"])])
    service=start(sys.argv[1])
    writer=broker()
    try:
        initial=submit(command(fresh=True))
        run("movie-catalog","transition",transitions=[dict(tmdbId=3,to="downloading")])
        now=int(time.time()*1000)
        pipeline("transfer-health-movie-3",sample=dict(hash="a"*40,session=session,active=True,observedAt=now,
            metadataReady=True,networkReady=True,bytes=n,total=old["bytes"]),decision="stall",idleMs=7200000,events=[])
        assert submit(choose(initial,"choose",1))["state"]=="rejected"
        pin=confirm()
        locked,=query('name=="release-choice-m-3"')
        assert locked["key"]==pin["key"] and locked["partial"]["bytes"]==n
        owner=str(uuid.uuid4())
        run("coordinator","acquire",owner=owner)
        from command_faults import inject
        restore=inject("fixture_provider.ts","await save(ctx, items);","lost switch reply")
        try:
            run("pipeline","switchReleases",owner=owner)
        except sp.CalledProcessError:
            pending,=query('specName=="releaseSwitch"')
            assert pending["phase"]=="adding"
            observed,=query('name=="fixture-state"')
            assert observed["torrents"][0]["infoHash"]==pin["infoHash"]
            assert not query('name=="operation-add"')
        else:
            raise AssertionError("Expected lost add reply")
        restore()
        run("coordinator","release",owner=owner)
        config("pipeline",switching=dict(enabled=False,titles=[]))
        owner=str(uuid.uuid4())
        run("coordinator","acquire",owner=owner)
        run("pipeline","switchReleases",owner=owner)
        assert not query('name=="operation-add"')
        j,=query('specName=="releaseSwitch"')
        assert j["phase"]=="committed" and j["choiceKey"]==pin["key"],j
        retained=path.parent/".hoardarr-retained"/j["attemptId"]
        after=identity(retained)
        assert before==after and not path.exists()
        state,=query('name=="fixture-state"')
        new,=state["torrents"]
        movie,=query('specName=="movie"')
        assert new["downloadedBytes"]==0 and new["infoHash"]==pin["infoHash"]==movie["infoHash"]
        assert "a"*40 in movie["stalledReleases"] and movie["attempts"]==old["attempts"]+2
        assert not (path.parent/new["name"]).exists()
        run("coordinator","release",owner=owner)
        print(json.dumps(dict(before=before,after=after,south=new["downloadedBytes"],phase=j["phase"])))
    finally:
        stop(writer,service)

if __name__=="__main__":
    main()
