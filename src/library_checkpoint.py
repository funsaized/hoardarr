"""Restore and compare the exact contents of a Swamp filesystem checkpoint."""
import argparse
import hashlib
import os
from pathlib import Path, PurePosixPath
import stat
import tarfile


def inside(name):
    path = PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts:
        raise ValueError("Checkpoint contains a path outside the datastore")
    return str(path)


def check(archive, root):
    expected = set()
    for member in archive:
        name = inside(member.name)
        if name in expected:
            raise ValueError("Duplicate checkpoint entry")
        expected.add(name)
        target = root / name
        if target.parent != root.parent and target.parent.resolve() != target.parent:
            raise ValueError("Checkpoint path traverses a symbolic link")
        info = target.lstat()
        if member.isdir() and stat.S_ISDIR(info.st_mode):
            continue
        if member.issym() and stat.S_ISLNK(info.st_mode):
            if os.readlink(target) == member.linkname and target.resolve().is_relative_to(root):
                continue
        if (member.isfile() or member.islnk()) and stat.S_ISREG(info.st_mode):
            with archive.extractfile(member) as src, target.open("rb") as dest:
                if hashlib.file_digest(src, "sha256").digest() == hashlib.file_digest(dest, "sha256").digest():
                    continue
        raise ValueError("Datastore entry differs: " + name)
    actual = {"."}
    for directory, dirs, files in os.walk(root, followlinks=False):
        actual.update(str((Path(directory) / name).relative_to(root)) for name in dirs + files)
    if expected != actual:
        raise ValueError("Checkpoint membership differs")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["import", "verify"])
    parser.add_argument("archive", type=Path)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    root = args.directory
    if root.resolve() != root or args.archive.resolve() != args.archive:
        raise ValueError("Use canonical checkpoint paths")
    target = root / "datastore"
    with tarfile.open(args.archive, mode="r:") as archive:
        if args.mode == "import" and not target.exists():
            stage = root / "datastore.building"
            stage.mkdir(mode=0o700, exist_ok=True)
            if stage.resolve() != stage:
                raise ValueError("Invalid checkpoint stage")
            def safe(member, directory):
                inside(member.name)
                if not (member.isdir() or member.isfile() or member.issym() or member.islnk()):
                    raise ValueError("Unsupported checkpoint member")
                return tarfile.data_filter(member, directory)
            archive.extractall(stage, filter=safe)
            check(archive, stage)
            os.sync()
            stage.rename(target)
            fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        else:
            if not target.is_dir() or target.resolve() != target:
                raise ValueError("Imported datastore unavailable")
            check(archive, target)


if __name__ == "__main__":
    main()
