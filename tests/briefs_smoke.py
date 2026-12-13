"""Exercise the durable Friday brief and movie delivery against offline fixture providers."""
from pathlib import Path
import subprocess
import tempfile
from uuid import uuid4

from library_smoke import call, cli


def exercise(repo):
    def run(command, *args):
        process = subprocess.run(
            ["swamp", command, *args, "--json"], cwd=repo, capture_output=True, text=True,
            timeout=90,
        )
        if process.returncode:
            report = subprocess.run(
                ["swamp", "report", "get", "@swamp/workflow-summary", "--workflow", "hoardarr-briefs", "--json"],
                cwd=repo, capture_output=True, text=True, timeout=60,
            )
            raise RuntimeError(process.stdout + process.stderr + report.stdout + report.stderr)
        return process

    id = str(uuid4())
    settings = dict(text="Friday Korean thrillers under two hours", cadence="friday",
                    timezone="America/New_York", region="US", language="Korean", maxMinutes=119,
                    genres=["Thriller"], limit=3)
    saved = call(repo, "briefs.save", id=id, revision=0, settings=settings)
    assert saved["brief"]["settings"]["acquisition"] == "suggestions"
    assert call(repo, "briefs.save", id=id, revision=0, settings=settings) == saved
    cli(repo, "run")
    cli(repo, "run")
    key = str(uuid4())
    queued = call(repo, "briefs.run", id=id, revision=1, key=key)
    assert call(repo, "briefs.run", id=id, revision=1, key=key) == queued
    run("workflow", "validate", "hoardarr-briefs")
    run("workflow", "run", "hoardarr-briefs")
    reading = call(repo, "briefs.get", id=id)
    # On Friday after 10 am, dueBrief may enqueue today's scheduled occurrence
    # behind this manual run. Check the requested occurrence, not the newest row.
    manual = [r for r in reading["runs"] if r["occurrence"] == "manual-" + key]
    assert len(manual) == 1 and manual[0]["state"] == "complete", reading["runs"]
    result = manual[0]
    scheduled = [r for r in reading["runs"] if r["occurrence"].startswith("friday-")]
    if scheduled:
        assert len(scheduled) == 1 and scheduled[0]["id"] != result["id"]
        run("workflow", "run", "hoardarr-briefs")
        reading = call(repo, "briefs.get", id=id)
        assert len(reading["runs"]) == 2 and all(r["state"] == "complete" for r in reading["runs"])
    local = next(p for p in result["picks"] if p["title"] == "Hoardarr Demo")
    new = next(p for p in result["picks"] if p["year"] == 2025)
    older = next(p for p in result["picks"] if p["year"] == 2008)
    assert local["local"] and new["eligible"] and not older["eligible"], result
    assert not reading["decisions"]
    selection = dict(run=result["id"], pick=new["id"])
    passing = call(repo, "briefs.decide", **selection, decision="pass")
    assert passing["decision"] == "pass"
    undo = call(repo, "briefs.decide", **selection, decision="undo", revision=1)
    assert undo["revision"] == 2
    kept = call(repo, "briefs.decide", **selection, decision="save", revision=2)
    assert not kept.get("requestId")
    accepted = call(repo, "briefs.decide", **selection, decision="get", revision=3)
    assert call(repo, "briefs.decide", **selection, decision="get", revision=3) == accepted
    cli(repo, "library", "tick")
    cli(repo, "run")
    request = call(repo, "requests.get", id=accepted["requestId"])["requests"][0]
    assert request["status"] == "fulfilled" and request["delivered"] == 1, request
    delivered = call(repo, "library.find", text="Friday Signal")
    assert len(delivered) == 1 and delivered[0]["deliveredAt"], delivered
    assert len(list((Path(repo) / "payload/library").rglob("*Friday Signal*2025*.mkv"))) == 1
    changed = call(repo, "briefs.save", id=id, revision=1, settings={**settings, "limit": 1})
    paused = call(repo, "briefs.pause", id=id, revision=2, key=str(uuid4()))
    assert changed["brief"]["revision"] == 2 and paused["brief"]["paused"]
    assert paused["runs"][0]["brief"]["revision"] == 1
    print("The offline Friday brief recognized a local file and delivered an exact movie without TMDB.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="hoardarr-briefs-") as repo:
        cli(repo, "init", "--profile", "demo", "--no-pull")
        exercise(repo)
