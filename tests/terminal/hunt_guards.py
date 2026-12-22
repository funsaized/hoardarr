"""A real choice competes with the media lease and an episode that claims the same hash."""
from hunting import (broker,call,choose,command,query,run,seed,start,stop,submit,sys,uuid)
from command_faults import inject,report

seed()
service=start(sys.argv[1])
writer=broker()
try:
    prior=submit(command(fresh=False))
    hold=choose(prior,"hold")
    restore=inject("_lib/hunt_review.ts",'await ctx.writeResource("releaseChoice", choiceName, choice);',
                   "after durable choice")
    try:
        assert call(hold)["state"]=="unknown"
        assert "after durable choice" in report("requests")
        status={k:hold[k] for k in ("v","installation","generation","key")}
        assert call(dict(status,op="command.status"))["state"]=="reserved"
    finally:
        restore()
    assert submit(hold)["outcome"]=="Recovered · hold"
    owner=str(uuid.uuid4())
    run("coordinator","acquire",owner=owner)
    run("pipeline","plan",owner=owner,phase="submit")
    work,=query('name=="work-current"')
    assert not work["additions"]
    blocked=submit(command(fresh=False))
    assert "busy" in submit(choose(blocked,"automatic"))["outcome"]
    run("coordinator","release",owner=owner)
    assert submit(choose(blocked,"automatic"))["state"]=="accepted"
    reviewed=submit(command(fresh=True))
    south=choose(reviewed,"choose",1)
    run("episode-catalog","select",items=[dict(tmdbEpisodeId=105,releases=[dict(
        infoHash=south["infoHash"].upper(),source="Pier",seeders=29,sizeBytes=123,
        name="North.Quay.S01E05.1080p.WEB-DL.mkv")])])
    assert submit(south)["state"]=="rejected"
    changed=submit(command(fresh=True))
    selected=next(x for x in changed["hunt"]["rows"] if x["infoHash"]==south["infoHash"])
    assert "already-claimed" in selected["reasons"]
    assert submit(dict(south,key=str(uuid.uuid4()),review=changed["key"],
                       edition=changed["hunt"]["edition"],ifMatch=changed["hunt"]["ifMatch"]))["state"]=="rejected"
    movie,=query('specName=="movie"')
    assert movie["attempts"]==0 and movie["infoHash"]=="a"*40
    print("Recovered hold, no submit, lease fence, explicit unlock, overlapping hash fenced")
finally:
    stop(writer,service)
