"""Single-user offline endpoint. No role, executable or repo argument on the wire."""
import asyncio
import fcntl
import json
import os
from pathlib import Path
import re
import socket
import struct
import sys

ROOT = Path(__file__).resolve().parents[2]
LIMIT = 32768


async def serve(mode, *, simulation=False):
    root = Path.cwd()
    if not (re.fullmatch(r"/tmp/terminal-qa-[\w-]+", str(root))
            and root.stat().st_uid == os.getuid() and root.stat().st_mode & 0o777 == 0o700
            and os.getuid() and {n for _, n in socket.if_nameindex()} <= {"lo"}):
        raise RuntimeError("Expected private offline fixture")
    lock = open("broker.lock", "a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    path = root / "command.sock"
    if path.is_socket():
        path.unlink()
    active = set()
    # The sealed guest has only application dependencies. Match its storage
    # reader so Deno doesn't try to cache test-only entries in the host lock.
    config = (["--no-config"] if os.getenv("SWAMP_CONTROL_PLANE_DIR")
              else ["--frozen", "--config", ROOT/"deno.json"])

    async def peer(reader, writer):
        task = asyncio.current_task()
        try:
            creds = writer.get_extra_info("socket").getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
            _, uid, _ = struct.unpack("3i", creds)
            if uid != root.stat().st_uid or len(active) >= 8:
                return
            active.add(task)
            line = await asyncio.wait_for(reader.readline(), 3)
            if not line.endswith(b"\n") or len(line) > LIMIT:
                return
            child = await asyncio.create_subprocess_exec(
                "deno", "run", "--cached-only", *config,
                "-A", ROOT/"tests/terminal"/("curator_engine.ts" if simulation else "command_peer.ts"), mode,
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
            result, _ = await child.communicate(line)
            if child.returncode or not 0 < len(result) <= 1048576:
                return
            # Qualification barrier. The client never receives an acknowledgement.
            if (root/"lose-reply").exists() and json.loads(result)["state"] == "accepted":
                (root/"lose-reply").rename(root/"committed")
                await reader.read(1)
                return
            writer.write(result)
            await asyncio.wait_for(writer.drain(), 3)
        except (ConnectionError, ValueError, TimeoutError):
            pass
        finally:
            active.discard(task)
            writer.close()

    server = await asyncio.start_unix_server(peer, path, limit=LIMIT)
    path.chmod(0o600)
    print("Ready", flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(serve("enabled" if sys.argv[1:] == ["--enable"] else "status"))
