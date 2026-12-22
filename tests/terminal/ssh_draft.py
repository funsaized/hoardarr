"""Check long drafts independently of the timed SSH clear-and-retype test.

The timed test still fails on any skipped prefix. Here no clear can erase
evidence. Deliver a cluster like the one observed after a stalled relay,
then compare every byte both on disk and after another SSH connection.
There is no command socket, model or real user account in this fixture.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import random
import string
import subprocess
import tempfile

from recovery import check
from shared import Library, Take, clock
from ssh import demo_command


def read_back(lib, expected):
    data = json.loads((lib.root / "client-retained").read_bytes())
    draft = data["draft"]
    assert draft["value"].encode() == expected and draft["pos"] == len(expected)
    assert not draft.get("submitted")
    return hashlib.sha256(draft["value"].encode()).hexdigest()


def connect(lib, peer, out, name, mode, rtt, body):
    with tempfile.TemporaryDirectory(dir=lib.root) as temp:
        folder = Path(temp)
        (folder / "peer").symlink_to(peer)
        p = Take(out / (name + ".cast"), "Hoardarr · SSH draft " + name)
        try:
            p.key(demo_command(folder, rtt, mode) + "\r", .05)
            p.wait("Current", 12)
            p.wait("Archive 2")
            p.key("a", .35)
            p.wait("▌")
            body(p)
            p.key("\x04", .1)
            p.shell()
        finally:
            p.close()


def exercise(size, peer, out, mode, rtt):
    name = f"{size}-{mode}-{rtt}"
    rng = random.Random(1473121 + size + rtt)
    expected = "".join(rng.choices(string.ascii_lowercase, k=1000)).encode()
    suffix = b"verified"

    def write(p):
        start = clock()
        i = 0
        while i < len(expected):
            # Hold the 34 inputs from one 1.7 s window until the last
            # one is due, then release them in a single PTY write.
            end = i + (34 if i == 132 else 1)
            p.hold(max(0, start + (end - 1) / 20 - clock()))
            assert os.write(p.fd, expected[i:end]) == end - i
            i = end
        p.wait(expected[-6:].decode() + "▌")

    def reopen(p):
        p.wait(expected[-6:].decode() + "▌")
        p.key(suffix.decode(), .1)
        p.wait(suffix.decode() + "▌")

    with Library(size) as lib:
        lib.start()
        assert check(lib)["items"][0]["key"] == "m-1"
        connect(lib, peer, out, name, mode, rtt, write)
        first = read_back(lib, expected)
        lib.stop()
        lib.start()
        assert check(lib)["items"][0]["key"] == "m-1"
        connect(lib, peer, out, name + "-again", mode, rtt, reopen)
        second = read_back(lib, expected + suffix)
        print(json.dumps(dict(size=size, mode=mode, rtt_ms=rtt, bytes=len(expected),
                              cluster=34, first=first, extended=second)), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("--size", choices=(500, 5000), type=int, required=True)
    args = parser.parse_args()
    args.out.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory() as temp:
        peer = Path(temp) / "peer"
        subprocess.run(["cc", "-Wall", "-Wextra", "-Werror", Path(__file__).with_name("ssh_peer.c"),
                        "-o", peer, "-lssh", "-lutil"], check=True)
        for rtt in (80, 160):
            for mode in ("draft", "draft-mux"):
                exercise(args.size, peer, args.out, mode, rtt)


if __name__ == "__main__":
    main()
