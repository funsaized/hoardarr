#!/usr/bin/python3
"""Build a pinned public runtime archive and a ready-to-register DevVM layer, outside the source tree."""
import argparse
import gzip
import hashlib
import io
import json
import os
import runpy
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import zipfile
from public_inputs import portable_member, runtime_modes

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--public-export", required=True)
parser.add_argument("--artifacts", required=True)
parser.add_argument("--output", required=True)
parser.add_argument("--bundle-url", required=True)
parser.add_argument("--terminal-qualification", action="store_true",
                    help="Also verify the external comparison writer for a disposable test")
args = parser.parse_args()
source = Path(__file__).resolve().parents[2]
pins = json.loads((source / "deploy/devvm/pins.json").read_text())
pi = pins["pi"]
if runpy.run_path(str(source / "deploy/devvm/pi/resolve.py"))["PI_BUILDS"].get(pi["version"]) != pi["sha256"]:
    raise RuntimeError("The inbox adapter must support the pinned DevVM Pi binary")
output = Path(args.output).resolve()
output.mkdir(parents=True, exist_ok=False)
runtime = output / "runtime"
runtime.mkdir()
with tarfile.open(args.public_export) as archive:
    for member in archive.getmembers():
        if member.name.startswith("/") or ".." in Path(member.name).parts or not (member.isfile() or member.isdir() or member.issym()):
            raise RuntimeError("Unsafe public export member")
    # Older exports can include the build machine's generated Deno cache.
    members = [m for m in archive.getmembers() if portable_member(m) is not None]
    archive.extractall(runtime, members=members, filter="data")
# The export's root is an explicit allowlist. Catalogs, homes, sessions and vaults cannot enter it.
if {p.name for p in runtime.iterdir()} != {"torlink", "deno-cache", "packages", "public-extensions", "package-versions.json", "base-dependencies.json", "package-checks.json"}:
    raise RuntimeError("Unexpected runtime export roots")
bundler = pins["deno"]["bundler"]
with (runtime / "deno-cache" / bundler["path"]).open("rb") as file:
    if hashlib.file_digest(file, "sha256").hexdigest() != bundler["sha256"]:
        raise RuntimeError("Offline extension bundler differs from the pinned Deno backend")
with (runtime / "torlink/dist/index.js").open("rb") as entrypoint:
    if hashlib.file_digest(entrypoint, "sha256").hexdigest() != pins["torlink"]["runtimeEntrypointSha256"]:
        raise RuntimeError("Cached Torlink runtime differs from its qualified pin")
checks=json.loads((runtime / "package-checks.json").read_text())
if {r["file"] for r in checks}!={p.name for p in (runtime / "packages").glob("*.deb")}:
    raise RuntimeError("Every cached OS package requires its signed-index digest")
for item in checks:
    with (runtime / "packages" / item["file"]).open("rb") as file:
        if hashlib.file_digest(file,"sha256").hexdigest()!=item["sha256"]:
            raise RuntimeError("Signed OS package checksum failed: "+item["file"])
    if item["package"]=="nordvpn" and (item["version"]!=pins["nordvpn"]["version"] or item["sha256"]!=pins["nordvpn"]["debSha256"]):
        raise RuntimeError("NordVPN package differs from the qualified pin")
artifacts = Path(args.artifacts)
def verified(name, expected):
    file = artifacts / name
    with file.open("rb") as stream:
        if hashlib.file_digest(stream,"sha256").hexdigest() != expected:
            raise RuntimeError("Pinned artifact checksum failed: " + name)
    return file
shutil.copytree(source / "licenses", runtime / "licenses")
(runtime / "bin").mkdir()
derivative = pins["swamp"]["derivative"]
with (source / "deploy/devvm" / derivative["patch"]).open("rb") as stream:
    if hashlib.file_digest(stream, "sha256").hexdigest() != derivative["patchSha256"]:
        raise RuntimeError("Swamp derivative patch differs from its pin")
verified_patch = source / "deploy/devvm" / derivative["sessionPatch"]
with verified_patch.open("rb") as stream:
    if hashlib.file_digest(stream, "sha256").hexdigest() != derivative["sessionPatchSha256"]:
        raise RuntimeError("Swamp session patch differs from its pin")
shutil.copy2(verified("swamp-hoardarr",derivative["sha256"]),runtime / "bin/swamp")
shutil.copy2(verified("swamp-hoardarr-source.tar.gz",derivative["sourceArchiveSha256"]),runtime / "swamp-source.tar.gz")
with zipfile.ZipFile(verified("deno.zip",pins["deno"]["archiveSha256"])) as archive:
    with archive.open("deno") as inp, (runtime / "bin/deno").open("wb") as out:
        shutil.copyfileobj(inp,out)
with tarfile.open(verified("node.tar.xz",pins["node"]["archiveSha256"])) as archive:
    member = archive.getmember("node-v" + pins["node"]["version"] + "-linux-x64/bin/node")
    with archive.extractfile(member) as inp, (runtime / "bin/node").open("wb") as out:
        shutil.copyfileobj(inp,out)
browser = pins["agentBrowser"]
with tarfile.open(verified(browser["archive"], browser["archiveSha256"])) as archive:
    with archive.extractfile("package/bin/agent-browser") as inp, (runtime / "bin/agent-browser").open("wb") as out:
        shutil.copyfileobj(inp, out)
with (runtime / "bin/agent-browser").open("rb") as stream:
    if hashlib.file_digest(stream, "sha256").hexdigest() != browser["binarySha256"]:
        raise RuntimeError("agent-browser executable differs from its published pin")
with tarfile.open(verified(browser["wrapperArchive"], browser["wrapperArchiveSha256"])) as archive:
    with archive.extractfile("package/LICENSE") as inp, (runtime / "licenses/agent-browser-LICENSE").open("wb") as out:
        shutil.copyfileobj(inp, out)
chromium = pins["chromium"]
with zipfile.ZipFile(verified(chromium["archive"], chromium["archiveSha256"])) as archive:
    for name in archive.namelist():
        relative = Path(name)
        if relative.is_absolute() or ".." in relative.parts or relative.parts[:1] != ("chrome-headless-shell-linux64",):
            raise RuntimeError("Unexpected Chromium archive path")
    archive.extractall(runtime)
(runtime / "chrome-headless-shell-linux64").rename(runtime / "chromium")
(runtime / "chromium/chrome-headless-shell").chmod(0o755)
if not (runtime / "chromium/LICENSE.headless_shell").is_file():
    raise RuntimeError("Chromium notices are required")
for file in (runtime / "bin").iterdir():
    file.chmod(0o755)
app = runtime / "hoardarr"
app.mkdir()
for directory in ["extensions", "src", "cli", "bin", "deploy", "docs", "examples", "licenses"]:
    shutil.copytree(source / directory,app / directory,ignore=shutil.ignore_patterns("*_test.ts","upstream_extensions.json","__pycache__"))
for file in ["deno.json", "deno.lock", "manifest.yaml", "LICENSE", "README.md", "THIRD_PARTY_NOTICES.md"]:
    shutil.copy2(source / file, app / file)
# Only tests/terminal/cel.ts needs the independent CEL interpreter. Deno
# resolves all npm entries in a lock, including this test-only dependency.
# Keep the checked-in test pin and ship only the runtime dependency closure.
lock = json.loads((app / "deno.lock").read_text())
test_only="@marcbachmann/cel-js@7.6.1"
if test_only in lock["npm"]:
    if lock["npm"][test_only].get("dependencies"):
        raise RuntimeError("Review the test-only dependency closure")
    del lock["npm"][test_only]
    del lock["specifiers"]["npm:"+test_only]
    (app / "deno.lock").write_text(json.dumps(lock,indent=2)+"\n")
# The published image and qualification image have identical runtime contents.
# Only the harness uses the extra unmodified comparison executable.
if args.terminal_qualification:
    verified("swamp-official", pins["swamp"]["sha256"])
reader = pins["swamp"]["reader"]
with (source / "deploy/devvm" / reader["patch"]).open("rb") as stream:
    if hashlib.file_digest(stream, "sha256").hexdigest() != reader["patchSha256"]:
        raise RuntimeError("Terminal reader patch differs from its pin")
shutil.copy2(verified("swamp-reader", reader["sha256"]), runtime / "bin/swamp-reader")
(runtime / "bin/swamp-reader").chmod(0o755)
shutil.copy2(verified("swamp-reader-source.tar.gz", reader["sourceArchiveSha256"]),
             runtime / "swamp-reader-source.tar.gz")
for item in [*sorted((source / "terminal").glob("*.mjs")), source / "terminal/light.json",
             source / "terminal/hoardarr", source / "tests/terminal/fixtures/friday.json"]:
    if not item.is_file() or item.is_symlink():
        raise RuntimeError("Expected a regular terminal source file")
    target = app / item.relative_to(source)
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(item, target)
shutil.copy2(source / "deploy/devvm/bundle-manifest.py", runtime / "bundle-manifest.py")
shutil.copy2(source / "deploy/devvm/pins.json",runtime / "pins.json")
runtime_modes(runtime)
# Check the exact installed modules against only the packaged offline cache.
# Put compiled code, absolute paths and analysis databases in a throwaway copy.
with tempfile.TemporaryDirectory() as temp:
    deps=Path(temp)/"deno"
    shutil.copytree(runtime/"deno-cache",deps)
    subprocess.run([str(runtime/"bin/deno"),"check","--cached-only","--frozen",
                    "cli/main.ts","deploy/devvm/generate-assets.ts","src/owner/action.ts",
                    "src/owner/installed.ts"],check=True,cwd=app,
                   env={"DENO_DIR":str(deps),"HOME":temp,"PATH":os.defpath,
                        "DENO_NO_UPDATE_CHECK":"1"})
# Import the manifest checker without changing any account or tool configuration.
subprocess.run(["python3",str(runtime / "bundle-manifest.py"),"create",str(runtime)],check=True)
(runtime / "bundle-manifest.json").chmod(0o644)
archive_path = output / "runtime.tar.gz"
with archive_path.open("wb") as file, gzip.GzipFile(fileobj=file,mode="wb",filename="",mtime=0,compresslevel=6) as compressed, tarfile.open(fileobj=compressed,mode="w|") as archive:
    for path in [runtime, *sorted(runtime.rglob("*"))]:
        info = archive.gettarinfo(str(path),arcname=str(path.relative_to(output)))
        info.uid=info.gid=0
        info.uname=info.gname="root"
        info.mtime=0
        if info.isfile():
            with path.open("rb") as contents: archive.addfile(info,contents)
        else:
            archive.addfile(info)
with archive_path.open("rb") as file:
    digest = hashlib.file_digest(file,"sha256").hexdigest()
# Shell literals are quoted independently of JSON or shell interpolation.
def quote(s): return "'" + s.replace("'", "'\\''") + "'"
layer = "#!/usr/bin/env bash\nHOARDARR_BUNDLE_URL=" + quote(args.bundle_url) + "\nHOARDARR_BUNDLE_SHA256=" + quote(digest) + "\n" + (source / "deploy/devvm/hoardarr-layer.sh").read_text()
(output / "hoardarr.sh").write_text(layer)
(output / "hoardarr.policy").write_text("")
print(json.dumps({"archive":str(archive_path),"sha256":digest,"layer":str(output / "hoardarr.sh")}))
