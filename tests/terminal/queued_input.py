"""Distinguish keys arriving together from a delayed observer on the real terminal PTY.

These are fault controls, never SSH measurements. Keep the same prefix checks and
infinite missing paints as the encrypted runs. A longer matching prefix can
confirm input. It cannot prove that the intermediate states were displayed.
"""
import json
import os
import time

from shared import Library, Take, clock
from ssh import Edits


class Probe(Take):
    chunk = ""

    def record(self, kind, data):
        if kind == "o":
            self.chunk = data


def measure(lib, mode):
    # Pair a short and a long stall with one that crosses a Ctrl-U boundary.
    # Keys are one-based, as in ssh.Edits.skipped. Release on the last key.
    holds = [] if mode == "normal" else [(71, 74), (144, 150), (160, 161)]
    p = Probe()
    edits = Edits()
    queued = bytearray()
    try:
        p.key(lib.launch(flags="--ssh --motion Skip") + "\r", .05)
        p.wait("Current")
        p.wait("Archive 2")
        p.key("a", .1)
        p.wait("▌")
        start = clock()
        for index in range(1, 1001):
            hold = any(first <= index < last for first, last in holds)
            queued.extend(edits.key(clock()).encode())
            if not hold or mode != "input":
                assert os.write(p.fd, queued) == len(queued)
                queued.clear()
            deadline = start + index / 20
            if hold and mode == "observer":
                time.sleep(max(0, deadline - clock()))
            else:
                while clock() < deadline:
                    assert p.pump(deadline - clock())
                    edits.observe(p.vt.text(), clock(), p.chunk)
        while len(edits.times) < 1000:
            assert p.pump(.05)
            edits.observe(p.vt.text(), clock(), p.chunk)
        assert not queued and edits.prefixes[-1] in p.vt.text()
        p.key("\x04", .05)
        p.shell()
        return dict(mode=mode, held_until=holds, final_draft=True, **edits.summary())
    finally:
        p.close()


if __name__ == "__main__":
    with Library(5000) as lib:
        lib.start()
        for mode in ("normal", "input", "observer"):
            print(json.dumps(measure(lib, mode)), flush=True)
