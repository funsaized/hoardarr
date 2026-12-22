"""Isolated Swamp contention tests. Closed bids and quotes cannot authorize a download."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import subprocess as sp
from hunting import Path, json, query, repo, report, run, uuid
from hunt_switch import sw


def bid(target, source):
    d = dict(attempt=str(uuid.uuid4()), target="m-"+str(target), source=source, estimate=100)
    if source in ("digital", "feed"):
        d["region"] = "US"
    return d


def compete(d):
    run("requests", "reserveMedia", operation="forecast", attempt=d["attempt"])


def read():
    entry, = query('name=="media-reservations"')
    return entry


def quote(key):
    try:
        run("requests", "curatorMeter", key=key,
            quote=dict(input=1, inputRate=2, output=2, outputRate=2))
        return True
    except sp.CalledProcessError:
        assert "Model spend held" in report("requests")
        return False


if __name__ == "__main__":
    assert not query("true")
    sp.run(["swamp","help","report","get"], cwd=repo, check=True, stdout=sp.DEVNULL)
    for name in ("identity", "installation"):
        Path(name).write_text(str(uuid.uuid4()))
    sources = ["brief", "digital", "feed", "direct"]
    unique = [bid(i+1, source) for i, source in enumerate(sources)]
    aliases = [[bid(i, source) for source in sources] for i in range(1, 4)]
    d = sw("behavior", "get", "requests")
    head = {k:d[k] for k in ("id","name","type","typeVersion","version","tags") if k in d}
    g = d["globalArguments"]
    g["curator"]["policy"] = dict(modelMicros=6, perCall=6)
    expires = datetime.now(timezone.utc)+timedelta(minutes=8)
    g["huntSettings"]["forecast"] = dict(limits=dict(count=1, weekly=200, film=200, regional=1),
        bids=unique+sum(aliases, []), expires=expires.isoformat().replace("+00:00","Z"), paused=False)
    sw("behavior","edit","requests",frame=dict(**head, methods={}, globalArguments=g))
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(compete, unique))
        book = read()["account"]
        assert sorted(x["decision"] for x in book["decisions"]) == ["count","count","reserved","reserved"]
        winner, = [c for c in book["charges"] if c["source"] != "direct"]
        assert winner["reserved"] == 200 and len(book["charges"]) == 2
        list(pool.map(compete, aliases[int(winner["target"][2:])-1]))
        shared = read()["account"]
        assert shared["charges"] == book["charges"]
        assert [d["decision"] for d in shared["decisions"][4:]] == ["shared"]*4
        list(pool.map(compete, unique))
        assert read()["account"] == shared
        print(json.dumps(shared), flush=True)
        assert sum(pool.map(quote, [str(uuid.uuid4()), str(uuid.uuid4())])) == 1
    cost, = read()["desk"]["costs"]
    assert cost["maximum"] == 6
    run("requests","curatorMeter",key=cost["key"])
    assert read()["desk"]["costs"][0]["unknown"]
    assert not quote(str(uuid.uuid4()))
    assert not query('specName=="request"') and not list((repo/"payload").rglob("*.mkv"))
    print("One of two quotes held six units, unknown settlement blocked reuse, no dispatch")
