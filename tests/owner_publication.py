"""Exercise a real offline media DAG with a test exception at either side of commit."""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from library_smoke import call, cli, root as source


def exercise(stage):
    work = Path(tempfile.mkdtemp(prefix="hoardarr-publication-"))
    repo = work / "control"
    print(stage, work, flush=True)
    cli(repo, "init", "--profile", "demo", "--no-pull")
    show = cli(repo, "request", "resolve", "--kind", "tv", "--query", "Hoardarr Fixture Series")
    request = cli(
        repo,
        "request",
        "submit",
        "--resolution",
        show["resolutionId"],
        "--tmdb-id",
        str(show["candidates"][0]["tmdbId"]),
        "--text",
        "Get this episode",
        "--scope",
        "episode",
        "--season",
        "1",
        "--episode",
        "2",
        "--key",
        "publication",
    )
    assert request["execution"]["status"] == "succeeded"
    library, staging = repo / "payload/library", repo / "payload/downloads"
    assert not list(library.rglob("*S01E02*.mkv"))
    print("Acquisition complete", request["requestId"], flush=True)

    def swamp(*args):
        output = subprocess.run(
            [os.environ.get("HOARDARR_SWAMP", "swamp"), *args, "--json"],
            cwd=repo,
            capture_output=True,
            text=True,
            timeout=120,
            check=True,
        )
        return json.loads(output.stdout)

    # Change only this throwaway demo's method, never a datastore file or installed runtime.
    model = repo / "extensions/models/pipeline.ts"
    assert model.is_file() and model.resolve().is_relative_to(repo)
    original = model.read_text()
    marker = "Injected offline interruption " + stage
    entry = "commit" if stage != "after" else "cleanup"
    anchor = re.search(
        r"\n    " + entry + r": \{.*?await assertLease\(ctx.repoDir, args.owner\);", original, re.S
    )
    assert anchor
    at = anchor.end()
    if stage == "between":
        at = original.index("        await transition(ctx, args.item,",original.index('await ctx.writeResource("deliveryReceipt"',at))
    guard = '\n        if (args.item.key === "e-102") throw Error("' + marker + '");'
    model.write_text(original[:at] + guard + original[at:])
    result = subprocess.run(
        [source / "bin/hoardarr", "run", "--dir", repo, "--json"],
        text=True,
        capture_output=True,
        timeout=480,
    )
    assert result.returncode != 0, result.stdout[-400:]
    # Read the workflow and method diagnostics before making any further changes.
    reports = {}
    for name in ("media", "hoardarr-delivery", "pipeline"):
        if name == "pipeline":
            report = swamp("report", "get", "@swamp/method-summary", "--model", name)
        else:
            report = swamp("report", "get", "@swamp/workflow-summary", "--workflow", name)
        reports[name] = report
        (work / (name + ".json")).write_text(json.dumps(report, indent=2))
        print(name, report["markdown"][:650], flush=True)
    assert "failed" in reports["media"]["markdown"].lower()
    assert "failed" in reports["hoardarr-delivery"]["markdown"].lower()
    assert marker in json.dumps(reports), "Review the reports before retrying"

    (path,) = library.rglob("*S01E02*.mkv")
    original_file = path.stat()
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    assert len(list(staging.rglob("*S01E02*.mkv"))) == 1
    receipt = call(repo, "files.get", subject="e-102")
    detail = call(repo, "owner.read", item="e-102")["detail"]
    if stage == "between":
        assert detail["work"]["possession"] != "verified"
        assert len(swamp("data","query",'specName=="deliveryReceipt"',"--select","content")["results"]) == 1
    elif stage == "before":
        assert not receipt and detail["work"]["phase"] == "verifying", detail
    else:
        assert len(receipt) == 1 and detail["work"]["possession"] == "verified"
        assert not detail["row"].get("cleaned")

    model.write_text(original)
    assert cli(repo, "run")["status"] == "succeeded"
    assert cli(repo, "run")["status"] == "succeeded"
    (final,) = library.rglob("*S01E02*.mkv")
    assert path == final and original_file.st_ino == final.stat().st_ino
    assert hashlib.sha256(final.read_bytes()).hexdigest() == digest
    assert not list(staging.rglob("*S01E02*.mkv"))
    (verified,) = call(repo, "files.get", subject="e-102")
    assert len(verified["files"]) == 1 and verified["files"][0]["sha256"] == digest
    if receipt:
        assert receipt[0] == verified
    detail = call(repo, "owner.read", item="e-102")["detail"]
    assert detail["row"]["cleaned"] and detail["work"]["possession"] == "verified"
    assert detail["receiptCount"] == 1 and detail["receipts"][0]["unread"]
    print(stage, "same file, one receipt and verified cleanup", digest, flush=True)
    shutil.rmtree(work)


if __name__ == "__main__":
    for boundary in sys.argv[1:] or ["before", "after"]:
        assert boundary in ("before", "between", "after")
        exercise(boundary)
