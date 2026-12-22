"""Exercise the real opening with live replies and a flow-controlled PTY."""
import ctypes
import json
import os
import sys
import termios

from benchmark import quantiles
from shared import Library, clock
from startup import Probe


def slave_name(master):
    if hasattr(os, "ptsname"):
        return os.ptsname(master)
    name = ctypes.create_string_buffer(256)
    if ctypes.CDLL(None).ptsname_r(master, name, len(name)):
        raise RuntimeError("Cannot open the test PTY slave")
    return name.value


def measure(lib, mode, hold=0, key=False):
    p = Probe()
    try:
        start = clock()
        os.write(p.fd, (lib.launch(flags="--motion "+mode)+"\r").encode())
        while not p.armed:
            assert clock()-start < 3 and p.pump(.05)
        if hold:
            p.wait("█")
            slave = os.open(slave_name(p.fd), os.O_RDWR | os.O_NOCTTY)
            try:
                termios.tcflow(slave, termios.TCOOFF)
                until = clock()+hold
                step = 0
                while clock() < until:
                    lib.sample(80+step%10)
                    step += 1
                    p.hold(.003)
            finally:
                termios.tcflow(slave, termios.TCOON)
                os.close(slave)
        if key:
            os.write(p.fd, b"/x")
            p.wait("› x▌")
        else:
            p.wait("Archive 2")
            p.wait("Current")
            p.wait("a Ask about")
        elapsed = round(1000*(clock()-start), 3)
        if hold:
            lib.sample(94)
            p.wait("94%")
        p.key("\x04", .03)
        p.shell()
        return elapsed
    finally:
        p.close()


def exercise(count):
    with Library(500) as lib:
        lib.start()
        results = dict(skip=measure(lib, "Skip"), still=measure(lib, "Still"),
                       interrupted=measure(lib, "Always", key=True),
                       pressure=measure(lib, "Always", .5))
        normal = [measure(lib, "Always", .058) for _ in range(count)]
        results.update(always=quantiles(normal), samples=normal)
    print(json.dumps(results), flush=True)
    assert max(results["skip"], results["interrupted"]) < 400
    assert 400 <= results["still"] < 800
    assert 500 <= results["pressure"] < 1000
    assert all(1920 <= value <= 2100 for value in normal)


if __name__ == "__main__":
    exercise(int(sys.argv[1]) if len(sys.argv) > 1 else 30)
