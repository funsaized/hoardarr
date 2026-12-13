#!/usr/bin/python3
"""Build the native Swamp derivative and its corresponding source from verified inputs offline."""

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import zipfile


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def verified(path, expected):
    if not path.is_file() or path.is_symlink() or digest(path) != expected:
        raise ValueError("Input does not match its pin: " + path.name)
    return path


def source_archive(root, output):
    with (
        output.open("xb") as stream,
        gzip.GzipFile(fileobj=stream, mode="wb", filename="", mtime=0) as compressed,
        tarfile.open(fileobj=compressed, mode="w|") as archive,
    ):
        for file in [root, *sorted(root.rglob("*"))]:
            info = archive.gettarinfo(str(file), arcname=str(file.relative_to(root.parent)))
            info.uid = info.gid = info.mtime = 0
            info.uname = info.gname = "root"
            if info.isfile():
                info.mode = 0o755 if info.mode & 0o111 else 0o644
                with file.open("rb") as src:
                    archive.addfile(info, src)
            else:
                info.mode = 0o777 if info.issym() else 0o755
                archive.addfile(info)


def build(work, args):
    here = Path(__file__).resolve().parent
    pins = json.loads((here / "pins.json").read_text())
    target = pins["swamp"]["derivative"]
    original = verified(args.source, target["baseSourceArchiveSha256"])
    patch = verified(here / target["sessionPatch"], target["sessionPatchSha256"])
    dev = pins["deno"]
    deno = verified(args.deno, dev["archiveSha256"])
    rt = Path("dl/release") / ("v" + dev["version"]) / "denort-x86_64-unknown-linux-gnu.zip"
    verified(args.cache / rt, target["denortSha256"])
    output = args.output.resolve()
    output.mkdir(mode=0o700, exist_ok=False)
    binary = output / "swamp-hoardarr"
    sources = output / "swamp-hoardarr-source.tar.gz"
    with tarfile.open(original) as bundle:
        bundle.extractall(work, filter="data")
    checkout = work / "swamp-source"
    subprocess.run(["patch", "--batch", "--fuzz=0", "-p1", "-i", patch], cwd=checkout, check=True)
    source_archive(checkout, sources)
    if not args.record and digest(sources) != target["sourceArchiveSha256"]:
        raise ValueError("Source archive does not match its pin")
    cache = work / "cache"
    for folder in ("npm", "remote"):
        shutil.copytree(args.cache / folder, cache / folder, symlinks=True)
    (cache / rt).parent.mkdir(parents=True)
    shutil.copyfile(args.cache / rt, cache / rt)
    embedded = checkout / "resources/deno"
    embedded.mkdir(parents=True)
    compiler = embedded / "deno"
    with zipfile.ZipFile(deno) as archive, compiler.open("xb") as file:
        with archive.open("deno") as src:
            shutil.copyfileobj(src, file)
    compiler.chmod(0o755)
    (embedded / "version.txt").write_text(dev["version"])
    env = dict(
        HOME=str(work),
        DENO_DIR=str(cache),
        DENO_NO_UPDATE_CHECK="1",
        PATH="/usr/bin:/bin",
        LANG="C.UTF-8",
    )
    for command in [
        ["check", "--cached-only", "--frozen", "main.ts"],
        [
            "compile",
            "--cached-only",
            "--frozen",
            "--unstable-bundle",
            "--allow-read",
            "--allow-write",
            "--allow-env",
            "--allow-run",
            "--allow-sys",
            "--allow-net",
            "--allow-ffi",
            "--include",
            ".claude/skills",
            "--include",
            "resources/deno",
            *[
                arg
                for name in (
                    "agent-constraints",
                    ".agents",
                    ".claude/skills/ddd",
                    ".claude/skills/github-pr",
                    ".claude/skills/jujutsu",
                    ".claude/skills/issue-lifecycle",
                    ".claude/skills/skill-creator",
                    ".claude/skills/terminal-output",
                    ".github",
                    ".vault-test-vault",
                    "design",
                    "evals",
                    "integration",
                    "scripts",
                    "verification",
                    "workflows",
                )
                for arg in ("--exclude", name)
            ],
            "--output",
            work / "swamp-hoardarr",
            "main.ts",
        ],
    ]:
        if command[0] == "compile":
            # Deno embeds mtimes of bundled sources, modules and the bundled runtime.
            for directory in (checkout, cache / "npm", cache / "remote"):
                for file in directory.rglob("*"):
                    os.utime(file, (0, 0), follow_symlinks=False)
        subprocess.run([compiler, *command], cwd=checkout, check=True, env=env)
    shutil.copy2(work / "swamp-hoardarr", binary)
    result = {"sourceArchiveSha256": digest(sources), "sha256": digest(binary)}
    print(json.dumps(result))
    if not args.record and result["sha256"] != target["sha256"]:
        raise ValueError("Compiled program differs from the pinned artifact")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("source", "deno", "cache", "output"):
        parser.add_argument("--" + arg, type=Path, required=True)
    parser.add_argument(
        "--record",
        action="store_true",
        help="Report new output digests for qualification. Never changes pins.",
    )
    # The compiler embeds paths in diagnostics. Never embed a personal home.
    root = Path("/tmp/hoardarr-swamp-build-v2")
    root.mkdir(mode=0o700, exist_ok=False)
    try:
        build(root, parser.parse_args())
    finally:
        shutil.rmtree(root)
