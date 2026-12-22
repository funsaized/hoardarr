"""One private Compose cgroup per service or terminal. No login or library mount in viewers."""
import json
import os
from pathlib import Path
import socket
import sys
import time

from faults import dial, get, request, wire
from idle import sample_processes
from shared import Take, clock


def wait_for(path, timeout=90):
    deadline = clock() + timeout
    while not path.is_file():
        assert clock() < deadline, f"No {path.name} in isolated fixture"
        time.sleep(.02)


def bindings(viewers):
    assert viewers in (0, 1, 4)
    return Path("/tmp") / f"terminal-idle-{viewers}"


def service(lib, viewers, seconds):
    # No commands or records cross this barrier. The only shared interface
    # with the library is its read-only Unix socket.
    root = bindings(viewers)
    assert lib.root == root and os.getpid() == 1
    lib.start()
    with dial(lib) as sock, sock.makefile("rb") as stream:
        sock.settimeout(60)
        sock.sendall(wire(op="subscribe") + request("Winter"))
        assert get(stream)["kind"] == "ready" and get(stream)["freshness"] == "current"
    (root/"join").touch(exist_ok=False)
    for i in range(viewers):
        wait_for(root/f"ready-{i}")
    time.sleep(5)
    (root/"start").touch(exist_ok=False)
    result = sample_processes([lib.server.pid], [], seconds, lib.reads, [], [])
    (root/"finish").touch(exist_ok=False)
    groups = [result.pop("container_including_driver")]
    durations = [result["seconds"]]
    for i in range(viewers):
        target = root/f"result-{i}"
        wait_for(target)
        client = json.loads(target.read_text())
        groups.append(client.pop("container_including_driver"))
        durations.append(client["seconds"])
        for label in ("opening_ms", "opening_bytes", "pss_peak_KiB", "private_KiB",
                      "cpu_intervals_percent", "samples_not_current", "idle_bytes", "cpu_percent",
                      "sampled_private_peak_KiB", "private_growth_KiB", "memory_breakdown_KiB"):
            assert len(client[label]) == 1
            result[label].extend(client[label])
    assert all(groups) and min(durations) >= seconds
    result.update(viewers=viewers, seconds=min(durations), durations_s=durations, scopes=groups,
                  accounting="separate cgroup-v2 containers including idle observers and seed driver")
    return result


def viewer(viewers, index, seconds):
    assert __debug__ and os.getpid() == 1 and os.getuid() == 1000
    assert {n for _,n in socket.if_nameindex()} <= {"lo"}
    assert 0 <= index < viewers and seconds > 0 and "SWAMP_CONFIG_DIR" not in os.environ
    root = bindings(viewers)
    mounts = {line.split()[4] for line in Path("/proc/self/mountinfo").read_text().splitlines()}
    assert str(root) in mounts and root.stat().st_uid == os.getuid() and root.stat().st_mode & 0o777 == 0o700
    assert (root/"join").is_file() and (root/"read.sock").is_socket()
    p = Take()
    try:
        before = p.bytes
        start = clock()
        os.write(p.fd, f"terminal/hoardarr --socket {root}/read.sock --ssh\r".encode())
        for cell in ("Archive 2", "a Ask about", "Current"):
            p.wait(cell)
        opening = round(1000*(clock()-start), 2)
        traffic = p.bytes-before
        (root/f"ready-{index}").touch(exist_ok=False)
        wait_for(root/"start")
        p.hold(.02)
        result = sample_processes([os.tcgetpgrp(p.fd)], [p], seconds, lambda: 0, [opening], [traffic])
        wait_for(root/"finish")
        p.key("\x04", .08)
        p.shell()
    finally:
        p.close()
    temporary = root/f"pending-{index}"
    temporary.write_text(json.dumps(result))
    temporary.rename(root/f"result-{index}")


if __name__ == "__main__":
    viewer(*map(int, sys.argv[1:]))
