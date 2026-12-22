#!/usr/bin/env python3
"""Prepare a minimal Compose build context from a verified public appliance bundle."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[2]
PINS = json.loads((ROOT / "deploy/devvm/pins.json").read_text())["swamp"]
SOURCE = "3a0e9f1340dd306b6e38901f1b4b79b37e2775b1c2a19fd64ac8b40dfc9d74d3"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def build(runtime, official, source, target, *, previous=False):
    """Use the binary and matching source for each role. Exclude host data and homes."""
    if not __debug__:
        raise ValueError("Checks must be enabled")
    for path, expected in ((official, PINS["sha256"]), (source, SOURCE)):
        if path.is_symlink() or not path.is_file() or digest(path) != expected:
            raise ValueError("Unexpected Swamp input " + path.name)
    if runtime.name != "runtime" or runtime.resolve() != runtime:
        raise ValueError("Use the extracted runtime from prepare-layer.py")
    manifest = runtime / "bundle-manifest.json"
    subprocess.run(["python3", ROOT/"deploy/devvm/bundle-manifest.py", "verify", runtime], check=True)
    app = runtime / "hoardarr"
    if previous:
        if (app/"bin/hoardarr-terminal").exists() or not (app/"deploy/board").is_dir():
            raise ValueError("Expected the prior owner package")
    else:
        for path, expected in (("bin/swamp-reader", PINS["reader"]["sha256"]),
                               ("swamp-reader-source.tar.gz", PINS["reader"]["sourceArchiveSha256"])):
            if digest(runtime/path) != expected:
                raise ValueError("Unexpected persistent reader")
        if not (app/"bin/hoardarr-terminal").is_file():
            raise ValueError("Terminal launcher missing")
    target.mkdir(mode=0o700)
    for part in ("hoardarr", "torlink", "deno-cache"):
        shutil.copytree(runtime/part, target/part, symlinks=True)
    for file in target.rglob("*"):
        if file.is_symlink() and not file.resolve(strict=True).is_relative_to(target.resolve()):
            raise ValueError("Non-portable runtime link " + str(file))
    for path, name in ((runtime/"bin/deno","bin/deno"), (official,"bin/swamp"),
                       (source,"notices/swamp-source.tar.gz")):
        (target/name).parent.mkdir(exist_ok=True)
        shutil.copy2(path,target/name)
        (target/name).chmod(0o755 if name.startswith("bin/") else 0o644)
    if not previous:
        shutil.copy2(runtime/"bin/swamp-reader",target/"bin/swamp-reader")
        shutil.copy2(runtime/"swamp-reader-source.tar.gz",target/"notices/swamp-reader-source.tar.gz")
    # Share the production base and package list. No build-time network after the OS layer.
    dockerfile = (ROOT/"Dockerfile").read_text()
    base, packages = re.search(r"^(FROM node:[^ \n]+)\n(RUN apt-get [^\n]+)$",
                               dockerfile, re.MULTILINE).groups()
    lines = [base.replace("FROM node:", "FROM docker.io/library/node:"), packages,
             "COPY bin /usr/local/bin", "COPY notices /usr/share/hoardarr",
             "COPY torlink /opt/torlink", "COPY deno-cache /opt/hoardarr-cache",
             "COPY hoardarr /opt/hoardarr", "WORKDIR /opt/hoardarr",
             "RUN chmod -R a+rX,go-w /opt/hoardarr-cache /opt/torlink /opt/hoardarr"]
    if not previous:
        lines += ["RUN ln -s /opt/hoardarr/bin/hoardarr-terminal /usr/local/bin/hoardarr-terminal"]
    lines += [next(line for line in dockerfile.splitlines() if line.startswith("ENV HOARDARR_TERMINAL_DIR=")),
              "USER node", 'ENTRYPOINT ["/opt/hoardarr/deploy/compose/entrypoint.sh"]', 'CMD ["help"]']
    (target/"Dockerfile").write_text("\n".join(lines)+"\n")
    print(json.dumps({"public_manifest":digest(manifest),"official":digest(official),
                      "corresponding_source":digest(source),"dockerfile":digest(target/"Dockerfile")}))


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for key in ("runtime","official","source","target"):
        parser.add_argument("--"+key,type=Path,required=True)
    a=parser.parse_args()
    build(a.runtime.resolve(),a.official,a.source,a.target)
