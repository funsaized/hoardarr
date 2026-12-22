"""Real adapter, terminal approvals and follow membership in an isolated demo."""
from matrix import (sys, json, seed, read, write, reject, cmd, adapter, running, cli, repo,
                    query, sp, record, report, transfers)


def decisions():
    idea = write("messages.put", dict(text="Could you suggest a weekly rule?", subject="m-3"))
    claim = adapter("work.claim", id=idea["id"])
    answer = dict(id=idea["id"], token=claim["token"],
                  reply=dict(kind="question",text="How about Fridays?",choices=[]),
                  drafts=[dict(kind="brief",settings=dict(text="Suggest three mysteries every Friday",
                              cadence="friday",timezone="America/New_York"))])
    review = adapter("work.reply", **answer)
    assert review == adapter("work.reply", **answer)
    step, = review["plan"]
    assert step["proposal"]["settings"]["acquisition"] == "suggestions"
    assert "token" not in read("messages.get", id=idea["id"])
    result = write("messages.decide",dict(id=idea["id"],slot=0,revision=step["revision"],
                         choice=dict(kind="cancel")),conflict=True)
    assert result["plan"][0]["result"] == "cancelled" and not read("briefs.list")
    record("declined",idea["id"],"no brief authorized","one cancellation")
    text = "Get Fixture S01E02"
    saved = write("messages.put",dict(text=text))
    sp.check_call([cli,"library","tick","--json"],cwd=repo,stdout=sp.DEVNULL)
    question=read("messages.get",id=saved["id"])
    assert question["state"]=="question",question
    assert not query('modelName=="requests"&&specName in ["resolution","request"]')
    step, = question["plan"]
    assert not step.get("requestId")
    resolution=write("titles.resolve",dict(mediaKind="tv",query="Fixture"))
    assert sorted(c["year"] for c in resolution["candidates"])==[2004,2026]
    chosen=next(c for c in resolution["candidates"] if c["year"]==2026)
    proposal=dict(resolutionId=resolution["resolutionId"],tmdbId=chosen["tmdbId"],
                  selection=dict(scope="episode",season=1,episode=2))
    params=dict(id=saved["id"],slot=0,revision=step["revision"],choice=dict(kind="title",proposal=proposal))
    reject("messages.decide",dict(params,choice=dict(kind="title",proposal=dict(proposal,defer=True))))
    result=write("messages.decide",params,conflict=True)
    assert result["plan"][0]["result"]=="accepted"
    rid=result["plan"][0]["requestId"]
    assert read("messages.get",id=saved["id"])["plan"][0]["requestId"]==rid
    record("accepted",rid,"defer denied","one terminal decision after local ambiguity")
    return rid


def follow():
    resolved=write("titles.resolve",dict(query="Hoardarr Fixture Series",mediaKind="tv"))
    request=write("titles.request",dict(resolutionId=resolved["resolutionId"],
        tmdbId=resolved["candidates"][0]["tmdbId"],text="Through finale of season one",
        selection=dict(scope="through-finale",season=1)))
    rid=request["requestId"]
    def status():
        return read("requests.get",id=rid)["requests"][0]
    before=status()
    assert before["following"]
    if not before["expanded"]:
        write("operations.run")
        before=status()
    assert before["expanded"] and before["total"]>=1
    members=[r["key"] for r in before["items"]]
    assert len(members)==before["total"]
    write("follows.finale",dict(id=rid,revision=before["revision"],episode=999))
    after=status()
    assert after["following"] and after["revision"]!=before["revision"]
    assert after["finale"]["episode"]==999 and after["finale"]["actor"]=="terminal-owner"
    assert [r["key"] for r in after["items"]]==members
    write("follows.stop",dict(id=rid,revision=after["revision"]))
    end=status()
    assert not end["following"] and end["endReason"]=="stopped"
    assert [r["key"] for r in end["items"]]==members
    assert adapter("requests.get",id=rid)["requests"][0]==end
    record("follow",members,"no expansion after stop","finale and committed members preserved")


def check():
    seed()
    with running(sys.argv[1]):
        current=read("service.health")
        assert current["catalog"]=="current" and current["commands"] and current["reader"]=="companion", current
        assert current["protection"]["state"]=="not applicable" and current["sample"]=="not configured"
        assert cmd("service.health",dict(reset=True)).get("error")
        rid=decisions()
        history=read("operations.list",subject="m-3")
        assert history["total"]==1 and history["rows"][0]["op"]=="messages.put", history
        assert read("operations.list",subject="m-4")["total"]==0
        assert "error" in cmd("operations.list",dict(subject="m-3/../"))
        assert read("operations.status",key=history["rows"][0]["key"])["state"]=="complete"
        record("health",current["catalog"],"service mutation denied","filtered command history")
        transfers(rid)
        follow()


if __name__=="__main__":
    check()
