"""Private test control on stdin of an SSH child. No HTTP test paths or remote commands."""

import json
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import time
import signal
import contextlib
from http.client import HTTPConnection
import socket
import shutil
import authority

n = int(sys.argv[1])
assert n in (500, 5000)
project = Path.cwd() / f"library-{n}"
root = Path(f"/var/lib/astra-perf-{n}")
unit = "astra-perf-board.service"
service = Path("/run/systemd/system") / unit
assert not Path("/etc/hoardarr/instance.json").exists()
assert not Path("/etc/hoardarr/installation.json").exists()
assert (root / "identity.json").is_file() and root.stat().st_uid == os.getuid() > 0
assert service.stat().st_uid == 0 and not service.is_symlink()
assert str(project) + "/state/maintenance/board-history.json" in service.read_text()
assert sp.check_output(["findmnt", "-n", "-o", "FSTYPE", "-T", str(project)]).strip() == b"9p"
assert json.loads((root / "identity.json").read_text())["purpose"] == "qualification"
provider = Path("/run/astra-perf-provider")
state = project / "state/maintenance"
index = state / "board-history.json.catalog"
stream = Path("/run/hoardarr-board/http.sock")
faults = contextlib.ExitStack()
held = False


def now():
    return time.time_ns() / 1e6


def systemctl(*args):
    return sp.check_output(["sudo", "-n", "systemctl", *args], timeout=140).decode()


def status():
    fields = (
        "ExecMainStartTimestampMonotonic,MainPID,MemoryCurrent,CPUUsageNSec,"
        "TasksCurrent,IOReadBytes,IOWriteBytes,NRestarts"
    )
    return {
        k: int(v)
        for k, v in (s.split("=") for s in systemctl("show", unit, "-p", fields).splitlines())
        if v.isdigit() and int(v) < 2**63
    }


def stats():
    result = status()
    socket = "astra-perf-board-library.socket"
    result["accepts"] = int(systemctl("show", socket, "-p", "NAccepted", "--value"))
    group = Path("/sys/fs/cgroup/system.slice") / unit
    for file in ("memory.current", "pids.current", "memory.peak"):
        if (group / file).exists():
            result[file] = int((group / file).read_text())
    # systemd keeps the per-connection services in a separate template slice.
    # Its hierarchical counters include exited clients missed by PID sampling.
    sockets = group.parent / r"system-astra\x2dperf\x2dboard\x2dlibrary.slice"
    fields = {}
    for parent in (group, sockets):
        if (parent / "io.stat").exists():
            for line in (parent / "io.stat").read_text().splitlines():
                for pair in line.split()[1:]:
                    k, v = pair.split("=")
                    fields[k] = fields.get(k, 0) + int(v)
    if sockets.exists():
        counters = dict(s.split() for s in (sockets / "cpu.stat").read_text().splitlines())
        result["socketCPU"] = int(counters["usage_usec"]) * 1000
        result["socketMemory"] = int((sockets / "memory.current").read_text())
        result["socketPeak"] = int((sockets / "memory.peak").read_text())
    result["io"] = fields
    # Include the service's query workers and every accepted socket child.
    # cgroup block I/O does not include all 9p reads. Track logical reads too.
    result["workers"] = workers = {}
    groups = [group, *sockets.glob("*.service")]
    for current in groups:
        try:
            pids = (current / "cgroup.procs").read_text().splitlines()
        except FileNotFoundError:
            continue
        for pid in pids:
            proc = Path("/proc") / pid
            try:
                io = dict(
                    (k, int(v))
                    for k, v in (pair.split(":") for pair in (proc / "io").read_text().splitlines())
                    if k in ("rchar", "read_bytes")
                )
                utime, stime = (proc / "stat").read_text().rsplit(")", 1)[1].split()[11:13]
                workers[pid] = dict(
                    io,
                    rss=int((proc / "statm").read_text().split()[1]) * os.sysconf("SC_PAGE_SIZE"),
                    ticks=int(utime) + int(stime),
                    socket=current != group,
                )
            except (FileNotFoundError, ProcessLookupError, PermissionError):
                continue
    result["processes"] = len(workers)
    result["hz"] = os.sysconf("SC_CLK_TCK")
    result["cache"] = index.stat().st_size if index.exists() else 0
    result["time"] = now()
    return result


def pause_reader(kind):
    # Resolve only processes in our verified temporary units. A pidfd binds
    # both signals to the same process even if a worker dies during the test.
    assert kind in ("reader", "history", "policy")
    group = Path("/sys/fs/cgroup/system.slice")
    executable = Path("/usr/local/bin/swamp").resolve(strict=True)
    wanted = (
        [b"behavior", b"get", b"pipeline", b"--json"]
        if kind == "policy"
        else [b"data", b"query", b"--session", b"--json"]
    )
    until = now() + (65000 if kind == "policy" else 8000)
    while now() < until:
        files = (
            group.glob("*.slice/astra-perf-board-library@*.service/cgroup.procs")
            if kind == "policy"
            else [group / unit / "cgroup.procs"]
        )
        found = []
        for file in files:
            try:
                pids = file.read_text().split()
            except FileNotFoundError:
                continue
            for pid in pids:
                proc = Path("/proc") / pid
                try:
                    if (proc / "exe").resolve(strict=True) != executable:
                        continue
                    args = (proc / "cmdline").read_bytes().rstrip(b"\0").split(b"\0")
                    if args[1:] == wanted and proc.stat().st_uid == os.getuid():
                        started = int((proc / "stat").read_text().rsplit(")", 1)[1].split()[19])
                        found.append((started, int(pid), file))
                except (FileNotFoundError, ProcessLookupError, PermissionError):
                    continue
        if len(found) >= (2 if kind == "history" else 1):
            _, pid, file = sorted(found)[int(kind == "history")]
            fd = os.pidfd_open(pid)
            faults.callback(os.close, fd)
            assert str(pid) in file.read_text().split()
            signal.pidfd_send_signal(fd, signal.SIGSTOP)

            def resume():
                with contextlib.suppress(ProcessLookupError):
                    signal.pidfd_send_signal(fd, signal.SIGCONT)

            faults.callback(resume)
            return
        time.sleep(0.1)
    raise TimeoutError("No matching reader")


def hold(kind):
    global held
    assert not held
    held = True
    identity = json.loads((root / "identity.json").read_text())
    assert identity["projectRoot"] == str(project) and identity["purpose"] == "qualification"
    if kind == "storage":
        marker = state / ".hoardarr-storage.json"
        assert marker.is_file() and not marker.is_symlink()
        assert json.loads(marker.read_text()) == {"installationId": identity["installationId"]}
        absent = marker.with_suffix(".absent")
        assert not absent.exists() and not absent.is_symlink()
        marker.rename(absent)
        faults.callback(absent.rename, marker)
    elif kind in ("cutover", "generation"):
        # Isolated demo only. A new generation whose datastore isn't present
        # must never inherit the old one's answers or saved state.
        name = "library-generation.json" if kind == "generation" else "library-cutover.json"
        manifest = project / "instance" / name
        replacement = {
            "installation": identity["installationId"],
            "version": 1,
            "name": "unavailable-demo",
            "digest": "a" * 64,
            "runtime": "b" * 64,
        }
        with manifest.open("x") as f:
            faults.callback(manifest.unlink)
            json.dump(replacement, f)
    else:
        pause_reader(kind)
    return {"time": now()}


def command(msg):
    global held
    op = msg["op"]
    if op == "hold":
        return hold(msg["kind"])
    if op == "release":
        faults.close()
        held = False
        return {"time": now()}
    if op == "clock":
        return {"time": now()}
    if op == "crash":
        before = status()["MainPID"]
        assert before > 1
        systemctl("kill", "--kill-whom=main", "--signal=KILL", unit)
        until = now() + 20000
        while now() < until:
            time.sleep(0.1)
            after = status()["MainPID"]
            if after > 1 and after != before and stream.is_socket():
                return {"old": before, "new": after, "time": now()}
        raise TimeoutError("No service restart")
    if op in ("restart", "cold", "corrupt"):
        systemctl("stop", unit)
        if op in ("cold", "corrupt") and index.exists():
            assert index.is_file() and not index.is_symlink() and index.stat().st_uid == os.getuid()
            if op == "cold":
                index.unlink()
            else:
                index.write_bytes(b"truncated checkpoint")
        saved = index.stat().st_size if index.exists() else 0
        systemctl("start", unit)
        until = now() + 15000
        while not stream.is_socket():
            assert now() < until
            time.sleep(0.005)
        props = status()
        start = now() - (
            time.monotonic_ns() / 1e6 - props["ExecMainStartTimestampMonotonic"] / 1000
        )
        return {"start": start, "saved": saved, "socket": now()}
    if op == "configure":
        return authority.create(n)
    if op == "job":
        return authority.scheduled(n, msg["label"])
    if op == "external":
        return authority.external(n, msg["actor"], msg["label"])
    if op == "verify":
        value = authority.message(n, msg["key"], "board", msg["label"])
        trace = msg.get("trace")
        if trace and re.fullmatch(r"[a-f0-9-]{36}", trace):
            values = sp.check_output(["python3", "tests/owner_perf/trace.py", "120"], timeout=20)
            rows = [json.loads(line) for line in values.splitlines() if trace.encode() in line]
            matched = [
                v["committed"]
                for v in rows
                if v["stage"] == "commit" and v["created"] == value["created"]
            ]
            if len(matched) == 1:
                value["commit"] = matched[0]
        return value
    if op == "census":
        return authority.census(n)
    if op == "fixture":
        return authority.fixture(n)
    if op == "receipt":
        return authority.receipt(n, msg["acknowledged"])
    if op == "marks":
        return authority.marks(n, msg["count"])
    if op == "agreement":
        port = int(msg["port"])
        origin = "http://127.0.0.1:" + str(port)
        assert 19000 <= port <= 19999 and origin in service.read_text()
        shutil.copy2("tests/owner_perf/agreement.ts", root / "tests/owner_perf")
        cases = [
            {},
            {"view": "library"},
            {"view": "library", "page": 5},
            {"view": "library", "filter": "all", "q": "白夜"},
            {"view": "library", "item": "m-1", "receipt": "latest"},
            {"view": "library", "item": "e-102"},
            {"view": "transfers"},
            {"view": "deliveries", "page": 6},
            {"view": "decisions"},
            {"view": "requests"},
            {"view": "automation"},
            {"view": "repairs"},
        ]
        wire = []
        for data in cases:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
                conn.settimeout(400)
                conn.connect(str(stream))
                http = HTTPConnection("127.0.0.1", port)
                http.sock = conn
                http.request(
                    "POST",
                    "/api/library",
                    json.dumps({"version": 1, "op": "owner.read", "input": data}),
                    {"Origin": origin, "Content-Type": "application/json"},
                )
                response = http.getresponse()
                if response.status != 200:
                    return {"ok": False, "index": len(wire), "status": response.status}
                wire.append({"input": data, "view": json.loads(response.read())})
        reply = authority.command(
            n,
            "deno",
            "run",
            "--cached-only",
            "--no-config",
            "-A",
            str(root / "tests/owner_perf/agreement.ts"),
            str(root / "control"),
            str(n),
            frame=wire,
        )
        reply.check_returncode()
        return json.loads(reply.stdout)
    if op == "stats":
        return stats()
    if op == "provider":
        data = {k: int(msg[k]) for k in ("progress", "delay", "empty") if k in msg}
        assert 0 <= data.get("progress", 75) < 100 and 0 <= data.get("delay", 0) <= 35
        tmp = provider / "new"
        tmp.write_text(json.dumps(data))
        tmp.replace(provider / "state")
        return {"time": now()}
    raise ValueError("Unknown test")


with faults:
    for line in sys.stdin:
        try:
            print(json.dumps(command(json.loads(line))), flush=True)
        except Exception as error:
            print(json.dumps({"error": type(error).__name__}), flush=True)
