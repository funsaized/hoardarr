#!/usr/bin/python3
"""Two independent callers share one durable request and a receipt-verified fixture episode."""
import json
from pathlib import Path
import subprocess
import tempfile
from uuid import uuid4

root = Path(__file__).resolve().parents[1]
def cli(repo, *args, frame=None):
    process = subprocess.run([root / "bin/hoardarr", *args, "--dir", repo, "--json"],
                             input=json.dumps(frame) if frame else None, text=True,
                             capture_output=True, timeout=300, check=False)
    if process.returncode:
        if args[:1] == ("run",):
            report = subprocess.run(
                ["swamp", "report", "get", "@swamp/workflow-summary", "--workflow", "media", "--json"],
                cwd=repo, capture_output=True, text=True, timeout=60,
            )
            # These fixtures live in TemporaryDirectory. Keep the diagnostics
            # in the private test output before the synthetic checkout expires.
            print(report.stdout or report.stderr, flush=True)
        raise RuntimeError(process.stderr[-1500:])
    return json.loads(process.stdout)

def call(repo, op, **inputs):
    return cli(repo, "library", "call", frame={"version": 1, "op": op, "input": inputs})

def exercise(repo):
    request = dict(key=str(uuid4()), text="Get Hoardarr Fixture Series S01E02")
    saved = call(repo, "messages.put", **request)
    assert saved == call(repo, "messages.put", **request)
    claim = call(repo, "work.claim", id=saved["id"])
    answer = call(repo, "titles.resolve", mediaKind="tv", query="Hoardarr Fixture Series")
    candidate = answer["candidates"][0]
    proposal = dict(kind="request", proposal=dict(resolutionId=answer["resolutionId"],tmdbId=candidate["tmdbId"],
                                                  selection=dict(scope="episode",season=1,episode=2)))
    call(repo, "work.reply", id=saved["id"], token=claim["token"], reply=proposal)
    accepted = call(repo, "requests.accept", id=saved["id"])
    assert accepted == call(repo, "requests.accept", id=saved["id"])
    cli(repo, "library", "tick")
    cli(repo, "run")
    result = call(repo, "requests.get", id=accepted["requestId"])["requests"][0]
    assert result["status"] == "fulfilled" and result["delivered"] == 1, result
    assert call(repo, "messages.get", id=saved["id"])["requestId"] == accepted["requestId"]
    paths=list((Path(repo)/"payload/library").rglob("*S01E02*.mkv"))
    assert len(paths)==1,paths
    return paths[0].name

if __name__=="__main__":
    with tempfile.TemporaryDirectory(prefix="hoardarr-library-smoke-") as repo:
        cli(repo,"init","--profile","demo","--no-pull")
        print(exercise(repo))
