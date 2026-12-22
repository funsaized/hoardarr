"""Build sealed qualification layers in a dedicated DevVM inventory."""

from __future__ import annotations

import http.server
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
import threading
import time

import native

ROOT = native.ROOT


PINS = json.loads((ROOT / "deploy/devvm/pins.json").read_text())
def write(path, value):
    with path.open("x") as out:
        json.dump(value, out, indent=2, sort_keys=True)
        out.write("\n")


def inventory(root):
    # Lima creates deep control sockets. A long build directory easily runs
    # past the AF_UNIX limit. Never borrow the default inventory.
    home = Path.home() / ".cache"
    home.mkdir(exist_ok=True)
    lima = Path(tempfile.mkdtemp(dir=home, prefix="astra-lima-")) / "l"
    assert len(os.fsencode(lima)) <= 46
    data, config = root / "tools", root / "config"
    images = data / "devvm/images"
    images.mkdir(parents=True)
    (config / "devvm/layers").mkdir(parents=True)
    dist = PINS["ubuntu"]
    write(
        images / "ubuntu.json",
        {
            "file": dist["image"],
            "release": dist["release"],
            "digest": "sha256:" + dist["sha256"],
            "pinned": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        },
    )
    env = native.cli_env(data, config, lima)
    assert dist["release"] == env["DEVVM_UBUNTU_RELEASE"]
    (root / "inventory").write_text(str(lima) + "\n")
    sp.run(["devvm", "doctor"], env=env, stdout=sp.DEVNULL, check=True)
    return env


def build_layer(env, path, layer, port, *, replacement=None):
    # Never expose the project, even to the build guest. Serve one immutable
    # public bundle, on loopback, for the duration of this DevVM build only.
    root = Path(env["XDG_CONFIG_HOME"]) / "devvm/layers"
    for suffix in (".sh", ".policy"):
        target = root / (layer + suffix)
        if replacement:
            assert layer.startswith("hoardarr-perf-qa") and root == replacement / "config/devvm/layers"
            assert root.resolve()==root and target.is_file() and not target.is_symlink()
            assert target.stat().st_uid==os.getuid() and not target.stat().st_mode & 0o077
            (path/("retained"+suffix)).write_bytes(target.read_bytes())
        else:
            assert not target.exists()
        shutil.copyfile(path / ("hoardarr" + suffix), target)
        target.chmod(0o700 if suffix == ".sh" else 0o600)

    class Server(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/runtime.tar.gz":
                self.send_error(404)
                return
            with (path / "runtime.tar.gz").open("rb") as source:
                self.send_response(200)
                self.send_header("Content-Type", "application/gzip")
                self.send_header("Content-Length", str(os.fstat(source.fileno()).st_size))
                self.end_headers()
                shutil.copyfileobj(source, self.wfile)

        def log_message(self, *unused):
            pass

    with http.server.HTTPServer(("127.0.0.1", port), Server) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            with (path / "build.log").open("xb") as log:
                sp.run(
                    ["devvm", "rebuild" if replacement else "build", layer, "--no-input", "--verbose"],
                    env=env,
                    stdout=log,
                    stderr=sp.STDOUT,
                    stdin=sp.DEVNULL,
                    check=True,
                )
        finally:
            server.shutdown()
            thread.join()
