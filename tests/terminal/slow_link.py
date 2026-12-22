"""Local SSH rendering preset through a rate-limited PTY reader. No network or SSH connection."""
from take import Take, clock, ESC
import os
import secrets
import time


def run(p):
    command = "terminal/hoardarr --ssh --session slow-" + secrets.token_hex(4)
    p.resize(120, 36)
    start = clock()
    os.write(p.fd, (command + "\r").encode())
    p.wait("Demo")
    p.wait("a Ask about The Snow Line")
    print("Settled in ms", round(1000 * (clock() - start), 1))
    p.hold(.1)
    parent = os.tcgetpgrp(p.fd)
    with open(f"/proc/{parent}/task/{parent}/children") as children:
        child = int(children.read().strip())

    def cpu():
        with open(f"/proc/{child}/stat") as status:
            return sum(map(int, status.read().split()[13:15])) / os.sysconf("SC_CLK_TCK")

    def private_kib():
        total = 0
        for pid in [parent, child]:
            with open(f"/proc/{pid}/smaps_rollup") as memory:
                total += sum(int(line.split()[1]) for line in memory if line.startswith(("Private_Clean:", "Private_Dirty:")))
        return total

    print("Settled private KiB including launcher", private_kib())
    initial, before, start = cpu(), p.bytes, clock()
    p.hold(10)
    print("10s idle bytes", p.bytes - before, "single core %", round(100 * (cpu() - initial) / (clock() - start), 3))
    assert before == p.bytes
    with open(f"/proc/{child}/status") as status:
        print(next(line.strip() for line in status if line.startswith("VmHWM:")))
    p.key("a")
    p.wait("ASK")
    start = clock()
    before = p.bytes
    expected = ""
    # Drain only 64 KiB/s, alternating keystrokes at 20/s for five seconds.
    for i in range(100):
        letter = chr(97 + i % 26)
        os.write(p.fd, letter.encode())
        expected += letter
        due = start + (i+1)*.05
        while clock() < due:
            if not p.pump(due - clock()):
                raise RuntimeError("Early exit")
            time.sleep(max(0, start + (p.bytes - before) / 65536 - clock()))
    p.wait(expected + "▌")
    print("100 keys / 5s, PTY bytes", p.bytes-before)
    print("After edits private KiB including launcher", private_kib())
    p.key(ESC)
    p.key("/")
    p.key("a")
    p.wait("local matches")
    # Force a change of the entire preview on each edit.
    before = p.bytes
    start = clock()
    for i in range(100):
        os.write(p.fd, b"b" if i % 2 == 0 else b"\x7f")
        due = start + (i+1)*.05
        while clock() < due:
            if not p.pump(due-clock()):
                raise RuntimeError("Early exit during Find")
            time.sleep(max(0, start + (p.bytes - before) / 65536 - clock()))
        assert ("› ab▌" if i % 2 == 0 else "› a▌") in p.vt.text()
    print("100 Find edits / 5s, PTY bytes", p.bytes - before)
    assert p.bytes - before <= 5 * 12 * 1024
    p.key("\x04")
    p.shell()


if __name__ == "__main__":
    p = Take()
    try:
        run(p)
    finally:
        p.close()
