#!/usr/bin/env python3
"""Run the installation-side terminal and its private Unix broker."""
import argparse
import asyncio
from contextlib import ExitStack
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import stat
import struct
import sys

APP = Path(__file__).resolve().parents[2]
OWNER = APP / "src/owner"
LIMIT = 32768
REPLY = 1048576


def executable(name):
    file = shutil.which(str(name))
    if not file:
        raise SystemExit(f"Missing {name}")
    path = Path(file).resolve(strict=True)
    if not path.is_file() or "," in str(path):
        raise SystemExit("Expected a regular executable")
    return str(path)


def companion(args):
    if args.paged:
        return "paged"
    path = executable(args.reader or "swamp-reader")
    pins = json.loads((APP / "deploy/devvm/pins.json").read_text())
    with open(path, "rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if actual != pins["swamp"]["reader"]["sha256"]:
        raise SystemExit("Wrong query companion. Install the pinned reader before starting.")
    return path


def private(directory):
    if not re.fullmatch(r"/(?:tmp/[A-Za-z0-9_-][\w.-]{0,67}|run/hoardarr-terminal)", str(directory), re.ASCII):
        raise SystemExit("Use /tmp/NAME or the enrolled terminal runtime directory")
    if not os.getuid():
        raise SystemExit("Launch as the installation user")
    if not directory.exists():
        directory.mkdir(mode=0o700)
    meta = directory.lstat()
    if (directory.resolve() != directory or not stat.S_ISDIR(meta.st_mode)
            or meta.st_uid != os.getuid() or stat.S_IMODE(meta.st_mode) != 0o700):
        raise SystemExit("Use a private directory owned by this account")


def track_socket(runtime, name, cleanup):
    """Pin the socket inode so a replacement cannot reuse it before shutdown."""
    fd = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=runtime)
    cleanup.callback(os.close, fd)
    bound = os.fstat(fd)
    if not stat.S_ISSOCK(bound.st_mode) or bound.st_uid != os.getuid():
        raise RuntimeError("Unexpected terminal socket")

    def unlink_bound_socket():
        try:
            current = os.stat(name, dir_fd=runtime, follow_symlinks=False)
            if os.path.samestat(bound, current):
                os.unlink(name, dir_fd=runtime)
        except FileNotFoundError:
            pass

    cleanup.callback(unlink_bound_socket)


class Requests:
    """Admission only controls capacity. The host validates the full frame and decides its role."""

    def __init__(self):
        self.pending = set()
        self.ordinary = set()
        self.work = {}
        self.limit = asyncio.Semaphore(2)

    def enter(self, task, frame):
        # Reserve room for a keyed action or recovery lookup even when
        # several clients request history. A malformed frame grants no role.
        priority = isinstance(frame, dict) and ("key" in frame or frame.get("op") == "operations.status")
        if len(self.pending) >= 8 or not priority and len(self.ordinary) >= 6:
            return False
        self.pending.add(task)
        if not priority:
            self.ordinary.add(task)
        return True

    def leave(self, task):
        self.pending.discard(task)
        self.ordinary.discard(task)

    def invalidate(self):
        self.work.clear()

    async def read(self, line, invoke):
        # In-flight identical background reads only. A write or completion
        # ends sharing. No command, status lookup or saved reply enters here.
        async def limited():
            async with self.limit:
                return await invoke()
        task = self.work.get(line)
        if task is None or task.done():
            task = self.work[line] = asyncio.create_task(limited())
        try:
            return await task
        finally:
            if self.work.get(line) is task:
                del self.work[line]


async def serve(args, root, repo, cleanup):
    reader = companion(args)
    deno = executable(os.environ.get("HOARDARR_DENO") or "deno")
    swamp = executable(os.environ.get("HOARDARR_SWAMP") or "swamp")
    env = dict(os.environ, HOARDARR_SWAMP=swamp, HOARDARR_DENO=deno, SWAMP_REPO_DIR=str(repo),
               DENO_NO_UPDATE_CHECK="1", SWAMP_NO_TELEMETRY="1", SWAMP_NO_INBOX_NOTICE="1",
               SWAMP_NO_UPDATE_CHECK="1")
    if not (repo / ".swamp.yaml").is_file():
        raise SystemExit("Install or apply Hoardarr first")
    # One host per checkout, including launches with different socket directories.
    lock = os.open(repo, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    cleanup.callback(os.close, lock)
    runtime = os.open(root, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    cleanup.callback(os.close, runtime)
    for fd in (lock, runtime):
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("The installation or terminal directory is already in use")
    mode = "enabled" if args.enable else "readonly"
    base = [deno, "run", "--cached-only", "--no-prompt", "--no-config", "--no-lock"]
    opts = dict(env=env, cwd=repo, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                limit=REPLY + 1024)
    feed = "/run/hoardarr/swamp-feed.sock"
    protected = ",unix:/run/hoardarr/vpn-status.sock" if root == Path("/run/hoardarr-terminal") else ""
    writes = [str(root),feed]
    if args.enable and root == Path("/run/hoardarr-terminal"):
        identity = Path("/etc/hoardarr/instance.json")
        meta = identity.lstat()
        if not stat.S_ISREG(meta.st_mode) or meta.st_uid != 0 or meta.st_mode & 0o022:
            raise SystemExit("Untrusted instance")
        instance = json.loads(identity.read_text())
        project = Path(instance["projectRoot"])
        if (str(repo) != instance["repoRoot"] or not project.is_absolute()
                or project.resolve(strict=True) != project or "," in str(project)):
            raise SystemExit("Untrusted project")
        history = str(project / "state/maintenance/board-history.json.transfers")
        writes.extend((history, history + ".new"))
    runs = swamp if args.paged else swamp + "," + reader
    if root == Path("/run/hoardarr-terminal"):
        runs += ",/usr/bin/findmnt"
    host = await asyncio.create_subprocess_exec(
        *base, "--allow-read", "--allow-env", "--allow-sys=uid,gid",
        "--allow-write=" + ",".join(writes),
        f"--allow-net=unix:{root}/read.sock,unix:{feed},unix:{root}/chat.sock,127.0.0.1:9161{protected}",
        "--allow-run=" + runs, OWNER / "installed.ts", root, reader, mode, **opts)
    address = root / "command.sock"
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        loop.add_signal_handler(signum, stop.set)
    waiting, active = {}, set()
    requests = Requests()
    serial = 0

    async def consume():
        try:
            while line := await host.stdout.readline():
                data = json.loads(line)
                future = waiting.pop(data["seq"], None)
                if future and not future.done():
                    future.set_result(data)
        finally:
            for item in waiting.values():
                if not item.done():
                    item.cancel()
            stop.set()

    def send(data):
        host.stdin.write(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode() + b"\n")

    # A blank process loads modules only. It receives neither a frame nor
    # authority to act until the peer and the current revision are checked.
    # Exactly one invocation gets its pipe. Never replay on a pipe failure.
    def prepare():
        return asyncio.create_task(asyncio.create_subprocess_exec(
            *base, "-A", OWNER / "action.ts", mode, **opts))

    spare = None

    async def peer(incoming, outgoing):
        nonlocal serial, spare
        task = asyncio.current_task()
        try:
            sock = outgoing.get_extra_info("socket")
            _, uid, _ = struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            if uid != os.getuid() or len(active) - len(requests.pending) >= 8 or stop.is_set():
                return
            active.add(task)
            line = await asyncio.wait_for(incoming.readline(), 3)
            if not line.endswith(b"\n") or len(line) > LIMIT:
                return
            frame = json.loads(line.decode("utf-8", errors="strict"))
            if stop.is_set() or not requests.enter(task, frame):
                return
            serial += 1
            seq = serial
            pending = waiting[seq] = loop.create_future()
            try:
                send(dict(seq=seq, frame=frame))
                await host.stdin.drain()
                response = await asyncio.wait_for(pending, 70)
            finally:
                waiting.pop(seq, None)
            route = response.get("dispatch")
            if route == "effect":
                if not args.enable:
                    return
                requests.invalidate()
                # Neither a disconnect nor a slow client cancels a started writer.
                worker, spare = spare, None
                try:
                    proc = await (worker or prepare())
                    prefix = response.get("revision", "").encode("ascii")
                    if len(prefix) > 36 or b"\n" in prefix:
                        prefix = b""
                    result, _ = await proc.communicate(prefix + b"\n" + line)
                finally:
                    requests.invalidate()
                    send(dict(changed=True))
                    if spare is None and not stop.is_set():
                        spare = prepare()
                if proc.returncode:
                    return
            elif route == "read":
                async def invoke():
                    proc = await asyncio.create_subprocess_exec(
                        *base, "-A", OWNER / "action.ts", "readonly", **opts)
                    body, _ = await proc.communicate(b"\n" + line)
                    if proc.returncode:
                        raise ValueError("Read failed")
                    return body

                if frame["op"] == "operations.status":
                    result = await invoke()
                else:
                    result = await requests.read(line, invoke)
            else:
                result = json.dumps(response["value"], ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
            if result.count(b"\n") != 1 or not result.endswith(b"\n"):
                return
            if len(result) > REPLY:
                return
            outgoing.write(result)
            await asyncio.wait_for(outgoing.drain(), 3)
        except (ConnectionError, TimeoutError, ValueError, RecursionError, OSError):
            pass
        finally:
            requests.leave(task)
            active.discard(task)
            outgoing.close()

    server = consumer = None
    try:
        ready = await asyncio.wait_for(host.stdout.readline(), 60)
        if not ready or json.loads(ready) != {"seq": 0, "ready": True}:
            raise SystemExit("Terminal reader could not start")
        for name in ("read.sock", "chat.sock"):
            track_socket(runtime, name, cleanup)
        consumer = asyncio.create_task(consume())
        if args.enable:
            spare = prepare()
        try:
            meta = address.lstat()
            if not stat.S_ISSOCK(meta.st_mode) or meta.st_uid != os.getuid():
                raise SystemExit("Unexpected command socket")
            address.unlink()
        except FileNotFoundError:
            pass
        # Handle all three paths under the same lock, including on Python 3.11 and 3.12.
        options = {"cleanup_socket": False} if sys.version_info >= (3, 13) else {}
        server = await asyncio.start_unix_server(peer, path=address, limit=LIMIT, **options)
        address.chmod(0o600)
        track_socket(runtime, address.name, cleanup)
        print(f"Ready · {root}/read.sock · {mode}", flush=True)
        await stop.wait()
    finally:
        if server:
            # Stop accepting before closing the server. A socket accepted
            # on the same selector tick still needs one turn to attach its
            # transport. The stop flag rejects new work while it drains.
            for listener in server.sockets:
                loop.remove_reader(listener.fileno())
            await asyncio.sleep(0)
            server.close()
            await server.wait_closed()
        if active:
            await asyncio.gather(*active, return_exceptions=True)
        if spare is not None:
            try:
                # EOF cannot be a command. Bound cleanup even if a loader stalls.
                idle = await spare
                try:
                    await asyncio.wait_for(idle.communicate(b""), 6)
                except TimeoutError:
                    if idle.returncode is None:
                        idle.terminate()
                    await idle.wait()
            except OSError:
                pass
        host.stdin.close()
        try:
            await asyncio.wait_for(host.wait(), 15)
        except TimeoutError:
            host.terminate()
            await host.wait()
        if consumer:
            await consumer
    if host.returncode:
        raise SystemExit("Terminal reader exited unexpectedly")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(prog="hoardarr-terminal", description=__doc__, allow_abbrev=False,
        epilog="Client options include --motion Still|Always|Skip, --mouse, --ssh, --ascii, "
               "--color true|256|mono and --plain. Use : for actions, ? for keys and q to detach.")
    parser.add_argument("--dir", type=Path, default=Path(os.environ.get("HOARDARR_TERMINAL_DIR") or Path.cwd()), help="Installed control checkout")
    parser.add_argument("--runtime", type=Path, help="Private socket directory")
    parser.add_argument("--session", default="owner")
    parser.add_argument("--serve", action="store_true", help="Run independently of the terminal")
    parser.add_argument("--enable", action="store_true", help="Enable reviewed owner actions when serving")
    parser.add_argument("--observe", action="store_true", help="Connect only to the read socket")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--reader", type=Path, help="Absolute path to the pinned query companion")
    group.add_argument("--paged", action="store_true", help="Explicit local Swamp CLI reader")
    args, extra = parser.parse_known_args()
    repo = args.dir.resolve(strict=True)
    suffix = hashlib.sha256(os.fsencode(repo)).hexdigest()[:12]
    root = args.runtime or Path("/run/hoardarr-terminal" if (Path("/etc/hoardarr/instance.json").exists()
                       and str(APP) == "/opt/hoardarr") else f"/tmp/hoardarr-{os.getuid()}-{suffix}")
    private(root)
    if not args.serve or extra or args.observe:
        parser.error("Unexpected service option")
    with ExitStack() as cleanup:
        asyncio.run(serve(args, root, repo, cleanup))


if __name__ == "__main__":
    main()
