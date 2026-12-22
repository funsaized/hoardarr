"""Run only under milestone3.py in a fresh, disconnected demo."""
from durable import (sp, sys, uuid, json, Path, repo, root, broker, start, stop, call, query,
                     Take, launch, DOWN, RIGHT, ESC, clock)
from command_faults import report
from episode_take import ssh

def run(behavior, method, **args):
    try:
        return json.loads(sp.check_output(["swamp","behavior","run",behavior,method,"--stdin","--json"],
            text=True, input=json.dumps(args),cwd=repo))
    except Exception:
        print(report(behavior)[:1400])
        raise

def seed(group="NORTH"):
    assert not query("true")
    run("fixture","inspectPayload",reservation=2**32,files=[2**32+1])
    check,=query('name=="payload-check"')
    assert not check["allowed"] and "exceeds" in check["hold"]
    assert not list((repo/"payload").rglob("*.*"))
    print(check)
    stamp="2026-12-18T18:36:00Z"
    run("movie-catalog","ingest",discoveries=[dict(tmdbId=3,title="Radio Salt",year=1986,
        releaseDate="1986-01-01",overview=None,discoveredAt=stamp)])
    run("episode-catalog","ingest",discoveries=[dict(tmdbEpisodeId=105,showTmdbId=1,
        showName="North Quay",showYear=2026,seasonNumber=1,episodeNumber=5,episodeTitle="Tide Tables",
        category="tv",airDate="2026-12-17",discoveredAt=stamp)])
    run("movie-catalog","select",items=[dict(tmdbId=3,releases=[dict(name="Radio.Salt.1986.1080p.WEB-DL-"+group,
        infoHash="a"*40,source="Pier",seeders=42,sizeBytes=2576980378)])])

def command(target="m-3",op="release.review",**kw):
    return dict(v=2,installation=Path("installation").read_text(),generation=Path("identity").read_text(),
        key=str(uuid.uuid4()),op=op,target=target,**kw)

def submit(frame):
    result=call(frame)
    print(frame["op"],result["state"],result.get("outcome"))
    if result["state"]=="unknown":
        print(report("requests")[:1200])
        raise AssertionError(frame["op"])
    return result

def choose(review,mode,index=None):
    h=review["hunt"]
    return command(h["target"],"release.apply",review=review["key"],edition=h["edition"],
        ifMatch=h["ifMatch"],mode=mode,**({} if index is None else {"infoHash":h["rows"][index]["infoHash"]}))

def commands():
    catalog='specName=="movie" || specName=="episode" || specName=="searchState"'
    before=query(catalog)
    dated=submit(command(fresh=False))
    assert dated["hunt"]["prior"] and not dated["hunt"]["rows"]
    hold=choose(dated,"hold")
    assert submit(hold)["state"]=="accepted"
    episode=submit(command("e-105",fresh=True))
    assert episode["hunt"]["rows"][1]["reasons"]==[],episode
    a=submit(command(fresh=True))
    b=submit(command(fresh=True))
    assert submit(choose(a,"choose",1))["state"]=="rejected"
    assert query(catalog)==before
    assert submit(choose(b,"choose",2))["state"]=="rejected"
    pin=choose(b,"choose",1)
    assert submit(pin)["state"]=="accepted"
    assert submit(pin)["state"]=="accepted"
    assert submit(dict(pin,mode="hold"))["state"]=="conflict"
    report("requests")
    assert submit(choose(b,"choose",0))["state"]=="rejected"
    assert query(catalog)==before
    print("No attempts, cooldowns or selection changed")
    return pin

def media(pin):
    owner=str(uuid.uuid4())
    run("coordinator","acquire",owner=owner)
    run("pipeline","plan",owner=owner,phase="acquisition")
    run("pipeline","plan",owner=owner,phase="submit")
    work,=query('name=="work-current"')
    assert [a["input"] for a in work["additions"]]==[pin["infoHash"]],work
    movie,=query('specName=="movie"')
    assert movie["releaseName"].endswith("-SOUTH.mkv") and movie["attempts"]==0
    run("coordinator","release",owner=owner)
    print("Owned selection and submission plan match SOUTH")

if __name__=="__main__":
    seed()
    service=start(sys.argv[1])
    writer=broker()
    try:
        pin=commands()
        media(pin)
        from episode_take import cli
        try:
            for cycle in range(3):
                tick=cli(repo,"run")
                if isinstance(tick,str): tick=json.loads(tick)
                assert tick["status"]=="succeeded",tick["status"]
                check,=query('specName=="movie" && attributes.tmdbId==3')
                print("Cycle",cycle+1,check["status"])
                if check["status"]=="transferred":break
        except Exception:
            print(report("media",True)[:1200])
            raise
        movie,=query('specName=="movie" && attributes.tmdbId==3')
        assert movie["status"]=="transferred",movie
        receipt,=query('specName=="deliveryReceipt" && attributes.item=="m-3"')
        assert receipt["receipt"]["manifestSha256"]==movie["sha256"]
        assert query('name=="release-choice-m-3"')[0]["mode"]=="automatic"
        state,=query('name=="media-reservations"')
        assert any(x["target"]=="m-3" and x["phase"]=="complete" for x in state["space"])
        print("SOUTH verified, reservation settled and pin closed",movie["bytes"])
    finally:
        stop(writer,service)
