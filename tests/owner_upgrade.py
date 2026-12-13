"""Upgrade a demo created by the previous checkout. Never accept an installed project as a target."""

import collections
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from uuid import uuid4

previous = Path(sys.argv[1]).resolve()
current = Path(__file__).resolve().parents[1]
astra = "version: 2026.12.11.1" in (previous / "manifest.yaml").read_text().splitlines()
old_environment = os.environ.copy()
if "HOARDARR_PREVIOUS_SWAMP" in old_environment:
    old_environment["HOARDARR_SWAMP"] = old_environment.pop("HOARDARR_PREVIOUS_SWAMP")
root = Path(tempfile.mkdtemp(prefix="hoardarr-upgrade-"))
repo = root / "control"
before, after, generation = root / "before", root / "after", root / "generation"
print("Disposable upgrade", root, flush=True)


def cli(source, *args, frame=None):
    result = subprocess.run(
        [source / "bin/hoardarr", *args, "--dir", repo, "--json"],
        env=old_environment if source == previous else os.environ,
        input=json.dumps(frame) if frame else None,
        text=True,
        capture_output=True,
        timeout=480,
    )
    if result.returncode:
        raise RuntimeError(result.stderr[-1000:])
    return json.loads(result.stdout)


def old(*args):
    return cli(previous, *args)


def new(*args):
    return cli(current, *args)


def call(source, op, **input):
    return cli(source, "library", "call", frame={"version": 1, "op": op, "input": input})


def records(directory):
    index = json.loads((directory / "export.json").read_text())
    return {(r["group"], r["key"]): r["value"] for r in index["records"]}


def compare_reading():
    # Apply the same read-only projection to both generations. Check the
    # installed limits as well as the owner's saved values in the export.
    data = call(current, "owner.read", view="requests", item="e-102")
    policy = data["rules"]
    policy.pop("checkedAt")
    assert policy["owner"] is None and policy["admission"] == "open"
    assert policy["searches"] >= 1 and policy["downloads"] >= 1
    assert data["summary"]["decisions"] >= 1 and data["total"] == 2
    detail = data["detail"]
    assert detail["row"]["state"] == "downloading" and detail["row"]["hash"]
    assert detail["intentCount"] == 2 and detail["receiptCount"] == 0
    return policy, detail["row"], sorted(r["id"] for r in detail["intents"])


def interrupt_upgrade():
    # Only this process and the child it waits for own this new demo directory.
    # Astra already has the new HTML. Interrupt after replacing a changed script.
    asset = "deploy/board/board.js" if astra else "deploy/board/index.html"
    script = r"""
import { applyTransaction, recoverApplyTransaction } from "./src/transaction.ts";
import { readConfig } from "./src/config.ts";
import { strict as assert } from "node:assert";
const [repo, journalRoot, owner, asset, interrupted] = Deno.args;
const file = repo + "/" + asset;
const config = await readConfig(repo + "/hoardarr.yaml");
assert.equal(config.profile, "demo");
assert.equal(config.guest, undefined);
if (!interrupted) {
  await applyTransaction(repo, async () => {
    await Deno.copyFile(asset, file);
    Deno.exit(88);
  }, { journalRoot, owner });
} else {
  assert.equal(interrupted, "88");
  for await (const entry of Deno.readDir(journalRoot)) {
    const path = journalRoot + "/" + entry.name;
    if (JSON.parse(await Deno.readTextFile(path + "/journal.json")).owner !== owner) continue;
    await recoverApplyTransaction(repo, path, {
      owner, externalManaged: [], verifyNoWriters: async () => assert.equal(interrupted, "88"),
    });
  }
}
"""
    page = repo / asset
    original = page.read_bytes()
    command = [
        os.environ.get("HOARDARR_DENO", "deno"),
        "eval",
        script,
        str(repo),
        str(root / "journals"),
        str(uuid4()),
        asset,
    ]
    exited = subprocess.run(command, cwd=current, timeout=120)
    assert exited.returncode == 88 and page.read_bytes() != original
    subprocess.run([*command, str(exited.returncode)], cwd=current, check=True, timeout=120)
    assert page.read_bytes() == original
    print("Recovered the previous assets after exit 88", flush=True)


old("init", "--profile", "demo", "--no-pull")
# Vary only the disposable offline provider. The queue, checks, requests and files use real writers.
provider = repo / "extensions/models/fixture_provider.ts"
fixture = provider.read_text()
for a, b in [
    ('kind: "seed",', 'kind: name.includes("S01E02") ? "download" : "seed",'),
    (
        'status: "seed-stopped",',
        'status: name.includes("S01E02") ? "downloading" : "seed-stopped",',
    ),
    ("progress: 100,", 'progress: name.includes("S01E02") ? 45 : 100,'),
]:
    assert fixture.count(a) == 1
    fixture = fixture.replace(a, b)
provider.write_text(fixture)
show = old("request", "resolve", "--kind", "tv", "--query", "Hoardarr Fixture Series")
selection = (
    "request",
    "submit",
    "--resolution",
    show["resolutionId"],
    "--tmdb-id",
    str(show["candidates"][0]["tmdbId"]),
)
partial = old(
    *selection,
    "--text",
    "Get this episode",
    "--scope",
    "episode",
    "--season",
    "1",
    "--episode",
    "2",
    "--key",
    "one",
)
assert partial["execution"]["status"] == "succeeded"
follow = old(
    *selection,
    "--text",
    "Keep the season",
    "--scope",
    "through-finale",
    "--season",
    "1",
    "--key",
    "two",
)
assert follow["execution"]["status"] == "succeeded"
old("run")
old("run")
settings = dict(
    text="Mysteries every Friday" if astra else "Weekly mysteries",
    cadence="friday",
    timezone="America/New_York",
    region="US",
    genres=["Mystery"],
    limit=3,
)
brief_id = str(uuid4())
call(previous, "briefs.save", id=brief_id, revision=0, settings=settings)
message = call(previous, "messages.put", key=str(uuid4()), text="Which year?")
claim = call(previous, "work.claim", id=message["id"])
call(
    previous,
    "work.reply",
    id=message["id"],
    token=claim["token"],
    reply={"kind": "question", "text": "Which release?", "choices": ["2008", "2025"]},
)
status = call(previous, "requests.get", id=follow["requestId"])["requests"][0]
assert status["total"] == 3 and status["following"] and status["delivered"] < 3, status
installed = compare_reading()
old("library", "export", "--hash-files", "--out", before)
new("library", "import", "--from", before, "--into", generation)
proof = new("library", "verify", "--from", before, "--against", generation)
print(proof, flush=True)
assert proof["passed"] and proof["groups"]["staging-file"] and proof["groups"]["library-file"]
assert (
    proof["filesWithContentHashes"]
    == proof["groups"]["staging-file"] + proof["groups"]["library-file"]
)
assert proof["requests"] == 2
interrupt_upgrade()
new("apply", "--no-pull")
new("library", "export", "--hash-files", "--out", after)
a, b = records(before), records(after)
assert a.keys() == b.keys(), a.keys() ^ b.keys()
changes = [key for key in a if a[key] != b[key]]
print("Changed definitions", [(key[0], a[key].get("name")) for key in changes], flush=True)
assert all(key[0] == "model" for key in changes)
expected = {
    "episode-catalog",
    "movie-catalog",
    "brief-research",
    "requests",
    "archives",
    "pipeline",
}
if not astra:
    expected.update({"fixture", "request-metadata"})
assert {a[k]["name"] for k in changes} == expected
assert all(a[key].get("id") == b[key].get("id") for key in changes)
assert compare_reading() == installed
print("Matched admission, schedule, installed limits, switch policy and shared partial hash")
status2 = call(current, "requests.get", id=follow["requestId"])["requests"][0]
for key in ("acceptedAt", "id", "following", "selection", "total", "delivered", "revision"):
    assert status2[key] == status[key], key
assert [r["key"] for r in status2["items"]] == [r["key"] for r in status["items"]]
assert call(current, "messages.get", id=message["id"])["state"] == "question"
assert call(current, "briefs.get", id=brief_id)["brief"]["settings"]["cadence"] == "friday"
print("Matched all evidence and payloads", dict(collections.Counter(k[0] for k in a)))
shutil.rmtree(root)
