"""Exercise the board principal's real library commands against disposable media and Swamp."""
from pathlib import Path
import json
import subprocess
import tempfile
from uuid import uuid4

from library_smoke import cli

def exercise(repo):
    def board(op, **inputs):
        return cli(repo, "library", "board-call", frame={"version": 1, "op": op, "input": inputs})

    resolved = board("titles.resolve", mediaKind="tv", query="Hoardarr Fixture Series")
    candidate = resolved["candidates"][0]
    acquire = dict(key=str(uuid4()), text="Get fixture episode two", resolutionId=resolved["resolutionId"],
                   tmdbId=candidate["tmdbId"], selection=dict(scope="episode", season=1, episode=2))
    accepted = board("titles.request", **acquire)
    assert board("titles.request", **acquire)["requestId"] == accepted["requestId"]
    cli(repo, "library", "tick")
    cli(repo, "run")
    state = board("requests.get", id=accepted["requestId"])["requests"][0]
    assert state["status"] == "fulfilled", state
    matches = board("library.find", text=candidate["title"])
    episode = next(r for r in matches if "S01E02" in r["title"])
    key = episode["key"]
    new_name = "The Second Signal"
    edit = dict(subject=key, previous=episode["episodeTitle"] or "", name=new_name)
    assert board("library.rename", **edit)["name"] == new_name
    assert board("library.find", text=new_name)[0]["key"] == key
    preview = board("copies.preview", subject=key)
    assert preview["id"] and preview["files"] == 1 and preview["bytes"] > 0, preview
    removed = board("copies.remove", id=preview["id"])
    assert removed["bytesRemoved"] == preview["bytes"] and removed["status"] == "completed", removed
    assert board("copies.remove", id=preview["id"]) == removed
    copy = dict(subject=key, key=str(uuid4()))
    retry = board("copies.request", **copy)
    assert retry["count"] == 1 and retry == board("copies.request", **copy)
    cli(repo, "library", "tick")
    cli(repo, "run")
    state = board("requests.get", id=retry["id"])["requests"][0]
    assert state["status"] == "fulfilled", state
    assert not board("library.find", text=new_name)[0]["archivedAt"]
    assert len(list((Path(repo)/"payload/library").rglob("*S01E02*.mkv"))) == 1
    frame = {"version":1,"op":"copies.remove","input":{"id":preview["id"]}}
    result = subprocess.run([Path(__file__).resolve().parents[1]/"bin/hoardarr","library","adapter-call","--dir",repo],
                            input=json.dumps(frame),text=True,capture_output=True)
    assert result.returncode != 0 and "unavailable" in result.stderr
    return "Created, renamed, removed and reacquired a verified episode through the board principal"

if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="hoardarr-night-shift-") as repo:
        cli(repo, "init", "--profile", "demo", "--no-pull")
        print(exercise(repo))
