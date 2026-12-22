"""Compare the three actual Linux archives without starting or extracting an image."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import tarfile

ROOT = Path(__file__).resolve().parents[2]
PINS = json.loads((ROOT/"deploy/devvm/pins.json").read_text())["swamp"]
SOURCE = "3a0e9f1340dd306b6e38901f1b4b79b37e2775b1c2a19fd64ac8b40dfc9d74d3"


def require(ok, what):
    if not ok:
        raise ValueError(what)


def digest(source):
    h = hashlib.sha256()
    while block := source.read(1024*1024):
        h.update(block)
    return h.hexdigest()


def file_hash(path):
    with path.open("rb") as source:
        return digest(source)


def record(archive, member, root):
    name = PurePosixPath(member.name).relative_to(root).as_posix()
    require(".." not in PurePosixPath(name).parts, "Unexpected path")
    if member.issym():
        return name, dict(path=name, link=member.linkname)
    require(member.isfile(), "Unexpected file " + name)
    with archive.extractfile(member) as source:
        return name, dict(path=name, bytes=member.size, mode=member.mode, sha256=digest(source))


def added(files, entry):
    name, row = entry
    require(name not in files, "Duplicate " + name)
    files[name] = row


def native(path, image):
    require(file_hash(path) == image["runtime"], "Incorrect runtime")
    inventory, manifest = {}, None
    with tarfile.open(path, mode="r|gz") as tar:
        for member in tar:
            if member.name == "runtime/bundle-manifest.json":
                require(manifest is None and member.isfile(), "Ambiguous manifest")
                data = tar.extractfile(member).read()
                require(hashlib.sha256(data).hexdigest() == image["manifest"], "Manifest changed")
                manifest = json.loads(data)
            elif not member.isdir():
                added(inventory, record(tar, member, "runtime"))
    require(manifest and manifest["schemaVersion"] == 1 and
            manifest["entries"] == list(inventory.values()), "Incorrect native archive inventory")
    for path, pin in (("bin/swamp", "derivative"), ("bin/swamp-reader", "reader")):
        require(inventory[path]["sha256"] == PINS[pin]["sha256"], "Wrong native CLI")
    return inventory


def section(inventory, prefix):
    files = {}
    for name, entry in inventory.items():
        if name.startswith(prefix):
            new = name.removeprefix(prefix)
            files[new] = dict(entry, path=new)
    return files


def same(left, right):
    bad = sorted(name for name in set(left) | set(right) if left.get(name) != right.get(name))
    require(not bad, "Archive difference in " + repr(bad[:10]))


def tools(files, native):
    for name, checksum in [
        ("bin/swamp", PINS["sha256"]), ("swamp-source.tar.gz", SOURCE),
        ("bin/deno", native["bin/deno"]["sha256"]), ("bin/swamp-reader", PINS["reader"]["sha256"]),
        ("swamp-reader-source.tar.gz", PINS["reader"]["sourceArchiveSha256"]),
    ]:
        require(files[name]["sha256"] == checksum, "Incorrect CLI input " + name)


def demo(path, manifest, inventory):
    files = {}
    with tarfile.open(path, mode="r|gz") as tar:
        for member in tar:
            if not member.isdir():
                added(files, record(tar, member, "hoardarr-linux-x86_64"))
    same(section(inventory,"hoardarr/"), section(files,"app/"))
    same(section(inventory,"deno-cache/"), section(files,"cache/"))
    tools(files,inventory)
    require(files["bin/node"]["sha256"] == inventory["bin/node"]["sha256"], "Wrong Node")
    require(files["runtime.sha256"]["sha256"] == hashlib.sha256((manifest+"\n").encode()).hexdigest(),
            "Incorrect demo build label")
    for name in ("hoardarr", "hoardarr-terminal", "tour"):
        require(files[name]["mode"] == 0o755 and
                files[name]["sha256"] == file_hash(ROOT/"tools/demo_launcher.sh"), "Wrong launcher")
    text = "".join(f"{row['sha256']}  {key}\n" for key, row in
                   sorted(files.items(), key=lambda item: PurePosixPath(item[0]))
                   if key != "SHA256SUMS")
    require(hashlib.sha256(text.encode()).hexdigest() == files["SHA256SUMS"]["sha256"],
            "Demo checksums disagree")
    return dict(sha256=file_hash(path), files=len(files))


def docker(path, expected, inventory):
    with tarfile.open(path) as tar:
        require(re.fullmatch("[a-f0-9]{64}", expected), "Expected local image ID")
        names = tar.getnames()
        require(len(names) == len(set(names)), "Ambiguous Docker archive")
        manifest, = json.load(tar.extractfile("manifest.json"))
        config = tar.extractfile(manifest["Config"]).read()
        require(hashlib.sha256(config).hexdigest() == expected, "Different Docker image")
        image = json.loads(config)
        spec = image["config"]
        require(image["os"] == "linux" and image["architecture"] == "amd64"
                and spec["Entrypoint"] == ["/opt/hoardarr/deploy/compose/entrypoint.sh"]
                and spec["User"] == "node" and not spec.get("ExposedPorts")
                and "TORLINK_STATE_DIR=/state/torlink" in spec["Env"], "Unexpected image config")
        roots = ("opt/hoardarr/", "opt/hoardarr-cache/", "opt/torlink/",
                 "usr/local/bin/", "usr/share/hoardarr/")
        files = {}
        for name, expected_hash in zip(manifest["Layers"],image["rootfs"]["diff_ids"],strict=True):
            require(tar.getmember(name).isfile() and
                    "sha256:"+digest(tar.extractfile(name)) == expected_hash, "Layer digest changed")
            with tarfile.open(fileobj=tar.extractfile(name),mode="r|") as layer:
                changed = {}
                for entry in layer:
                    if entry.isdir() or not entry.name.startswith(roots):
                        continue
                    require("/.wh." not in entry.name, "Unexpected removal in payload")
                    added(changed,record(layer, entry, "."))
                files.update(changed)
        require(files["usr/local/bin/hoardarr-terminal"]["link"] == "/opt/hoardarr/bin/hoardarr-terminal",
                "Missing terminal link")
        same(section(inventory,"hoardarr/"),section(files,"opt/hoardarr/"))
        same(section(inventory,"deno-cache/"),section(files,"opt/hoardarr-cache/"))
        same(section(inventory,"torlink/"),section(files,"opt/torlink/"))
        tools({**section(files,"usr/local/"),**section(files,"usr/share/hoardarr/")},inventory)
    return dict(sha256=file_hash(path), image=expected, tags=manifest["RepoTags"],
                layers=len(manifest["Layers"]))


def compare(args):
    image = json.loads(args.image.read_text())
    inventory = native(args.runtime, image)
    app = section(inventory, "hoardarr/")
    legacy = sorted(k for k in app if k.startswith("deploy/board/"))
    require((len(legacy) == 42 if args.compatible else not legacy)
            and ("deploy/devvm/hoardarr-board-tunnel@.service" in app) == args.compatible,
            "Wrong dashboard generation")
    return dict(runtime=image["runtime"],manifest=image["manifest"],files=len(inventory),
                application=len(app), dashboard=len(legacy),
                demo=demo(args.demo,image["manifest"],inventory),
                compose=docker(args.compose,args.id,inventory))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("runtime", "image", "demo", "compose"):
        parser.add_argument("--"+name,type=Path,required=True)
    parser.add_argument("--id",required=True)
    parser.add_argument("--compatible",action="store_true")
    print(json.dumps(compare(parser.parse_args()),sort_keys=True))
