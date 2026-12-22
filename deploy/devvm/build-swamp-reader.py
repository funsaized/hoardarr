#!/usr/bin/python3
"""Build the pinned Swamp writer or terminal reader, including corresponding source.

The default build is offline. With --fetch, stage public inputs in the private
build directory and warm the frozen dependency graph before compiling offline.
"""

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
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


def download(url, path, expected):
    path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["curl", "--disable", "--fail", "--location", "--silent", "--show-error",
                    "--proto", "=https", "--retry", "3", "--output", path, url], check=True)
    return verified(path, expected)


def upstream(work, pins):
    """Export the exact public revision, without a developer's working tree."""
    revision = pins["source"]
    repo = work / "upstream"
    subprocess.run(["git", "init", "--quiet", "--bare", repo], check=True)
    subprocess.run(["git", "fetch", "--quiet", "--depth=1", "--no-tags",
                    "https://github.com/swamp-club/swamp.git", revision], cwd=repo, check=True)
    original = work / "swamp.tar"
    subprocess.run(["git", "archive", "--prefix=swamp-source/", "--format=tar",
                    "--output", original, revision], cwd=repo, check=True)
    return original


def replay_cache_markers(cache, paths):
    # Deno 2.9 embeds even zero-byte npm warning markers in its virtual
    # filesystem. These are the two additional entries in the original
    # compiler cache. Restore them only AFTER Deno has reported its warnings.
    # Never enable lifecycle scripts or modify a package's code.
    for name in paths:
        path = cache / name
        if (Path(name).is_absolute() or not path.is_relative_to(cache / "npm")
                or not re.fullmatch(r"\.scripts-warned-[0-9]+", path.name)
                or path.resolve() != path):
            raise ValueError("Unexpected npm metadata path")
        if not path.exists():
            path.touch(exist_ok=False)
        if not path.is_file() or path.stat().st_size:
            raise ValueError("Expected empty npm metadata")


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
    if os.path.lexists(args.output):
        raise FileExistsError(args.output)
    output = args.output.resolve()
    if output.is_relative_to(work):
        raise ValueError("Choose a destination outside the temporary compiler directory")
    here = Path(__file__).resolve().parent
    pins = json.loads((here / "pins.json").read_text())
    target = pins["swamp"]["derivative"]
    patch = verified(here / target["sessionPatch"], target["sessionPatchSha256"])
    dev = pins["deno"]
    rt = Path("dl/release") / ("v" + dev["version"]) / "denort-x86_64-unknown-linux-gnu.zip"
    cache = work / "cache"
    if args.fetch:
        original = upstream(work, pins["swamp"])
        release = "https://github.com/denoland/deno/releases/download/v" + dev["version"]
        deno = download(release + "/deno-x86_64-unknown-linux-gnu.zip",
                        work / "deno.zip", dev["archiveSha256"])
        download("https://dl.deno.land/" + rt.relative_to("dl").as_posix(),
                 cache / rt, target["denortSha256"])
    else:
        original = verified(args.source, target["baseSourceArchiveSha256"])
        deno = verified(args.deno, dev["archiveSha256"])
        verified(args.cache / rt, target["denortSha256"])
    binary = work / "swamp-hoardarr"
    sources = work / "swamp-hoardarr-source.tar.gz"
    with tarfile.open(original) as bundle:
        bundle.extractall(work, filter="data")
    checkout = work / "swamp-source"
    if args.fetch:
        control = verified(here / target["patch"], target["patchSha256"])
        subprocess.run(["patch", "--batch", "--fuzz=0", "-p1", "-i", control],
                       cwd=checkout, check=True)
    subprocess.run(["patch", "--batch", "--fuzz=0", "-p1", "-i", patch], cwd=checkout, check=True)
    if args.reader:
        target = pins["swamp"]["reader"]
        changes = verified(here / target["patch"], target["patchSha256"])
        subprocess.run(["patch", "--batch", "--fuzz=0", "-p1", "-i", changes],
                       cwd=checkout, check=True)
    source_archive(checkout, sources)
    if not args.record and digest(sources) != target["sourceArchiveSha256"]:
        raise ValueError("Source archive does not match its pin")
    if not args.fetch:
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
    if args.fetch:
        subprocess.run([compiler, "cache", "--frozen", "main.ts",
                        "src/infrastructure/persistence/catalog_store_test.ts"],
                       cwd=checkout, check=True, env=env)
        replay_cache_markers(cache, dev["compileCacheMarkers"])
    for command in [
        ["check", "--cached-only", "--frozen", "main.ts"],
        *([["test", "--cached-only", "--frozen", "-A", "--filter", "session inventories",
            "src/infrastructure/persistence/catalog_store_test.ts"]] if args.reader else []),
        [
            "compile",
            # Keep space for the shared index while Swamp projects a page.
            # The native writer keeps its original V8 settings.
            *(["--v8-flags=--heap-growing-percent=25,--max-semi-space-size=8"] if args.reader else []),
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
    result = {"sourceArchiveSha256": digest(sources), "sha256": digest(binary)}
    print(json.dumps(result))
    if not args.record and result["sha256"] != target["sha256"]:
        raise ValueError("Compiled program differs from the pinned artifact")
    output.mkdir(mode=0o700, exist_ok=False)
    shutil.copy2(binary, output / binary.name)
    shutil.copy2(sources, output / sources.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--fetch", action="store_true",
                        help="Fetch the pinned upstream revision, Deno and frozen dependencies")
    for arg in ("source", "deno", "cache"):
        parser.add_argument("--" + arg, type=Path)
    parser.add_argument("--reader", action="store_true",
                        help="Build the terminal query companion. Keep the native writer pin unchanged.")
    parser.add_argument(
        "--record",
        action="store_true",
        help="Report new output digests for qualification. Never changes pins.",
    )
    args = parser.parse_args()
    inputs = (args.source, args.deno, args.cache)
    if args.fetch and (any(inputs) or args.record):
        parser.error("--fetch requires verified output and cannot use offline inputs or --record")
    if not args.fetch and not all(inputs):
        parser.error("provide --source, --deno and --cache together, or use --fetch")
    # The compiler embeds paths in diagnostics. Never embed a personal home.
    root = Path("/tmp/hoardarr-swamp-build-v2")
    root.mkdir(mode=0o700, exist_ok=False)
    try:
        build(root, args)
    finally:
        shutil.rmtree(root)
