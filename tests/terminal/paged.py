"""End-to-end paged mode with an offline CLI process double and real PTY."""
import collections
import json
import sys
from shared import Library, Take, clock
from navigation import census
from faults import dial, get, request, wire


def strict(lib):
    with dial(lib) as s, s.makefile("rb") as f:
        s.sendall(wire(op="subscribe")+request("Winter"))
        assert get(f)["reader"] == "paged"
        return get(f)


def exercise(lib, size):
    t = lib.start()
    p = Take()
    try:
        p.key(lib.launch("page")+"\r", .05)
        p.wait("Paged")
        p.wait("Current", 12)
        p.wait("Archive 2")
        cold = (clock()-t)*1000
        rows = census(lib, size)
        def reads():
            return collections.Counter((lib.root / "reads").read_text().splitlines())
        startup = reads()
        p.key("aDraft kept")
        before = strict(lib)
        t = lib.update(burst=1)
        if lib.notices:
            p.wait("Stale")
            assert "Archive 2 · Cut 1" not in p.vt.text()
            assert "Draft kept" in p.vt.text()
        p.wait("Archive 2 · Cut 1", 10)
        burst = (clock()-t)*1000
        after = strict(lib)
        assert before["revision"] != after["revision"] and "Cut 1" in after["items"][0]["title"]
        assert reads()["target 250"] == 1
        t = lib.update(single=2)
        p.wait("Winter · Cut 2", 10)
        single = (clock()-t)*1000
        assert "Draft kept" in p.vt.text()
        assert reads()["target 1"] == 1
        total = reads()
        lib.update(offline=True)
        p.wait("Stale", 10)
        assert strict(lib)["kind"] == "unavailable"
        assert "Winter · Cut 2" in p.vt.text()
        t = lib.update(offline=False)
        p.wait("Current", 10)
        restored = (clock()-t)*1000
        assert "Draft kept" in p.vt.text()
        # Wait for four unchanged checks, each fenced by a second census.
        # Place a change just after the reader starts its longest quiet wait.
        pages = (1890 if size == 500 else 13322) // 16384 + 1
        assert startup["inventory"] == 2 * pages
        target = reads()["inventory"] + 4 * 2 * pages
        deadline = clock() + (65 if lib.notices else 25)
        while reads()["inventory"] < target:
            assert clock() < deadline, "No quiet inventory"
            p.hold(.05)
        p.hold(.2)
        t = lib.update(single=3)
        p.wait("Winter · Cut 3", 10)
        quiet = (clock()-t)*1000
        assert "Draft kept" in p.vt.text()
        through_quiet = reads()
        # Omit a notice on purpose. Measure repair separately from normal delivery.
        t = lib.update(single=4, notify=False)
        p.wait("Winter · Cut 4", 18)
        repair = (clock()-t)*1000
        assert "Draft kept" in p.vt.text()
        assert strict(lib)["freshness"] == "current"
        return dict(size=size, notices=lib.notices, rows=rows, cold_ms=cold, burst_ms=burst, single_ms=single,
                    quiet_single_ms=quiet, recovery_ms=restored, through_census=startup,
                    through_updates=total, through_quiet=through_quiet, omitted_notice_ms=repair)
    finally:
        p.key("\x04")
        p.shell()
        p.close()


if __name__ == "__main__":
    for size in (500, 5000):
        with Library(size, "paged", notices="--poll" not in sys.argv) as lib:
            print(json.dumps(exercise(lib,size)), flush=True)
