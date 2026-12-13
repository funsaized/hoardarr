"""Exercise the installed Deno service entry in the image test's temporary network and run directory."""

from contextlib import closing
import http.client
import json
import os
from pathlib import Path
import shlex
import socket
import stat
import subprocess
import time


root = Path.cwd()
run = Path("/run/hoardarr-board")
host = "127.0.0.1:9184"
origin = "http://" + host
target = run / "http.sock"
if (
    not os.getuid()
    or not (root / "private-run").samefile(run)
    or root.stat().st_uid != os.getuid()
    or stat.S_IMODE(run.stat().st_mode) != 0o700
    or list(run.iterdir())
    or Path("/run/hoardarr").exists()
    or Path("/etc/hoardarr/instance.json").exists()
    or {p.name for p in Path("/sys/class/net").iterdir()} != {"lo"}
):
    raise SystemExit("Run only in the isolated owner_image.sh test")


def request(path, expected, frame=None, authority=host, source=origin):
    headers = {"Host": authority}
    body = None
    if frame is not None:
        body = json.dumps(frame).encode()
        headers.update({"Origin": source, "Content-Type": "application/json"})
    with closing(http.client.HTTPConnection(host, timeout=15)) as connection:
        connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        connection.sock.settimeout(15)
        connection.sock.connect(str(target))
        connection.request("GET" if body is None else "POST", path, body=body, headers=headers)
        reply = connection.getresponse()
        value = reply.read()
        assert reply.status == expected, (path, reply.status, expected)
        assert reply.getheader("Cache-Control") == "no-store"
        return value


# Provisioning supplies the identity wrapper. In an unenrolled image test, take the Deno
# command and permission flags from the generated unit and use only a private cache and home.
unit = (root / "units/hoardarr-board.service").read_text()
start, = [s.split("=", 1)[1] for s in unit.splitlines() if s.startswith("ExecStart=")]
wrapper, *command = shlex.split(start)
assert wrapper == "/usr/local/libexec/hoardarr-exec"
assert command[:3] == ["/usr/local/bin/deno", "run", "--no-config"]
assert command[-3] == "/opt/hoardarr/deploy/board/service.ts"
assert command[-2] == str(root / "state/maintenance/board-history.json")
assert "--allow-all" not in command
home = root / "home"
home.mkdir(mode=0o700)
(root / "state/maintenance").mkdir(parents=True)
(root / "assets").mkdir()
(root / "assets/native").symlink_to(root / "units")
environment = {
    "HOME": str(home),
    "PATH": "/usr/local/bin:/usr/bin:/bin",
    "DENO_DIR": str(root / "cache"),
    "DENO_NO_UPDATE_CHECK": "1",
    "SWAMP_HOME": str(home / "swamp"),
    "SWAMP_NO_INBOX_NOTICE": "1",
    "TORLINK_STATE_DIR": str(root / "state/torlink"),
}
with subprocess.Popen(command, env=environment, stdin=subprocess.DEVNULL) as board:
    try:
        until = time.monotonic() + 12
        while not target.is_socket():
            assert board.poll() is None and time.monotonic() < until, "Service did not bind"
            time.sleep(0.05)
        for endpoint in [target, run / "chat.sock"]:
            assert endpoint.is_socket() and endpoint.stat().st_uid == os.getuid()
            assert stat.S_IMODE(endpoint.stat().st_mode) & 0o077 == 0
        for asset in ["index.html", "board.js", "board.css", "briefs.js", "operations.json"]:
            value = request("/" if asset == "index.html" else "/" + asset, 200)
            assert value == (Path("/opt/hoardarr/deploy/board") / asset).read_bytes()
        assert request("/api/reference/workflows", 200) == (
            root / "units/workflow-reference.json"
        ).read_bytes()
        request("/", 403, authority="127.0.0.1:9185")
        request("/api/board", 410)
        frame = {"version": 1, "op": "owner.read", "input": {}}
        request("/api/library", 403, frame, source="https://untrusted.invalid")
        for op in ["work.claim", "archives.confirm", "history.get"]:
            response = request("/api/library", 403, {**frame, "op": op})
            assert json.loads(response)["error"] == "unauthorized"
        request("/api/library", 413, {**frame, "input": {"q": "x" * 32768}})
        # No Swamp installation or command socket exists in this sandbox.
        failure = json.loads(request("/api/library", 503, frame))
        assert failure == {"version": 1, "error": "unavailable", "review": "library"}
        assert not list((root / "state/maintenance").glob("board-history.json"))
        print("Verified private HTTP and chat sockets, installed assets, roles and unavailable catalog")
    finally:
        if board.poll() is None:
            board.terminate()
            try:
                board.wait(timeout=5)
            except subprocess.TimeoutExpired:
                board.kill()
