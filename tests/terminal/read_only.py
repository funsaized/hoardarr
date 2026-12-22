"""Exercise the shared UI and socket without issuing any fixture writer commands."""
import contextlib
import collections
import hashlib
import json
import subprocess

from components import one
from expiry import unavailable
from faults import dial, get, wire
from shared import ROOT, Take


def fingerprint(page, expected):
    """Include resources outside the view, independent data IDs and versions."""
    rows = page["results"]
    if (page["limited"] is not False or page.get("nextCursor") is not None
            or len(rows) != expected or any(len(r) != 10 or not r[6] for r in rows)
            or len({r[6] for r in rows}) != expected):
        raise ValueError(f"Incomplete Swamp inventory, got {len(rows)} rows, expected {expected}")
    data = json.dumps(sorted(rows, key=lambda r: r[6]), separators=(",", ":")).encode()
    return hashlib.sha256(data).hexdigest()


def blocked(lib, panes, status):
    for index, pane in enumerate(panes):
        pane.wait(status, 60)
        pane.key("\r", .04)
        pane.wait("Read-only")
        assert f"Draft{index}▌" in pane.vt.text()
        if status == "Stale":
            assert "Current" not in pane.vt.text()
    with dial(lib) as client, client.makefile("rb") as stream:
        client.sendall(wire(op="subscribe"))
        assert get(stream)["kind"] == "ready"
        client.sendall(wire(op="messages.put"))
        assert not stream.readline()


def inventory_probe(lib):
    shapes = json.loads(subprocess.check_output(
        lib.deno + [ROOT / "tests/terminal/query_shapes.ts", "--all"], env=lib.env))
    expected = lib.profile["starting_resources"]

    def census():
        page, _ = one(lib, shapes["inventory"])
        kinds = collections.Counter((r[1], r[4]) for r in page["results"])
        count = len(page["results"])
        if count < expected or kinds["artwork", "image"] != 1:
            raise ValueError(f"Unexpected synthetic census {kinds}")
        # Retain any auxiliary resources Swamp creates when running the
        # seeding methods. The seed's projected rows are checked separately.
        return fingerprint(page, count), count, sorted([*key, n] for key, n in kinds.items())

    return census


def measure(lib):
    census = inventory_probe(lib)
    before, count, kinds = census()
    launcher = None
    if lib.reader == "paged":
        launcher = lib.root / "read-only-test-link"
        launcher.symlink_to(lib.official)
        lib.env["HOARDARR_SWAMP"] = str(launcher)
    lib.start()
    with contextlib.ExitStack() as stack:
        panes = [stack.enter_context(contextlib.closing(Take())) for _ in range(4)]
        for i, pane in enumerate(panes):
            pane.key(lib.launch(f"viewer{i}") + "\r", .04)
        for i, pane in enumerate(panes):
            pane.wait("Current", 60)
            pane.wait("Archive 2")
            pane.key(f"aDraft{i}", .05)
            pane.wait(f"Draft{i}▌")
        blocked(lib, panes, "Current")
        with unavailable(lib, launcher):
            blocked(lib, panes, "Stale")
        for pane in panes:
            pane.wait("Current", 60)
            pane.key("\x04", .05)
            pane.shell()
    lib.stop()
    after, final_count, final_kinds = census()
    assert count == final_count and kinds == final_kinds
    assert not lib.commits and after == before
    return dict(before=before, after=after, resources=count, kinds=kinds, viewers=4,
                denied_drafts=8, denied_requests=2, writer_commands=len(lib.commits),
                reads=lib.reads(), evidence=lib.evidence())


def probe(lib, profile):
    """Use the same four viewers and unfiltered Swamp inventory on every storage profile."""
    with lib:
        result = measure(lib)
    print(json.dumps(dict(size=lib.profile["size"], reader=lib.reader, profile=profile,
                          read_only=result)), flush=True)
