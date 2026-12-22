"""Upgrade a demo created by the previous checkout. Never accept an installed project as a target."""

import collections
import hashlib
import stat
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from uuid import uuid4
from terminal.check_mapping import verify, restore_demo, version
from terminal.compare_contracts import compare_terminal_changes

previous = Path(sys.argv[1]).resolve()
current = Path(__file__).resolve().parents[1]
astra = "version: 2026.12.11.1" in (previous / "manifest.yaml").read_text().splitlines()
terminal = "version: 2026.12.12.1" in (previous / "manifest.yaml").read_text().splitlines()
old_environment = os.environ.copy()
if "HOARDARR_PREVIOUS_SWAMP" in old_environment:
    old_environment["HOARDARR_SWAMP"] = old_environment.pop("HOARDARR_PREVIOUS_SWAMP")
root = Path(tempfile.mkdtemp(prefix="hoardarr-upgrade-"))
repo = root / "control"
before, after, generation = root / "before", root / "after", root / "generation"
print("Disposable upgrade", root, flush=True)


def cli(source, *args, frame=None, directory=repo):
    result = subprocess.run(
        [source / "bin/hoardarr", *args, "--dir", directory, "--json"],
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


def old_surface(directory):
    """Compare every deployed byte and mode, not only the file replaced last."""
    paths = [
        directory / "deploy/board",
        directory / "deploy/devvm/hoardarr-board-tunnel@.service",
        directory / "src/board_reading.ts",
        directory / "src/board_policy.ts",
    ]
    if not any(p.exists() or p.is_symlink() for p in paths):
        return {}
    assert paths[0].is_dir() and not paths[0].is_symlink()
    result = {}
    for part in [*paths, *paths[0].rglob("*")]:
        if not part.exists() and not part.is_symlink():
            continue
        mode = part.lstat().st_mode
        assert stat.S_ISREG(mode) or stat.S_ISDIR(mode)
        result[str(part.relative_to(directory))] = (
            mode, hashlib.sha256(part.read_bytes()).hexdigest() if part.is_file() else None
        )
    assert sum(name.startswith("deploy/board/") and bool(value[1])
               for name, value in result.items()) == 42
    return result


def interrupt_upgrade():
    # Only this process and its child own this newly created demo.
    snapshot = old_surface(repo)
    assert snapshot and not (current / "deploy/board").exists()
    asset = "src/install.ts"
    script = r"""
import { applyTransaction, recoverApplyTransaction } from "./src/transaction.ts";
import { readConfig } from "./src/config.ts";
import { supersededFiles } from "./src/upgrade_files.ts";
import { strict as assert } from "node:assert";
const [repo, journalRoot, owner, asset, interrupted] = Deno.args;
const file = repo + "/" + asset;
const config = await readConfig(repo + "/hoardarr.yaml");
assert.equal(config.profile, "demo");
assert.equal(config.guest, undefined);
if (!interrupted) {
  await applyTransaction(repo, async () => {
    const files = await supersededFiles(repo);
    assert(files.length >= 45);
    for (const path of files) await Deno.remove(path);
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
    assert old_surface(repo) == {}
    subprocess.run([*command, str(exited.returncode)], cwd=current, check=True, timeout=120)
    assert page.read_bytes() == original
    assert old_surface(repo) == snapshot
    print("Recovered", len(snapshot), "legacy paths with identical modes and hashes", flush=True)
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
    text="Mysteries every Friday" if astra or terminal else "Weekly mysteries",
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
if terminal:
    original = version(repo,message["id"],1)
    assert original["content"]["input"]["text"]=="Which year?"
    rollback = root/"rollback"
    restore_demo(current,repo,rollback)
    assert original==version(rollback,message["id"],1)
    replay = cli(previous,"library","call",frame=dict(version=1,op="requests.get",input={"id":follow["requestId"]}),directory=rollback)
    assert replay["requests"][0]["revision"]==status["revision"]
    assert (rollback/"extensions/models/requests.ts").read_bytes()==(previous/"extensions/models/requests.ts").read_bytes()
    print("Previous release reopened the rollback copy and read the same partial request",flush=True)
interrupt_upgrade()
new("apply", "--no-pull")
assert old_surface(repo) == {}
print("No superseded assets left in the upgraded checkout", flush=True)
new("library", "export", "--hash-files", "--out", after)
a, b = records(before), records(after)
assert a.keys() == b.keys(), a.keys() ^ b.keys()
changes = [key for key in a if a[key] != b[key]]
print("Changed definitions", [(key[0], a[key].get("name")) for key in changes], flush=True)
if terminal:
    compare_terminal_changes(
        a, b, changes, json.loads((before/"export.json").read_text())["installation"],
        versioned_demo=True,
    )
else:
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
if terminal:
    inventory = root / "mapping"
    mapped = new("library", "export", "--hash-files", "--mapping", "--out", inventory)
    assert mapped["unresolved"] == 0 and mapped["matchedDeliveries"] == proof["deliveries"]
    new("library", "import", "--from", inventory, "--into", root / "mapped")
    verified = new("library", "verify", "--from", inventory, "--against", root / "mapped")
    assert verified["mapping"] == mapped["mapping"] and verified["passed"]
    print("Verified", verified, flush=True)
    print("Recomputed",verify(inventory,root/"mapped",repo/"payload/library",repo/"payload/downloads"),flush=True)
    assert original==version(repo,message["id"],1)
    args={"text":"Keep this note after the update","key":str(uuid4()),"previous":message["id"]}
    sent=call(current,"messages.put",**args)
    assert sent["actor"]=="operator" and sent["previous"]==message["id"]
    recovery=root/"recovery"
    restore_demo(current,repo,recovery)
    assert original==version(recovery,message["id"],1)
    exact=cli(current,"library","call",frame=dict(version=1,op="messages.put",input=args),directory=recovery)
    assert sent==exact
    assert version(repo,sent["id"],1)==version(recovery,sent["id"],1)
    recovered=cli(current,"library","call",frame=dict(version=1,op="requests.get",input={"id":follow["requestId"]}),directory=recovery)
    assert recovered["requests"][0]["revision"]==status2["revision"]
    assert (recovery/"extensions/models/requests.ts").read_bytes()==(current/"extensions/models/requests.ts").read_bytes()
    print("Forward recovery",sent["id"],"same key, version, issuer, prior question and partial request", flush=True)
if os.getenv("HOARDARR_KEEP_UPGRADE") != "1":
    shutil.rmtree(root)
