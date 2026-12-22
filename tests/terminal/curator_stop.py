"""Race a reviewed pause against the real requests writer, then revoke and replay."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import subprocess as sp
import curator_swamp as demo
from hunting import Path, broker, call, json, query, repo, report, run, stop, uuid


def pause():
    response = demo.review("friday")
    i = response["library"]["choices"].index("Pause Fridays")
    frame = dict(**demo.binding, v=2, key=str(uuid.uuid4()), op="curator.apply",
                 review=response["key"], choice=i, ifMatch=response["slots"][i])
    barrier.wait(timeout=60)
    result = call(frame)
    if result["state"] == "unknown":
        print(report("requests")[-1400:])
    assert result["state"] in ("accepted","rejected"), result["state"]
    return result["state"]


def publish():
    barrier.wait(timeout=60)
    run("requests", "publishBrief", run=run_id)


if __name__ == "__main__":
    assert not query("true")
    demo.binding = dict(installation=str(uuid.uuid4()), generation=str(uuid.uuid4()))
    Path("installation").write_text(demo.binding["installation"])
    Path("identity").write_text(demo.binding["generation"])
    sp.run(["swamp","help","report","get"], cwd=repo, check=True, stdout=sp.DEVNULL)
    demo.configure()
    writer = broker()
    try:
        key = demo.grant()
        run("requests","dueBrief")
        run_id = demo.one('specName=="briefRun"')["id"]
        run("brief-research","collect",run=run_id)
        barrier = Barrier(2)
        with ThreadPoolExecutor(max_workers=2) as pool:
            result = pool.submit(pause)
            publish()
            status = result.result()
        accepted = query('specName=="request"')
        assert len(accepted) <= 1
        if status == "rejected":
            assert accepted, "Pause unexpectedly stale"
            demo.apply(demo.review("friday"),"Pause Fridays")
        else:
            assert not accepted
        entry = demo.one('name=="media-reservations"')
        assert entry["desk"]["rules"][-1]["status"] == "paused"
        if accepted:
            assert demo.check_charge()[1]["rule"] == key
        else:
            assert not entry["account"]["charges"]
        demo.apply(demo.review("friday"),"Revoke Fridays")
        run("requests","publishBrief",run=run_id)
        run("requests","dueBrief")
        final = demo.one('name=="media-reservations"')
        assert final["desk"]["rules"][-1]["status"] == "revoked"
        assert final["account"] == entry["account"] and query('specName=="request"') == accepted
        assert not list((repo/"payload").rglob("*.mkv"))
        print(json.dumps(dict(pause=status, requests=len(accepted), revoked=True, replayEffects=0)))
    finally:
        stop(writer)
