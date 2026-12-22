"""Assemble checked Linux demo, Compose and DevVM inputs into a new private release directory."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests/terminal"))
from release_artifacts import compare, file_hash, require

DEMO = "demo/hoardarr-linux-x86_64.tar.gz"
COMPOSE = "compose/hoardarr-compose.tar"
ARCHIVE = "native/runtime.tar.gz"
IMAGE = "native/image.json"
SCRIPT = "native/hoardarr.sh"


def setup(output, files):
    """Do not merge with another kit, or follow a symlink to private configuration."""
    require(output.absolute() == output.resolve(), "Use a canonical release path")
    output.mkdir(mode=0o700)
    for name, source in files.items():
        require(source.is_file() and source.absolute() == source.resolve(), "Invalid input " + name)
        target = output / name
        target.parent.mkdir(mode=0o700, exist_ok=True)
        with target.open("xb") as dest, source.open("rb") as src:
            os.fchmod(dest.fileno(), 0o600)
            shutil.copyfileobj(src, dest, 1024 * 1024)


def check_layer(output, summary):
    script = (output / SCRIPT).read_bytes()
    lines = script.splitlines(keepends=True)
    require(lines[1] == b"HOARDARR_BUNDLE_URL='http://host.lima.internal:18765/runtime.tar.gz'\n",
            "The installed lifecycle must serve this archive on its registered port")
    require(lines[2] == ("HOARDARR_BUNDLE_SHA256='" + summary["runtime"] + "'\n").encode(),
            "The layer must pin this runtime")
    template = ROOT / "deploy/devvm"
    require(lines[0] == b"#!/usr/bin/env bash\n" and
            b"".join(lines[3:]) == (template / "hoardarr-layer.sh").read_bytes(),
            "Layer body changed")
    require((output / "native/hoardarr.policy").read_bytes() == b"", "Layer policy changed")
    for name in ("compose.yaml", ".env.example", "gluetun-auth.example.toml"):
        require((output / "compose" / name).read_bytes() ==
                (ROOT / "deploy/compose" / name).read_bytes(), "Compose template changed")


def check_source(path, layer, expected):
    """Only the test-only npm dependency is stripped during layer preparation."""
    files = json.loads(path.read_text())["files"]
    manifest = layer / "bundle/runtime/bundle-manifest.json"
    require(file_hash(manifest) == expected, "Staged manifest changed")
    for entry in json.loads(manifest.read_text())["entries"]:
        if not entry["path"].startswith("hoardarr/"):
            continue
        name = entry["path"].removeprefix("hoardarr/")
        require(name in files and file_hash(ROOT / name) == files[name][1],
                "Source manifest mismatch for " + name)
        digest = files[name][1]
        if name == "deno.lock":
            lock = json.loads((ROOT / name).read_text())
            dependency = "@marcbachmann/cel-js@7.6.1"
            if dependency in lock["npm"]:
                del lock["npm"][dependency]
                del lock["specifiers"]["npm:" + dependency]
                digest = hashlib.sha256((json.dumps(lock, indent=2) + "\n").encode()).hexdigest()
        require(entry["sha256"] == digest, "Archive source mismatch for " + name)


def checksums(output):
    files = {}
    for path in sorted(output.rglob("*")):
        require(not path.is_symlink(), "Unexpected symlink")
        if not path.is_dir() and path != output / "SHA256SUMS":
            require(path.is_file() and not path.stat().st_mode & 0o077, "Expected private files")
            files[str(path.relative_to(output))] = file_hash(path)
    return "".join(f"{value}  {name}\n" for name, value in sorted(files.items())).encode()


def verify_files(output, expected):
    """Recompute the complete inventory without interpreting paths in the checksum file."""
    index = output / "SHA256SUMS"
    require(output.is_dir() and output.absolute() == output.resolve() and
            index.is_file() and not index.is_symlink(), "Use the assembled release directory")
    require(file_hash(index) == expected, "The release digest differs from the signed decision")
    require(checksums(output) == index.read_bytes(), "Missing, extra or modified release files")


def verify(output, expected):
    verify_files(output, expected)
    identity = json.loads((output / "RELEASE.json").read_text())
    require(identity["schema"] == "hoardarr-local-release-v1" and identity["production"] is False
            and identity["platform"] == "linux/amd64" and identity["dashboard"] == 0
            and re.fullmatch("[0-9a-f]{64}", identity["source_manifest"]), "Wrong release profile")
    observed = compare(SimpleNamespace(image=output / IMAGE, runtime=output / ARCHIVE,
                                       demo=output / DEMO, compose=output / COMPOSE,
                                       id=identity["compose"]["image"], compatible=False))
    require(all(identity[name] == value for name, value in observed.items()), "Package identity changed")
    check_layer(output, observed)
    return dict(sha256=expected, **identity)


def build(args):
    out = args.output
    files = {DEMO: args.demo, COMPOSE: args.compose, IMAGE: args.layer / "image.json",
             "INSTALL.md": ROOT / "tests/terminal/release/install.md",
             "STUDY.md": ROOT / "tests/terminal/release/study.md",
             "native/serve_bundle.py": ROOT / "tools/serve_bundle.py"}
    for name in ("runtime.tar.gz", "hoardarr.sh", "hoardarr.policy"):
        files["native/" + name] = args.layer / "bundle" / name
    for name in ("compose.yaml", ".env.example", "gluetun-auth.example.toml"):
        files["compose/" + name] = args.layer / "bundle/runtime/hoardarr/deploy/compose" / name
    setup(out, files)
    summary = compare(SimpleNamespace(image=out / IMAGE, runtime=out / ARCHIVE,
                                      demo=out / DEMO, compose=out / COMPOSE,
                                      id=args.id, compatible=False))
    check_layer(out, summary)
    check_source(args.source, args.layer, summary["manifest"])
    tag, = summary["compose"]["tags"]
    require(re.fullmatch(r"localhost/hoardarr:[a-z0-9][a-z0-9.-]{0,120}", tag),
            "Require one local Hoardarr tag")
    summary.update(schema="hoardarr-local-release-v1", platform="linux/amd64",
                   source_manifest=file_hash(args.source), production=False)
    with (out / "RELEASE.json").open("x") as dst:
        os.fchmod(dst.fileno(), 0o600)
        json.dump(summary, dst, indent=2, sort_keys=True)
        dst.write("\n")
    content = checksums(out)
    with (out / "SHA256SUMS").open("xb") as dst:
        os.fchmod(dst.fileno(), 0o600)
        dst.write(content)
    return dict(sha256=hashlib.sha256(content).hexdigest(), **summary)


if __name__ == "__main__":
    if sys.argv[1:2] == ["verify"]:
        parser = argparse.ArgumentParser(description="Recheck a kit against the signed decision digest.")
        parser.add_argument("directory", type=Path)
        parser.add_argument("digest")
        args = parser.parse_args(sys.argv[2:])
        print(json.dumps(verify(args.directory, args.digest), sort_keys=True))
        sys.exit(0)
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("layer", "demo", "compose", "output", "source"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--id", required=True, help="Expected Compose image ID without sha256 prefix")
    print(json.dumps(build(parser.parse_args()), sort_keys=True))
