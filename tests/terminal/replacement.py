"""Wrong-release barrier and prior verified evidence using installed typed actions."""
from matrix import (sys, sp, json, repo, running, write, read, cmd, query, reject, record, hashlib)
from pathlib import Path


def check(reader):
    (repo/"payload/downloads").mkdir(parents=True,exist_ok=True)
    (repo/"payload/library").mkdir(parents=True,exist_ok=True)
    with running(reader):
        q=write("titles.resolve",dict(query="Hoardarr Requested",mediaKind="movie"))
        c,=q["candidates"]
        assert c["tmdbId"]==3
        rid=write("titles.request",dict(resolutionId=q["resolutionId"],tmdbId=3,
                       text="Get Hoardarr Requested",selection=dict(scope="movie")))["requestId"]
        def current():
            r,=read("requests.get",id=rid)["requests"]
            return r
        for _ in range(4):
            if current()["status"]=="fulfilled":
                break
            write("operations.run")
        assert current()["status"]=="fulfilled"
        item,=current()["items"]
        digest=item["infoHash"]
        receipt,=read("files.get",subject="m-3")
        entry,=receipt["files"]
        file=repo/"payload/library"/receipt["dir"]/entry["path"]
        def verify():
            assert file.is_file() and file.resolve()==file
            assert file.stat().st_size==entry["bytes"]
            assert hashlib.sha256(file.read_bytes()).hexdigest()==entry["sha256"]
            assert read("files.get",subject="m-3")==[receipt]
        verify()
        detail=read("owner.read",item="m-3")["detail"]
        assert detail["row"]["replacementRequest"]==rid and any(
             a["action"]=="replace" and not a.get("disabled") for a in detail["work"]["actions"]),detail["work"]
        reject("operations.replace",dict(id=rid,hash="unknown"))
        reject("operations.confirm",dict(id=42,review="tracked-"+"a"*32+"-status",
               revision="2026-01-01T00:00:00.000Z"))
        for action in ["pause","resume","reseed","retry","recheck"]:
            extra=dict(control="b"*64) if action in ["pause","resume","reseed"] else {}
            reject("operations.resolve",dict(target="m-3",action=action,
                   revision="2026-01-01T00:00:00.000Z" if action=="retry" else digest,**extra))
        result=write("operations.replace",dict(id=rid,hash=digest),conflict=True)
        assert result["replacementStatus"]=="awaiting-archive",result
        assert current()["items"][0]["state"]=="awaiting-archive"
        verify()
        movie,=query('modelName=="movie-catalog" && specName=="movie" && attributes.tmdbId==3')
        assert movie["infoHash"]==digest and movie["attempts"]==1
        assert not query('modelName=="archives"')
        record("replace",digest,"unsafe selectors and non-enrolled controls denied",
               "one attempt, file and receipt unchanged; separate archive required")


if __name__=="__main__":
    check(sys.argv[1])
