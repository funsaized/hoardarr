"""Exercise both owner choices in one offline, production-format Swamp store."""
import hashlib
import subprocess as sp
import curator_swamp as demo
from hunting import Path, broker, choose, json, query, repo, run, stop, submit, uuid

if __name__ == "__main__":
    assert not query("true")
    demo.binding = dict(installation=str(uuid.uuid4()), generation=str(uuid.uuid4()))
    Path("installation").write_text(demo.binding["installation"])
    Path("identity").write_text(demo.binding["generation"])
    sp.run(["swamp","help","report","get"], cwd=repo, check=True, stdout=sp.DEVNULL)
    demo.configure()
    run("movie-catalog","ingest",discoveries=[dict(tmdbId=4002,title="Radio Salt",year=1986,
        releaseDate="1986-01-01",overview=None,discoveredAt="2026-12-18T18:00:00Z")])
    writer = broker()
    try:
        plan = demo.submit(op="curator.compose",input=dict(version=2,subjects=["m-4002","m-4003"],
            seed="m-4001", query="",filter="",short=True,second=True,revision=1,
            text="get these, and bring me one surprise like this every Friday"))
        print(plan["library"]["choices"],flush=True)
        assert any("The Visitor" in s and "unresolved" in s for s in plan["library"]["lines"])
        assert not query('specName=="request"')
        get = demo.apply(plan,"Get once · hold Radio Salt")
        save = demo.apply(plan,"Save Friday suggestion")
        entry = demo.one('name=="media-reservations"')
        rule, = entry["desk"]["rules"]
        charge, = entry["account"]["charges"]
        assert rule["status"]=="suggestions" and rule["rule"]==save["key"]!=get["key"]
        assert charge["source"]=="direct" and charge["requestId"] == get["requestId"]
        assert charge["target"]=="m-4002" and not charge["uncertain"]
        hunt = demo.submit(op="release.review", target="m-4002", fresh=True)
        pin = choose(hunt,"choose",1)
        assert submit(pin)["state"]=="accepted"
        for _ in range(3):
            demo.workflow("media","--input","dryRun=false","--input","requestId="+get["requestId"])
            movie = demo.one('modelName=="movie-catalog" && specName=="movie"')
            print(movie["status"],movie.get("releaseName"),flush=True)
            if movie["status"] == "transferred":
                break
        assert movie["attempts"]==1 and movie["status"]=="transferred" and movie["releaseName"].endswith("-SOUTH.mkv")
        assert movie["infoHash"]==pin["infoHash"]
        request = demo.one('modelName=="requests" && specName=="request"')
        assert request["id"] == get["requestId"]
        record = demo.one('modelName=="pipeline" && specName=="deliveryReceipt"')
        path, = (repo/"payload/library").rglob("*.mkv")
        assert path.resolve().is_relative_to(repo/"payload/library") and not path.is_symlink()
        raw = path.read_bytes()
        assert raw == b"Hoardarr fixture: harmless text, not an actual media download.\n"
        sha = hashlib.sha256(raw).hexdigest()
        manifest = hashlib.sha256((sha+"  Radio Salt (1986).mkv\n").encode()).hexdigest()
        assert manifest==movie["sha256"]==record["receipt"]["manifestSha256"]
        result = demo.one('name=="media-reservations"')
        settled, = result["account"]["charges"]
        assert settled["actual"] == len(raw) == record["receipt"]["totalBytes"]
        assert result["desk"]["rules"]==[rule] and result["space"][-1]["phase"]=="complete"
        print(json.dumps(dict(request=request["id"],target=charge["target"],rule=rule["rule"],
              status=rule["status"],reserved=charge["reserved"],settled=len(raw),source="direct",
              release=movie["releaseName"],receipts=1,attempts=1,sha256=sha,manifest=manifest)))
    finally:
        stop(writer)
