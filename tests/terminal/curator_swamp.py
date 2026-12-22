"""Run via milestone3.py only. Use a fresh Swamp demo and the authenticated command broker."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
from hunting import Path, broker, call, json, query, repo, report, run, stop, uuid
import subprocess as sp
from hunt_switch import sw


def one(predicate):
    row, = query(predicate)
    return row


def workflow(name, *args):
    try:
        result = sw("workflow", "run", name, *args)
        assert result["status"] == "succeeded"
        print(name, result["status"], flush=True)
    except Exception:
        print(report(name, True)[-1800:])
        raise


def configure():
    # Scale free-space thresholds for the disposable RAM volume only.
    definition = sw("behavior", "get", "requests")
    head = {k:definition[k] for k in ("id","name","type","typeVersion","version","tags") if k in definition}
    g = definition["globalArguments"]
    assert g["huntSettings"]["staging"] == str(repo/"payload/downloads")
    assert g["libraryRoot"] == str(repo/"payload/library")
    cfg = g["curator"]
    print("demo sources",cfg["enabled"],cfg["regional"],len(cfg["feeds"]))
    g["huntSettings"]["floor"] = 64 << 20
    cfg["policy"] = dict(reviews=True,automatic=True,common=cfg["regional"]+1,
                         weeklyBytes=(cfg["regional"]+1)*2**32,filmBytes=2**32,
                         guard=dict(floor=64 << 20,buffer=32 << 20,parallel=2))
    sw("behavior","edit","requests",frame=dict(**head,methods={},globalArguments=g))


def submit(**fields):
    command = dict(v=2, key=str(uuid.uuid4()), **binding, **fields)
    result = call(command)
    if result["state"] == "unknown":
        print(report("requests")[-1500:])
    assert result["state"] in ("review","accepted"), result["state"]
    return result


def apply(review, label):
    i = review["library"]["choices"].index(label)
    return submit(op="curator.apply", review=review["key"], choice=i, ifMatch=review["slots"][i])


def review(section):
    response = submit(op="curator.review",section=section)
    print(section, response["library"]["choices"], flush=True)
    return response


def grant():
    key = "Authorize Fridays + one now"
    assert key not in review("friday")["library"]["choices"]
    for _ in range(12):
        legacy = review("legacy")
        choices = [c for c in legacy["library"]["choices"] if c.startswith("Review source ")]
        if not choices:
            break
        apply(legacy, choices[0])
    friday = review("friday")
    print(friday["library"]["lines"])
    accepted = apply(friday, key)
    assert not query('specName=="request"')
    return accepted["key"]


def check_charge():
    state = one('name=="media-reservations"')
    charge, = state["account"]["charges"]
    request = one('modelName=="requests" && specName=="request"')
    assert request["discovery"]["automatic"] and request["discovery"]["actor"] == "automation"
    assert charge["requestId"] == request["id"] and charge["rule"] == request["discovery"]["brief"]
    assert charge["reserved"] == 2**32 and not charge["uncertain"] and charge["source"] == "brief"
    assert charge["target"] == "m-"+str(request["intent"]["media"]["tmdbId"])
    return request, charge


def check_delivery():
    req, charge = check_charge()
    record = one('modelName=="pipeline" && specName=="deliveryReceipt"')
    movie = one('modelName=="movie-catalog" && specName=="movie"')
    assert record["item"] == charge["target"]
    receipt = record["receipt"]
    entry, = record["manifest"]["entries"]
    path, = (repo/"payload/library").rglob("*.mkv")
    assert path.resolve().is_relative_to(repo/"payload/library") and not path.is_symlink()
    raw = path.read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    manifest = hashlib.sha256((sha+"  "+entry["relativePath"]+"\n").encode()).hexdigest()
    assert raw == b"Hoardarr fixture: harmless text, not an actual media download.\n"
    assert len(raw) == charge["actual"] == movie["bytes"] == entry["bytes"] == receipt["totalBytes"]
    assert sha == entry["sha256"] and manifest == movie["sha256"] == receipt["manifestSha256"]
    assert receipt["destination"] == movie["remotePath"] and movie["attempts"] == 1
    assert movie["status"] == "transferred" and receipt["verifiedAt"] == movie["transferredAt"]
    assert one('name=="media-reservations"')["space"][-1]["phase"] == "complete"
    assert len(req["targets"]) == 1
    return dict(attempts=movie["attempts"],grant=charge["rule"],request=req["id"],target=charge["target"],
                actor=req["discovery"]["actor"],reserved=charge["reserved"],settled=len(raw),
                verified=receipt["verifiedAt"],sha256=sha,manifest=manifest,receipts=1)


if __name__ == "__main__":
    assert not query("true")
    binding = dict(installation=str(uuid.uuid4()),generation=str(uuid.uuid4()))
    Path("installation").write_text(binding["installation"])
    Path("identity").write_text(binding["generation"])
    sp.run(["swamp","help","report","get"],cwd=repo,check=True,stdout=sp.DEVNULL)
    run("fixture","inspectPayload",reservation=2**32,files=[2**32+1])
    assert "exceeds" in one('name=="payload-check"')["hold"]
    assert not list((repo/"payload").rglob("*.mkv"))
    configure()
    writer = broker()
    try:
        key = grant()
        workflow("hoardarr-briefs")
        scheduled = one('specName=="briefRun"')
        print("schedule",scheduled["occurrence"],scheduled["state"],len(scheduled["picks"]),scheduled.get("note"))
        req, charge = check_charge()
        assert charge["rule"] == key and "actual" not in charge
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _:run("requests","publishBrief",run=scheduled["id"]),range(2)))
        assert check_charge() == (req, charge)
        apply(review("friday"),"Revoke Fridays")
        workflow("hoardarr-briefs")
        assert one('name=="media-reservations"')["desk"]["rules"][-1]["status"]=="revoked"
        assert check_charge() == (req, charge)
        for _ in range(3):
            workflow("media","--input","dryRun=false","--input","requestId="+req["id"])
            movie = one('modelName=="movie-catalog" && specName=="movie"')
            print("catalog",movie["status"],movie.get("error"))
            if movie["status"]=="transferred":
                break
        print(json.dumps(check_delivery()),flush=True)
    finally:
        stop(writer)
