"""Time the installed Stats range controls against a real generated receipt."""
import json
import re
import sys
import time

from installed import DOWN, ESC, UP, Owner, query, read, running, seed
from matrix import compare


def switch(p, period, totals):
    ranges = ["1h", "24h", "7d"]
    for _ in range(3):
        screen = p.vt.text()
        selected = next((s.strip() for s in screen.splitlines() if s.strip().startswith("›")), "")
        if period + " range" in selected:
            break
        index = next((i for i, label in enumerate(ranges) if label + " range" in selected), None)
        assert index is not None, screen
        p.key(DOWN if ranges.index(period) > index else UP, .1)
    else:
        raise AssertionError("Range selector unavailable\n" + p.vt.text())
    # The terminal suppresses repeated Enter within 140 ms. Deliberately
    # select each range once. Start the timer at the actual key injection.
    p.hold(.18)
    start = time.monotonic()
    p.key("\r", 0)
    interim = 0
    while True:
        if time.monotonic() - start >= 6 or not p.pump(.1):
            raise AssertionError("Stats did not settle\n" + p.vt.text())
        screen = p.vt.text()
        assert totals.search(screen), screen
        if "Refreshing" in screen:
            interim += 1
            assert "Last known reading" in screen and "Live count unknown" in screen, screen
            continue
        if re.search(r"✓\s+" + period + " range", screen):
            assert "unavailable · R to retry" not in screen, screen
            break
    cursor = next((s.strip() for s in screen.splitlines() if s.strip().startswith("›")), "")
    assert period + " range" in cursor, screen
    print(json.dumps(dict(range=period, ms=round((time.monotonic()-start)*1000, 3),
                          retained=True, interim=interim, focused=period + " range" in cursor,
                          before=selected, after=cursor)), flush=True)


def snapshot():
    return sorted(json.dumps(record, sort_keys=True) for record in query("true"))


def exercise(reader):
    seed()
    with running(reader):
        receipt = compare()
        assert sum(file["bytes"] for file in receipt["files"]) == 63
    with running(reader, enable=False):
        before = snapshot()
        # A demo cycle can verify its scheduled exemplar alongside our pinned film.
        # Use *all* durable receipts as the oracle, independently of the terminal.
        records = query('modelName=="pipeline" && specName=="deliveryReceipt"')
        count = len(records)
        size = sum(x["receipt"]["totalBytes"] for x in records)
        assert count and size >= 63
        totals = re.compile(rf"\b{count} verified deliveries\s+{size:,} B\b")
        print("Independent receipt totals", count, size, flush=True)
        for period in ("1h", "24h", "7d"):
            stats = read("library.stats", range=period)
            detail = (stats["range"], stats["transfers"], stats["verifiedBytes"])
            assert detail == (period, count, size), (period, detail)
        p = Owner("stats.cast", "Stats ranges on a verified delivery")
        try:
            p.resize(110, 36)
            p.launch("ranges")
            p.see("Z", f"{count} verified deliveries")
            switch(p, "1h", totals)
            for period in ("24h", "7d", "1h", "24h", "7d", "1h", "7d"):
                switch(p, period, totals)
            p.see(ESC, "✓  1h range")
            p.key("\x04", .1)
            p.shell()
        finally:
            p.close()
        assert snapshot() == before
        print("Stats read-only, original receipt and catalog intact")


if __name__ == "__main__":
    exercise(sys.argv[1])
