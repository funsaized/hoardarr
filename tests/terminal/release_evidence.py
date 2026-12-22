"""Seal an explicit selection of private evidence. Never follow a link or replace a result."""
import argparse
import collections
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat

SCHEMA = "hoardarr-terminal-evidence-v1"
INDEX = "index.json"


def require(valid, message):
    if not valid:
        raise ValueError(message)


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def regular(root, name):
    path = PurePosixPath(name)
    require(name == str(path) and path.parts and not path.is_absolute() and ".." not in path.parts
            and all(re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.@+-]*", part)
                    for part in path.parts), "Unsafe evidence name")
    here = root
    for part in path.parts:
        here = here / part
        require(not here.is_symlink(), "Unexpected symlink at " + name)
    require(stat.S_ISREG(here.lstat().st_mode), "Expected a regular file at " + name)
    return here


def validate(index):
    require(index["schema"] == SCHEMA and index["milestone"] in (7, 8), "Unknown milestone")
    require(set(index["artifacts"]) == {"runtime", "demo", "compose", "source"}
            and all(re.fullmatch("[a-f0-9]{64}", value) for value in index["artifacts"].values()),
            "Missing artifact digest")
    require(index["files"] and INDEX not in index["files"], "Missing artifacts or recursive index")


def verify(output, expected):
    require(not output.is_symlink() and output.is_dir() and output.stat().st_mode & 0o077 == 0,
            "Use a private evidence directory")
    source = regular(output, INDEX)
    require(expected == digest(source), "Index changed")
    index = json.loads(source.read_text())
    validate(index)
    found = set()
    for path in output.rglob("*"):
        require(not path.is_symlink(), "Unexpected symlink")
        if not path.is_dir():
            found.add(path.relative_to(output).as_posix())
    require(found == {*index["files"], INDEX}, "Missing or extra evidence")
    by_group = collections.Counter()
    for name, meta in index["files"].items():
        path = regular(output, name)
        require(path.stat().st_size == meta["bytes"] and path.stat().st_mode & 0o077 == 0
                and digest(path) == meta["sha256"], "Changed evidence " + name)
        by_group[meta["group"]] += 1
    return dict(milestone=index["milestone"], artifacts=index["artifacts"],
                sha256=expected, files=len(index["files"]), groups=dict(by_group))


def seal(output, milestone, artifacts, selection):
    """selection contains explicit (group, private_root, relative_path) triples.

    The production operator and credential stores must never be selected.
    This copies bytes. It does not classify test outcomes or scrub artifacts.
    """
    index = dict(schema=SCHEMA, milestone=milestone, artifacts=artifacts, files={})
    output.mkdir(mode=0o700)
    for group, base, name in selection:
        require(name not in index["files"] and name != INDEX, "Duplicate or reserved path")
        source = regular(base, name)
        summary = dict(group=group, bytes=source.stat().st_size, sha256=digest(source))
        target = output / name
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with target.open("xb") as out, source.open("rb") as src:
            os.fchmod(out.fileno(), 0o600)
            shutil.copyfileobj(src, out)
        require(digest(source) == summary["sha256"], "Input still changing")
        index["files"][name] = summary
    validate(index)
    with (output / INDEX).open("x") as stream:
        os.fchmod(stream.fileno(), 0o600)
        json.dump(index, stream, indent=2, sort_keys=True, allow_nan=False)
        stream.write("\n")
    return verify(output, digest(output / INDEX))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("sha256", help="Digest in the signed release decision")
    args = parser.parse_args()
    print(json.dumps(verify(args.directory, args.sha256), sort_keys=True))
