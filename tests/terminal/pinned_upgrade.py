"""Carry a new terminal owner's exact choice through a stopped demo apply.

Run the compatible release over itself, then separately exercise that same
starting release against the terminal-only package. All writes are synthetic.
"""
import argparse
import json
from pathlib import Path
import shutil
import subprocess

from check_mapping import digest, sha, verify
from installed import Owner, cmd, deliver, page, query, read, repo, root, running, seed, write
from matrix import selection
from milestone3 import verify as binary


def cli(release, *args):
    call = [release / "bin/hoardarr", *args, "--dir", repo, "--json"]
    return json.loads(subprocess.check_output(call, cwd=root, timeout=480))


def runtime():
    """Independently reconstruct the installed code fingerprint in mapping-v1."""
    names = {"manifest.yaml", "deno.lock", "deno.json"}
    for directory in ("src", "cli", "extensions/models", "extensions/reports", "bin", "deploy", "terminal"):
        for file in (repo / directory).rglob("*"):
            relative = file.relative_to(repo)
            if any(d.startswith(".") or d in ("node_modules", "__pycache__") for d in relative.parts[:-1]):
                continue
            assert not file.is_symlink()
            if not file.is_file() or file.name.endswith("_test.ts"):
                continue
            if (file.suffix in (".ts", ".mjs", ".js", ".py", ".sh") or relative.parent == Path("bin")
                    or str(relative) in ("terminal/hoardarr", "terminal/light.json",
                                         "src/owner/operations.json", "deploy/board/operations.json")):
                names.add(str(relative))
    return digest([[name, sha(repo / name)] for name in sorted(names)])


def inventory(release, phase):
    # Export into a different, empty directory at each boundary. Reopen
    # only through the supported import and verification interfaces.
    path = root / phase
    target = root / (phase + "-copy")
    proof = cli(release, "library", "export", "--hash-files", "--mapping", "--out", path)
    assert proof["unresolved"] == 0
    cli(release, "library", "import", "--from", path, "--into", target)
    checked = cli(release, "library", "verify", "--from", path, "--against", target)
    assert checked["passed"] and checked["mapping"] == proof["mapping"]
    check = verify(path, target, repo / "payload/library", repo / "payload/downloads")
    print(phase, json.dumps(check, sort_keys=True), flush=True)
    payload = json.loads((path / "export.json").read_bytes())["records"]
    records = {(r["group"], r["key"]): r["value"] for r in payload}
    assert len(records) == len(payload)
    context = records["installation", "mapping-v1"]
    assert context["generation"] == "original" and context["runtime"] == runtime()
    return records


def draft(before):
    p = Owner("before.cast" if before else "after.cast", "Reopen a parked draft across apply")
    value = "Keep the original release"
    try:
        p.launch("pinned")
        p.see("a" + (value if before else ""), value + "▌")
        p.key("\x04", .1)
        p.shell()
    finally:
        p.close()
    saved = json.loads(Path("client-pinned").read_bytes())
    assert saved["draft"]["value"] == value and saved["draft"]["pos"] == len(value)
    state = dict(binding=saved["binding"], draft=saved["draft"])
    Path("before-client.json" if before else "after-client.json").write_text(json.dumps(state))
    return state


def compare_draft(saved, opened):
    """Only the default values materialized by shared.mjs restore may appear."""
    assert saved["binding"] == opened["binding"]
    before, after = saved["draft"], opened["draft"]
    defaults = {"short": False, "second": False, "query": "", "filter": "", "gen": 0}
    added = {k: defaults[k] for k in defaults if k not in before and k in after}
    assert digest({**before, **added}) == digest(after), (before, after)
    return added


def exercise(previous, release, reader, compatible):
    if repo.exists() or repo.is_symlink() or not __debug__:
        raise RuntimeError("Requires a new isolated demo")
    assert (previous / "deploy/board").is_dir()
    assert (release / "deploy/board").exists() == compatible
    if compatible:
        assert previous == release
    pins = json.loads((release / "deploy/devvm/pins.json").read_bytes())["swamp"]
    binary(Path(shutil.which("swamp")), pins)
    binary(reader, pins["reader"])
    with open("setup.log", "xb") as log:
        subprocess.run(["swamp", "repo", "init", "control", "--no-vault", "--tool", "none", "--json"],
                       check=True, stdout=log)
    cli(previous, "init", "--profile", "demo", "--no-pull")
    seed()
    with running(reader):
        review = write("release.compare", dict(target="m-3", fresh=True))
        request = selection(read("release.edition", key=review["comparison"]))
        _, stamp = page()
        pinned = cmd("release.pin", request, **stamp)
        assert pinned["state"] == "complete" and pinned["result"]["confirmed"] == request["infoHash"]
        assert cmd("operations.status", {"key": stamp["key"]}) == pinned
        chosen, = query('name=="release-choice-m-3"')
        assert chosen["candidate"]["infoHash"] == request["infoHash"]
        saved = draft(True)
    before = inventory(previous, "before")
    catalog = sorted(digest(r) for r in query("true"))
    assert (repo / "deploy/board").is_dir()
    cli(release, "apply", "--no-pull")
    for item in ("deploy/board", "deploy/devvm/hoardarr-board-tunnel@.service",
                 "src/board_policy.ts", "src/board_reading.ts"):
        assert (repo / item).exists() == compatible and not (repo / item).is_symlink()
    for item in ("bin/hoardarr-terminal", "src/owner/installed.ts", "src/owner/operations.json",
                 "terminal/owner-journal.mjs"):
        assert sha(repo / item) == sha(release / item)
    after = inventory(release, "after")
    assert before.keys() == after.keys(), "Inventory membership changed"
    # Each mapping carries its own observation time and installed code digest.
    old = before.pop(("installation", "mapping-v1"))
    new = after.pop(("installation", "mapping-v1"))
    assert set(old) == set(new) == {"generation", "observedAt", "runtime"}
    assert old["observedAt"] < new["observedAt"] and (old["runtime"] == new["runtime"]) == compatible
    assert before == after, [k[0] for k in before if before[k] != after[k]]
    assert catalog == sorted(digest(r) for r in query("true"))
    with running(reader):
        opened = draft(False)
        defaults = compare_draft(saved, opened)
        print("Materialized defaults", json.dumps(defaults, sort_keys=True), flush=True)
        assert cmd("operations.status", {"key": stamp["key"]}) == pinned
        assert cmd("release.pin", request, **stamp) == pinned
        changed = cmd("release.pin", dict(request, infoHash="f" * 40), **stamp)
        assert changed["state"] == "rejected" and changed["result"]["error"] == "key conflict"
        assert catalog == sorted(digest(r) for r in query("true"))
        receipt = deliver(chosen)
        assert len(receipt["files"]) == 1
        assert cmd("release.pin", request, **stamp) == pinned
        closed, = query('name=="release-choice-m-3"')
        assert closed["mode"] == "automatic"
    print(json.dumps(dict(compatible=compatible, records=len(before), content=len(catalog),
                          before=old, after=new,
                          key=stamp["key"], operation=digest(pinned), draft=digest(saved["draft"]),
                          defaults=defaults,
                          installation=stamp["installation"], generation=stamp["generation"],
                          file=receipt["files"][0]["sha256"], manifest=receipt["manifest"])), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for label in ("previous", "release", "reader"):
        parser.add_argument(label, type=Path)
    parser.add_argument("--compatible", action="store_true")
    arguments = parser.parse_args()
    exercise(arguments.previous, arguments.release, arguments.reader, arguments.compatible)
