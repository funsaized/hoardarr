"""Race a different local file against one of three offline deliveries."""
from durable import repo, query, Path, broker, stop
from episode_take import cli
from library_take import command,submit,uuid
from command_faults import report

library=repo/"payload/library"
staging=repo/"payload/downloads"
series="Hoardarr Fixture Series"
show=cli(repo,"request","resolve","--kind","tv","--query",series)
request=cli(repo,"request","submit","--resolution",show["resolutionId"],"--tmdb-id","1",
            "--scope","season","--season","1","--key","mixed","--text","First season")
assert request["execution"]["status"]=="succeeded"
path=library/"TV"/(series+" (2026)")/"Season 01"/(series+" - S01E02 - Fixture 1-2.mkv")
path.parent.mkdir(parents=True,exist_ok=True)
with path.open("xb") as file:
    file.write(b"other bytes")
for i in range(3):
    try:
        result=cli(repo,"request","run","--id",request["requestId"])
        assert result["execution"]["status"]=="succeeded"
    except Exception:
        print(report("media",True)[:900])
        raise
    rows=query('modelName=="episode-catalog" && specName=="episode"')
    print([(r["tmdbEpisodeId"],r["status"],r.get("error")) for r in rows])
    if sum(r.get("localCleanedAt") is not None for r in rows)==2:
        break
bad,=[r for r in rows if r["tmdbEpisodeId"]==102]
assert bad["error"] and not bad["transferredAt"] and not bad["localCleanedAt"]
assert path.read_bytes()==b"other bytes"
assert len(list(staging.rglob("*S01E02*.mkv")))==1
assert {r["item"] for r in query('specName=="deliveryReceipt"')}=={"e-2","e-103"}
stat=library.stat()
Path("library-volume").write_text(f"{stat.st_dev}:{stat.st_ino}")
for file in ("installation","identity"):
    Path(file).write_text(str(uuid.uuid4()))
writer=broker()
try:
    case=submit({**command(),"target":"e-2"})["library"]
    assert not case["choices"] and any("escalate to operator" in s for s in case["lines"])
    print("Conflict retained, staging intact, two independent deliveries, episode escalated.")
finally:
    stop(writer)
