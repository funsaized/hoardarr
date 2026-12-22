"""Verify the uncommissioned installed image, generated units, private broker and PTY."""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import uuid


def check_services(app, units):
    """Check generated role boundaries and the shipped research worker offline."""
    def service(name):
        return (units / ("hoardarr-" + name)).read_text()

    for socket, limit in (("research-browser", 1), ("swamp-feed", 2), ("library", 4)):
        settings = service(socket + ".socket").splitlines()
        assert "ListenStream=/run/hoardarr/" + socket + ".sock" in settings
        assert "SocketMode=0600" in settings and "Accept=yes" in settings
        assert "MaxConnections=" + str(limit) in settings
        assert "PartOf=hoardarr-swamp.service" in settings
    browser = service("research-browser@.service")
    for item in ("DynamicUser=yes", "PrivateTmp=yes", "NoNewPrivileges=yes", "ProtectSystem=strict",
                 "ProtectHome=yes", "Slice=hoardarrresearch.slice", "Requires=hoardarr-egress-guard.service",
                 "RuntimeMaxSec=22", "ExecStart=/usr/local/libexec/hoardarr-browser-batch serve"):
        assert item in browser.splitlines(), item
    hidden, = [s for s in browser.splitlines() if s.startswith("InaccessiblePaths=")]
    assert "-/run/hoardarr-terminal" in hidden and "/var/lib/hoardarr/control" in hidden
    assert "-/etc/hoardarr/instance.json" in hidden
    for agent in ("identity", "inbox"):
        role = service(agent + "-agent@.service")
        assert "-/run/hoardarr-terminal" in role and "IPAddressDeny=any" in role
        assert "NoNewPrivileges=yes" in role and "UMask=0077" in role
    assert "--unit=hoardarr-swamp.service" in service("swamp-feed@.service")
    assert "library adapter-call --dir" in service("library@.service")
    assert "library tick --dir" in service("inbox.service")
    assert "hoardarr-swamp-feed.socket" in service("terminal.service")

    # Run validation only. Do not open a provider page, ask for credentials
    # or start a second service on the qualification guest.
    worker = Path("/usr/local/libexec/hoardarr-browser-batch")
    assert not worker.is_symlink() and not os.access(worker, os.W_OK)
    assert worker.read_bytes() == (app / "deploy/devvm/browser-worker.py").read_bytes()
    policy = runpy.run_path(str(worker))
    assert policy["SOCKET"] == "/run/hoardarr/research-browser.sock"
    assert policy["HOSTS"] == {"itunes.apple.com", "tv.apple.com"}
    batch = [["open", "https://tv.apple.com/us/movie/fixture"], ["get", "title"]]
    assert policy["validated"](json.dumps(batch)) == batch
    for invalid in ([], [["get", "title"]], [["open", "https://example.org/fixture"]], batch * 3):
        try:
            policy["validated"](json.dumps(invalid))
        except ValueError:
            continue
        raise AssertionError("Unexpected research permission")
    print(json.dumps(dict(research="installed validator", protected_agents=2,
                          private_sockets=3, external_page_requests=0)), flush=True)


def run(project, code, compatible):
    import installed
    import installed_isolation
    from storage import digest
    root=Path.cwd()
    assert root==installed.root and not installed.repo.exists() and not Path("/etc/hoardarr/instance.json").exists()
    installed_isolation.no_listener()
    os.environ.pop("LD_LIBRARY_PATH",None)
    app=Path("/opt/hoardarr")
    file=Path("/etc/hoardarr/runtime-manifest.json")
    entries=json.loads(file.read_text())["entries"]
    files={e["path"]:e["sha256"] for e in entries if e["path"].startswith("hoardarr/")}
    assert len(files)>100
    for name,expected in files.items():
        path=Path("/opt")/name
        assert path.is_file() and path.resolve()==path and not os.access(path,os.W_OK)
        assert digest(path)==expected
    expected={str(f.relative_to("/opt")) for f in app.rglob("*") if f.is_file()}
    assert set(files)==expected
    print(json.dumps(dict(installed=len(files),manifest=digest(file),compatible=compatible)),flush=True)
    assert (app/"deploy/board").exists()==compatible
    assert (app/"deploy/devvm/hoardarr-board-tunnel@.service").exists()==compatible
    subprocess.run(["/usr/local/bin/hoardarr-chromium","--version"],check=True)
    units=root/"units"
    generation="""
import { nativeConfig } from "./tests/native_config.ts";
import { guestAssets } from "file:///opt/hoardarr/src/native.ts";
const c = nativeConfig(Deno.cwd());
const user = (await Deno.readTextFile("/etc/passwd")).split("\\n").map((s)=>s.split(":"))
  .find((row)=>Number(row[2]) === Deno.uid());
Object.assign(c.guest, {user:user[0], uid:Deno.uid(), gid:Deno.gid()});
await guestAssets(c,c.guest.repoRoot,Deno.args[0]);
"""
    subprocess.run(["deno","run","--cached-only","--no-config","--allow-read","--allow-sys=uid,gid",
                    "--allow-write="+str(units),"-",str(units)],input=generation,text=True,cwd=code,check=True)
    generated=[p for p in units.iterdir() if p.suffix in {".service",".socket",".timer"}]
    names={p.name for p in generated}
    for name in ("hoardarr-terminal.service","hoardarr-swamp-feed.socket","hoardarr-research-browser.socket",
                 "hoardarr-library.socket","hoardarr-inbox.timer","hoardarr-torlink.service"):
        assert name in names,name
    controls=sorted(name for name in names if "board" in name)
    if compatible:
        assert {"hoardarr-board.service","hoardarr-board-command.socket","hoardarr-board-library.socket"}<=names
    else:
        assert not controls
        for path in generated:
            content=path.read_text()
            assert "/deploy/board/" not in content and "/run/hoardarr-board" not in content
            assert "board-library.sock" not in content and "board-command.sock" not in content
    host=(units/"hoardarr-terminal.service").read_text()
    assert "UMask=0077" in host and "RuntimeDirectoryMode=0700" in host and "KillMode=mixed" in host
    assert "--serve --enable --runtime /run/hoardarr-terminal" in host
    subprocess.run(["systemd-analyze","verify",*generated],check=True)
    check_services(app, units)
    print(json.dumps(dict(units=len(generated),compatibility_units=controls)),flush=True)
    # Nothing is commissioned, activated or attached to the installed service account.
    cli=app/"bin/hoardarr"
    installed.program=installed_isolation.program=app/"bin/hoardarr-terminal"
    for key in ("SWAMP_DATASTORE_DURABLE","SWAMP_CONTROL_PLANE_DIR"):
        os.environ.pop(key,None)
    subprocess.run([cli,"init","--profile","demo","--dir",installed.repo,"--no-pull","--json"],
                   stdout=subprocess.DEVNULL,check=True)
    installed_isolation.run("/usr/local/bin/swamp-reader")
    archive=project/("socket-"+uuid.uuid4().hex+".cast")
    with archive.open("xb") as out, (root/"default.cast").open("rb") as src:
        shutil.copyfileobj(src,out)
    assert archive.stat().st_size>0 and digest(root/"default.cast")==digest(archive)
    print(json.dumps(dict(recording=archive.name,sha256=digest(archive))),flush=True)
