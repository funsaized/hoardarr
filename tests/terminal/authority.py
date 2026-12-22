"""An existing v1 operator rule in an offline fixture with no scheduled or provider work."""
from matrix import (sys, uuid, seed, read, write, reject, cmd, owner, running, query, Owner, ESC)


def verify(reader):
    rid=str(uuid.uuid4())
    settings=dict(text="Existing Friday mysteries",cadence="friday",timezone="America/New_York",
                  region="US",limit=1,acquisition="automatic")
    rule=owner("briefs.save",id=rid,revision=0,settings=settings)["brief"]
    assert rule["actor"]=="operator" and rule["revision"]==1
    with running(reader):
        info=read("authority.get")
        assert info["unpaused"]==1 and info["paused"]==0 and info["grants"]==0
        row,=info["rows"]
        assert row["id"]==rid and row["brief"]==rule
        assert not info["schedule"] and info["policy"]["modelMicros"]==0
        assert not info["policy"]["automatic"] and not info["identity"]
        assert cmd("authority.get",{"offset":-1})["error"]
        p=Owner("authority.cast","Review a previous permission and pause it without changing scope")
        try:
            p.launch("limits")
            p.see("L","1 unpaused automatic")
            p.select("Existing Friday","Open current brief")
            p.select("Open current brief","Criteria and permission")
            p.cell("Review automatic permission")
            p.select("Review automatic permission","Permission held")
            p.see(ESC,"Criteria and permission")
            p.select("Pause","Stop future editions")
            p.commit()
            p.leave()
        finally:p.close()
        after=read("authority.get")
        current,=after["rows"]
        assert after["unpaused"]==0 and after["paused"]==1
        assert current["brief"]["settings"]==rule["settings"] and current["brief"]["revision"]==2
        assert current["brief"]["actor"]=="terminal-owner"
        reject("briefs.save",dict(id=rid,revision=2,settings=settings))
        for op in ("briefs.resume","briefs.run"):
            key=reject(op,dict(id=rid,revision=2))
            block=read("operations.status",key=key)["result"]
            assert block["error"]=="blocked" and block["evidence"]["state"]=="paused"
    with running(reader,False):
        assert read("authority.get")["rows"]==after["rows"]
        versions=query('modelName=="requests" && specName=="briefRevision" && attributes.id=="'+rid+'"')
        assert [(b["revision"],b["actor"]) for b in sorted(versions,key=lambda b:b["revision"])]==[(1,"operator"),(2,"terminal-owner")]
        assert not query('modelName=="requests" && specName in ["request","briefRun","reservation"]')
    print("Legacy rule frozen, 1 explicit pause, intact revisions and issuers, no activation or request.",flush=True)

if __name__=="__main__":
    seed()
    verify(sys.argv[1])
