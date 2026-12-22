#!/usr/bin/python3
"""Handoff for opaque Swamp execution history on a fenced native checkout.

Use a verified complete snapshot or capture just the checkout history. Never
interpret a Swamp database or extract application code from the old image.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tarfile
import tempfile
import uuid

CHECKOUT = Path("/var/lib/hoardarr/control")
TRACKER = ".swamp/run_tracker.db"
LOGS = (".swamp/outputs/", ".swamp/_output_summaries/")
BINDINGS = ("instance/checkout.json", "hoardarr.yaml", "secrets/guest-recovery.json")


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def regular(path):
    require(path.resolve(strict=True) == path and stat.S_ISREG(path.lstat().st_mode),
            "Expected a regular, unlinked path")
    return path


def digest(path):
    with regular(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def synced(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def retained(name):
    require(isinstance(name, str) and not name.startswith("/") and
            not {"", ".", ".."}.intersection(name.split("/")) and
            all(ord(c) >= 32 for c in name), "Unsafe history path")
    if name.startswith(TRACKER):
        require(name in (TRACKER, TRACKER+"-wal", TRACKER+"-shm", TRACKER+"-journal"),
                "Review the tracker format before migrating")
        # SQLite always rebuilds the shared-memory index from the journal.
        return name != TRACKER+"-shm"
    return name.startswith(LOGS)


def file_record(root, name):
    path = regular(root / name)
    info = path.stat()
    return dict(path=name, bytes=info.st_size, sha256=digest(path), mode=stat.S_IMODE(info.st_mode))


def selected(root):
    # The pinned Swamp stores run ownership and method output locally even
    # with a managed datastore. Only its CLI may query the stored content.
    files = [root / TRACKER]
    for suffix in ("-wal", "-journal"):
        path = root / (TRACKER+suffix)
        if os.path.lexists(path):
            files.append(path)
    for prefix in LOGS:
        base = root / prefix
        if not os.path.lexists(base):
            continue
        require(base.resolve() == base and base.is_dir(), "Invalid output root")
        for path in sorted(base.rglob("*")):
            require(not path.is_symlink(), "Unexpected output link")
            if not path.is_dir():
                files.append(path)
    return [file_record(root, str(p.relative_to(root))) for p in files]


def capture(project, repo, dest):
    """Narrow alternative when complete media snapshots are outside the agreed scope."""
    require(dest.is_absolute() and dest.resolve() == dest and not os.path.lexists(dest)
            and all(path not in dest.parents for path in [project, repo]), "Use a new private destination")
    dest.mkdir(mode=0o700)
    records = selected(repo)
    binding = [file_record(project, name) for name in BINDINGS]
    packed = dest / "checkout.tar"
    with packed.open("xb") as output:
        with tarfile.open(fileobj=output, mode="w", dereference=True) as bundle:
            for row in records:
                bundle.add(regular(repo / row["path"]), arcname=row["path"], recursive=False)
        output.flush()
        os.fsync(output.fileno())
    require(selected(repo) == records and binding == [file_record(project, p) for p in BINDINGS],
            "State changed during history handoff")
    with (dest/"manifest.json").open("x") as out:
        json.dump(dict(schemaVersion=1, id=str(uuid.uuid4()), scope="checkout-history-v1", roots=[
            dict(path=str(project), label="project", files=binding),
            dict(path=str(repo), label="checkout", files=records, archiveSha256=digest(packed)),
        ]), out)
        out.flush()
        os.fsync(out.fileno())
    synced(dest)
    synced(dest.parent)
    print(json.dumps(dict(history=str(dest), files=len(records), sha256=digest(dest/"manifest.json"))))


def restore(project, repo, source, expected):
    require(source.is_absolute() and source.resolve() == source and
            source.stat().st_uid == os.getuid() and not source.stat().st_mode & 0o077,
            "Use a private staging directory owned by the installation account")
    manifest = regular(source / "manifest.json").read_bytes()
    require(hashlib.sha256(manifest).hexdigest() == expected, "Wrong recovery manifest")
    saved = json.loads(manifest)
    require(saved["schemaVersion"] == 1 and sorted(r["label"] for r in saved["roots"]) ==
            ["checkout", "project"], "Unexpected history snapshot")
    roots = {r["label"]:r for r in saved["roots"]}
    original = roots["checkout"]
    require(roots["project"]["path"] == str(project) and original["path"] == str(repo),
            "Wrong project or control checkout")
    for name in BINDINGS:
        row, = [r for r in roots["project"]["files"] if r["path"] == name]
        require(row["sha256"] == digest(project / name), "Stale recovery inputs: "+name)
    wanted = {}
    for row in original["files"]:
        name = row["path"]
        if retained(name):
            require(name not in wanted, "Duplicate history file")
            wanted[name] = row
    require(TRACKER in wanted, "Missing local run tracker")
    require(not any(os.path.lexists(repo / name) for name in [
        TRACKER, TRACKER+"-wal", TRACKER+"-shm", TRACKER+"-journal", *LOGS
    ]), "Checkout history already exists. Preserve it and compare before proceeding.")
    require((repo/".swamp").resolve(strict=True) == repo/".swamp", "Unexpected checkout")
    with tempfile.TemporaryDirectory(dir=repo, prefix=".history-") as folder:
        stage = Path(folder)
        with regular(source/"checkout.tar").open("rb") as stream:
            require(hashlib.file_digest(stream, "sha256").hexdigest() == original["archiveSha256"],
                    "Checkout archive changed")
            stream.seek(0)
            seen = set()
            with tarfile.open(fileobj=stream, mode="r:") as archive:
                for member in archive:
                    name = member.name.removeprefix("./")
                    if name not in wanted:
                        continue
                    row = wanted[name]
                    require(member.isreg() and name not in seen and member.size == row["bytes"],
                            "Unexpected history object")
                    path = stage / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    with archive.extractfile(member) as data, path.open("xb") as out:
                        shutil.copyfileobj(data, out)
                        out.flush()
                        os.fsync(out.fileno())
                    require(digest(path) == row["sha256"], "History checksum differs")
                    seen.add(name)
            require(seen == set(wanted), "Incomplete history")
        # Publish only after every byte checks out, with the tracker last.
        # Interrupted publication never overwrites a subsequent generation.
        for name in sorted(wanted, key=lambda n: (n == TRACKER, n)):
            path = repo / name
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            require(path.parent.resolve() == path.parent, "Unexpected destination")
            os.link(stage / name, path)
            synced(path.parent)
        synced(repo/".swamp")
    print(json.dumps(dict(restoredHistory=len(wanted), snapshot=saved["id"], sha256=expected)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("capture","restore"))
    parser.add_argument("directory", type=Path)
    parser.add_argument("--sha256")
    args = parser.parse_args()
    os.umask(0o077)
    identity = Path("/etc/hoardarr/instance.json")
    require(regular(identity).stat().st_uid == 0, "Missing protected installation identity")
    enrolled = json.loads(identity.read_text())
    project = Path(enrolled["projectRoot"])
    require(os.getuid() == enrolled["uid"] != 0 and str(CHECKOUT) == enrolled["repoRoot"] and
            CHECKOUT.resolve() == CHECKOUT and project.resolve() == project, "Wrong installation account")
    ownership = project / "state/maintenance/ownership"
    require(json.loads(regular(ownership/"admission.json").read_text())["inhibited"] is True and
            not os.path.lexists(ownership/"lease.json"), "Fence admissions and drain ownership first")
    for unit in ("hoardarr-terminal", "hoardarr-board", "hoardarr-swamp", "hoardarr-torlink"):
        active = subprocess.check_output(["systemctl", "show", unit+".service", "-p","ActiveState",
                                          "--value"], text=True).strip()
        require(active in ("inactive", "failed"), "Stop writers first")
    if args.mode == "capture":
        capture(project, CHECKOUT, args.directory)
    else:
        require(not Path("/etc/hoardarr/commissioned.json").exists(), "Requires an uncommissioned guest")
        restore(project, CHECKOUT, args.directory, args.sha256)


if __name__ == "__main__":
    main()
