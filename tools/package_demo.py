#!/usr/bin/env python3
"""Package an offline Linux demo from the verified appliance and official local Swamp."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
NAME = "hoardarr-linux-x86_64"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_archive(stage, path):
    with path.open("xb") as raw, gzip.GzipFile(fileobj=raw, filename="", mode="wb", mtime=0,
            compresslevel=6) as stream, tarfile.open(fileobj=stream, mode="w|") as archive:
        for file in [stage, *sorted(stage.rglob("*"))]:
            info = archive.gettarinfo(str(file), arcname=str(file.relative_to(stage.parent)))
            if not (info.isfile() or info.isdir()):
                raise ValueError("Unexpected package entry " + file.name)
            info.uid = info.gid = info.mtime = 0
            info.uname = info.gname = "root"
            info.mode = 0o755 if info.isdir() or info.mode & 0o111 else 0o644
            if info.isdir():
                archive.addfile(info)
            else:
                with file.open("rb") as src:
                    archive.addfile(info, src)


def build(runtime, official, source, output):
    if not __debug__ or runtime.name != "runtime" or runtime.resolve() != runtime:
        raise ValueError("Expected an extracted runtime in a canonical directory")
    compose = runpy.run_path(str(ROOT / "deploy/compose/prepare-image.py"))
    pins = compose["PINS"]
    subprocess.run([sys.executable, ROOT/"deploy/devvm/bundle-manifest.py", "verify", runtime],
                   check=True)
    for path, expected in ((official, pins["sha256"]), (source, compose["SOURCE"]),
                           (runtime/"bin/swamp-reader", pins["reader"]["sha256"]),
                           (runtime/"swamp-reader-source.tar.gz", pins["reader"]["sourceArchiveSha256"]),
                           (runtime/"pins.json", digest(ROOT/"deploy/devvm/pins.json"))):
        if path.is_symlink() or digest(path) != expected:
            raise ValueError("Runtime pin changed for " + path.name)
    parent = output.resolve().parent
    parent.mkdir(parents=True, exist_ok=True)
    if output.exists() or output.is_symlink() or parent.is_relative_to(runtime):
        raise ValueError("Choose a new archive outside the runtime")
    manifest = digest(runtime/"bundle-manifest.json")
    with tempfile.TemporaryDirectory(dir=parent) as temp:
        stage = Path(temp)/NAME
        (stage/"bin").mkdir(parents=True)
        for src, name in ((runtime/"hoardarr", "app"), (runtime/"deno-cache", "cache")):
            shutil.copytree(src, stage/name, symlinks=True)
        for filename in ("node", "deno", "swamp-reader"):
            shutil.copy2(runtime/"bin"/filename, stage/"bin"/filename)
        shutil.copy2(official, stage/"bin/swamp")
        (stage/"bin/swamp").chmod(0o755)
        for src,name in ((source,"swamp-source.tar.gz"),
                          (runtime/"swamp-reader-source.tar.gz","swamp-reader-source.tar.gz")):
            shutil.copyfile(src,stage/name)
        for name in ("hoardarr", "hoardarr-terminal", "tour"):
            shutil.copyfile(ROOT/"tools/demo_launcher.sh", stage/name)
            (stage/name).chmod(0o755)
        (stage/"runtime.sha256").write_text(manifest+"\n")
        checks = []
        for file in sorted(stage.rglob("*")):
            relative = file.relative_to(stage)
            if file.is_symlink() or not (file.is_file() or file.is_dir()):
                raise ValueError("Nonportable package entry " + str(relative))
            if any(n in {".env",".swamp","secrets","vaults","runtime-home","payload"} for n in relative.parts):
                raise ValueError("Private package entry " + str(relative))
            if file.is_file():
                checks.append(digest(file)+"  "+str(relative)+"\n")
        (stage/"SHA256SUMS").write_text("".join(checks))
        archive = Path(temp)/(NAME+".tar.gz")
        write_archive(stage,archive)
        os.link(archive,output)
    return dict(sha256=digest(output), bytes=output.stat().st_size, files=len(checks),
                runtime_manifest=manifest, official=pins["sha256"], reader=pins["reader"]["sha256"])


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ("runtime","official","source","output"):
        parser.add_argument("--"+name,type=Path,required=True)
    args=parser.parse_args()
    print(json.dumps(build(args.runtime.absolute(),args.official,args.source,args.output)))
