"""Check the whole paged census, then time actual movement and mark paints."""
import json
import os
from benchmark import quantiles
from faults import dial, get, request, wire
from shared import Library, Take, clock, DOWN, ESC


def current_page(stream, query_id, previous):
    """A renewal may already be on the wire when we cancel the last page."""
    while True:
        frame = get(stream)
        if frame["queryId"] == query_id:
            assert frame["kind"] == "page" and frame["freshness"] == "current", frame["kind"]
            return frame
        # Swallow only a renewed reading for the immediately preceding slot.
        # A changed revision still invalidates the entire census.
        assert previous is not None and frame["queryId"] == previous["queryId"], "Unrelated reply"
        assert frame["kind"] == "delta" and frame["freshness"] == "current", frame["kind"]
        assert frame["base"] == frame["revision"] == previous["revision"], "Revision changed"
        assert frame["observedAt"] > previous["observedAt"], "Reading did not advance"
        assert frame["items"] == [], "Same revision changed rows"
        previous = frame


def census(lib, size):
    with dial(lib) as s, s.makefile("rb") as stream:
        s.sendall(wire(op="subscribe"))
        assert get(stream)["kind"] == "ready"
        previous = None
        def read(q="", **options):
            nonlocal previous
            packet = request(q, **options)
            s.sendall(packet)
            page = current_page(stream, json.loads(packet)["queryId"], previous)
            s.sendall(wire(op="cancel", queryId=page["queryId"]))
            previous = page
            return page

        pages = [read(offset=i) for i in range(0, size+1, 30)]
        assert len({p["revision"] for p in pages}) == 1
        assert all(p["total"] == size+1 and p["titles"] == size for p in pages)
        for a,b in zip(pages, pages[1:]):
            assert a["next"] == b["items"] and a["items"] == b["previous"]
        rows = [row for p in pages for row in p["items"]]
        keys = {row.get("key") for row in rows}
        assert len({row["id"] for row in rows}) == size+1
        assert {f"m-{i}" for i in range(1, size-119)} <= keys
        assert {f"e-{i}" for i in range(101,221)} <= keys
        assert read("S01E03")["items"][0]["key"] == "e-103"
        assert read("FRÜHLING 37")["items"][0]["key"] == "m-37"
        return len(rows)


def time_keys(lib, burst=True):
    p = Take()
    try:
        p.key(lib.launch(flags="--motion Skip --mouse")+"\r",.05)
        p.wait("Current")
        p.key("3b")
        p.wait("LIBRARY")
        # Select the second row using an SGR mouse press.
        p.key(ESC+"[<0;23;5M")
        p.wait("Ask about Archive 2")
        before = p.bytes
        def inventories():
            if hasattr(lib, "reads"):
                return lib.reads()["inventory"]
            return (lib.root / "reads").read_text().splitlines().count("inventory")
        count = inventories()
        moves, marks = [], []
        for i in range(500):
            for key, cell in [(DOWN, "Ask about Archive 3"), (ESC+"[A", "Ask about Archive 2")]:
                t = clock()
                os.write(p.fd,key.encode())
                p.wait(cell)
                moves.append((clock()-t)*1000)
        for i in range(500):
            for key, cell in [(" ", "1 marked"), ("x", "0 marked")]:
                t = clock()
                os.write(p.fd,key.encode())
                p.wait(cell)
                marks.append((clock()-t)*1000)
        p.key(DOWN*35, .1)
        p.wait("Ask about Archive 37")
        p.key(" s")
        p.wait("›✓ Archive 37")
        p.key("s")
        p.wait("›✓ Archive 37")
        observed = inventories()-count
        result = dict(move_ms=quantiles(moves), mark_ms=quantiles(marks),
                      bytes=p.bytes-before, inventories_during_navigation=observed)
        if burst:
            lib.update(burst=8)
            p.wait("›✓ Archive 37 · Cut 8")
            result["inventories_including_burst"] = inventories()-count
        return result
    finally:
        p.key("\x04")
        p.shell()
        p.close()


def panels(lib):
    """First detail for each of 100 identities, then 100 live local filters."""
    p = Take()
    try:
        p.key(lib.launch()+"\r",.05)
        p.wait("Current")
        p.key("3b",.04)
        p.wait("LIBRARY")
        detail = []
        before = p.bytes
        # Each identity is new to this viewer. Three page boundaries exercise
        # the adjacent-window prefetch without bulk transfer to the PTY.
        for n in range(2,102):
            os.write(p.fd,DOWN.encode())
            p.wait(f"Ask about Archive {n} (")
            t = clock()
            os.write(p.fd,b"\r")
            p.wait("Catalog · m-"+str(n)+" ")
            p.wait("Current · read only")
            assert f"Archive {n} " in p.vt.text()
            detail.append(1000*(clock()-t))
            os.write(p.fd,b"\x1b[D")
            p.wait("Enter Open")
        traffic = p.bytes-before
        p.key("f",.02)
        p.wait("Filter ─ loaded rows")
        filters=[]
        before = p.bytes
        for n in range(100):
            name = "Archive "+str(101+n%8)
            t = clock()
            os.write(p.fd,("\x15"+name).encode())
            p.wait("› "+name+"▌")
            assert name in p.vt.text().split("Agent")[0]
            assert "1 match " in p.vt.text()
            filters.append(1000*(clock()-t))
        return dict(first_detail_ms=quantiles(detail),filter_ms=quantiles(filters),
                    detail_and_browse_bytes=traffic,filter_bytes=p.bytes-before)
    finally:
        p.key("\x04",.05)
        p.shell()
        p.close()


if __name__ == "__main__":
    for size in (500, 5000):
        with Library(size) as lib:
            lib.start()
            print(json.dumps(dict(size=size, rows=census(lib,size),
                                  **panels(lib), **time_keys(lib))),flush=True)
