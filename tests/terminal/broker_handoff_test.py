"""Exercise the real Unix broker with test children that count dispatches, never run commands.

The integration trials check actual Swamp effects. Here we need to distinguish a
second process created in anticipation of a save from a repeated invocation.
"""
import json
import os
from pathlib import Path
import select
import socket
import subprocess
import sys
import tempfile
import time
import unittest


BROKER = Path(__file__).resolve().parents[2] / "src/owner/broker.py"
CHILD = r'''
import json
import os
from pathlib import Path
import socket
import sys
import time

def send(frame):
    print(json.dumps(frame), flush=True)

def record(event, **kwargs):
    data = dict(event=event, pid=os.getpid(), **kwargs)
    with open("observations", "a") as log:
        log.write(json.dumps(data) + "\n")

if Path(sys.argv[-4]).name == "installed.ts":
    listeners = []
    for name in ("read.sock", "chat.sock"):
        path = Path(sys.argv[-3]) / name
        listener = socket.socket(socket.AF_UNIX)
        listener.bind(str(path))
        path.chmod(0o600)
        listener.listen()
        listeners.append(listener)
    send(dict(seq=0, ready=True))
    for line in sys.stdin:
        data = json.loads(line)
        if data.get("changed"):
            record("invalidate")
            continue
        request = data["frame"]
        if request["op"] == "capabilities":
            send(dict(seq=data["seq"], value={"ok": True}))
        else:
            dispatch = "read" if request["op"] == "operations.status" else "effect"
            send(dict(seq=data["seq"], dispatch=dispatch, revision="approved"))
else:
    assert Path(sys.argv[-2]).name == "action.ts"
    mode = sys.argv[-1]
    record("start", mode=mode)
    body = sys.stdin.buffer.read()
    if not body:
        record("empty")
        sys.exit(0)
    header, line = body.split(b"\n", 1)
    request = json.loads(line)
    record("dispatch", mode=mode, header=header.decode(), key=request["key"])
    if request["key"] == "no-reply":
        sys.exit(1)
    if request["key"] == "slow":
        until = time.monotonic() + 20
        while not Path("finish").exists():
            if time.monotonic() > until:
                sys.exit(2)
            time.sleep(.01)
        record("finish")
    send(dict(key=request["key"]))
'''


@unittest.skipUnless(hasattr(socket, "SO_PEERCRED") and os.getuid(), "Unix installation account")
class Handoff(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(workspace.cleanup)
        self.repo = Path(workspace.name)
        runtime = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(runtime.cleanup)
        self.directory = Path(runtime.name)
        self.address = self.directory / "command.sock"
        (self.repo / ".swamp.yaml").touch()
        self.child = self.repo / "test-child"
        self.child.write_text("#!" + sys.executable + "\n" + CHILD)
        self.child.chmod(0o700)
        self.env = dict(HOME=str(self.repo), PATH="/usr/bin:/bin", HOARDARR_DENO=str(self.child),
                        HOARDARR_SWAMP=sys.executable, PYTHONDONTWRITEBYTECODE="1")
        self.cmd = [sys.executable, str(BROKER), "--serve", "--dir", str(self.repo), "--paged"]

    def start(self, enabled=True):
        self.proc = subprocess.Popen([*self.cmd, "--runtime", str(self.directory),
                                      *(["--enable"] if enabled else [])],
                                     env=self.env, cwd=self.repo, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, text=True)
        self.addCleanup(self.stop)
        self.assertTrue(select.select([self.proc.stdout], [], [], 10)[0])
        greeting = self.proc.stdout.readline().strip()
        if not greeting:
            _, error = self.proc.communicate(timeout=10)
            self.fail(error or "Broker exited before readiness")
        self.assertEqual(greeting,
                         f"Ready · {self.directory}/read.sock · {'enabled' if enabled else 'readonly'}")
        self.assertEqual(self.address.stat().st_mode & 0o777, 0o600)

    def stop(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                _, errors = self.proc.communicate(timeout=12)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.communicate()
                self.fail("Broker did not drain")
            self.assertEqual((self.proc.returncode, errors), (0, ""))
        else:
            self.proc.communicate(timeout=10)

    def test_shutdown_removes_listeners_and_allows_same_directory_restart(self):
        saved = self.directory / "checkpoint"
        saved.write_bytes(b"retained")
        for enabled in (True, False):
            self.start(enabled)
            sockets = [self.directory / name for name in ("read.sock", "chat.sock", "command.sock")]
            self.assertTrue(all(path.is_socket() for path in sockets))
            self.stop()
            self.assertFalse(any(path.exists() for path in sockets))
            self.assertEqual(saved.read_bytes(), b"retained")

    def test_shutdown_keeps_replaced_socket_paths(self):
        self.start(False)
        read = self.directory / "read.sock"
        chat = self.directory / "chat.sock"
        read.unlink()
        chat.unlink()
        self.address.unlink()
        self.address.write_bytes(b"replacement")
        with socket.socket(socket.AF_UNIX) as replacement:
            replacement.bind(str(read))
            chat.symlink_to(read)
            self.stop()
            self.assertTrue(read.is_socket())
            self.assertTrue(chat.is_symlink())
            self.assertEqual(self.address.read_bytes(), b"replacement")

    def events(self, event):
        log = self.repo / "observations"
        if not log.exists():
            return []
        rows = (json.loads(line) for line in log.read_text().splitlines(keepends=True)
                if line.endswith("\n"))
        return [row for row in rows if row["event"] == event]

    def wait(self, event, count):
        end = time.monotonic() + 10
        while time.monotonic() < end:
            rows = self.events(event)
            if len(rows) >= count:
                self.assertEqual(len(rows), count)
                return rows[-1]["pid"]
            time.sleep(.01)
        self.fail(f"Missing observation {event} {count}")

    def call(self, op, key, *, detach=False):
        with socket.socket(socket.AF_UNIX) as peer:
            peer.settimeout(10)
            peer.connect(str(self.address))
            peer.sendall(json.dumps(dict(op=op, key=key)).encode() + b"\n")
            if not detach:
                with peer.makefile("rb") as stream:
                    result = stream.readline()
                    return json.loads(result) if result else None

    def test_only_an_effect_consumes_the_spare_and_standby_receives_no_frame(self):
        self.start()
        first = self.wait("start", 1)
        self.assertEqual(self.call("capabilities", "caps"), {"ok": True})
        for _ in range(2):
            self.assertEqual(self.call("operations.status", "status"), {"key": "status"})
        self.assertEqual(self.call("messages.put", "first"), {"key": "first"})
        second = self.wait("start", 4)
        self.assertEqual(self.call("messages.put", "second"), {"key": "second"})
        last = self.wait("start", 5)
        self.stop()
        calls = self.events("dispatch")
        self.assertEqual([row["header"] for row in calls], ["", "", "approved", "approved"])
        self.assertEqual([row["mode"] for row in calls], ["readonly"] * 2 + ["enabled"] * 2)
        self.assertEqual([row["pid"] for row in calls[2:]], [first, second])
        self.assertEqual([row["pid"] for row in self.events("empty")], [last])
        self.assertEqual(len(self.events("invalidate")), 2)

    def test_no_replay_after_disconnect_or_missing_response(self):
        self.start()
        self.call("messages.put", "detached", detach=True)
        self.wait("invalidate", 1)
        self.assertIsNone(self.call("messages.put", "no-reply"))
        self.wait("invalidate", 2)
        self.assertEqual(self.call("operations.status", "lookup"), {"key": "lookup"})
        self.stop()
        self.assertEqual([row["key"] for row in self.events("dispatch")],
                         ["detached", "no-reply", "lookup"])

    def test_shutdown_holds_checkout_until_detached_writer_drains(self):
        self.start()
        first = self.wait("start", 1)
        self.call("messages.put", "slow", detach=True)
        try:
            self.assertEqual(self.wait("dispatch", 1), first)
            self.assertEqual(self.call("operations.status", "lookup"), {"key": "lookup"})
            self.assertEqual(self.call("messages.put", "another"), {"key": "another"})
            last = self.wait("start", 4)
            self.wait("invalidate", 1)
            self.proc.terminate()
            # The server must stop accepting connections before dropping either lock.
            until = time.monotonic() + 5
            while time.monotonic() < until:
                with socket.socket(socket.AF_UNIX) as peer:
                    peer.settimeout(1)
                    if peer.connect_ex(str(self.address)):
                        break
                time.sleep(.02)
            else:
                self.fail("Broker continued to accept work during shutdown")
            self.assertIsNone(self.proc.poll())
            with tempfile.TemporaryDirectory(dir="/tmp") as other:
                duplicate = subprocess.run([*self.cmd, "--runtime", other, "--enable"],
                                           cwd=self.repo, env=self.env, capture_output=True, timeout=10)
                self.assertNotEqual(duplicate.returncode, 0)
                self.assertIn(b"already in use", duplicate.stderr)
        finally:
            (self.repo / "finish").touch()
        _, errors = self.proc.communicate(timeout=12)
        self.assertEqual([r["pid"] for r in self.events("finish")], [first])
        calls = self.events("dispatch")
        self.assertEqual([r["key"] for r in calls], ["slow", "lookup", "another"])
        self.assertEqual(len({r["pid"] for r in calls}), 3)
        self.assertEqual([r["pid"] for r in self.events("empty")], [last])
        self.assertEqual(len(self.events("invalidate")), 2)
        self.assertEqual((self.proc.returncode, errors), (0, ""))

    def test_readonly_or_incomplete_never_runs_a_writer_and_checkout_has_one_broker(self):
        self.start(enabled=False)
        with tempfile.TemporaryDirectory(dir="/tmp") as other:
            duplicate = subprocess.run([*self.cmd, "--runtime", other, "--enable"],
                                       cwd=self.repo, env=self.env, capture_output=True, timeout=10)
            self.assertNotEqual(duplicate.returncode, 0)
            self.assertIn(b"already in use", duplicate.stderr)
        self.assertIsNone(self.call("messages.put", "held"))
        with socket.socket(socket.AF_UNIX) as peer:
            peer.settimeout(10)
            peer.connect(str(self.address))
            peer.sendall(b'{"op":"operations.status","key":"unfinished"}')
            peer.shutdown(socket.SHUT_WR)
            self.assertEqual(peer.recv(1), b"")
        self.assertEqual(self.call("capabilities", "current"), {"ok": True})
        self.stop()
        self.assertEqual(self.events("start"), [])
        self.assertEqual(self.events("dispatch"), [])


if __name__ == "__main__":
    unittest.main()
