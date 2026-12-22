"""Read asciicast bytes with libvterm only. No writer, client or renderer imports."""
import hashlib
import json
from pathlib import Path
import sys
from take import Terminal

HERE = Path(__file__).resolve().parent
if not __debug__:
    raise RuntimeError("Assertions required")


def verify(path, checks, track=False, *, earliest=None):
    vt = Terminal()
    elapsed = 0
    frames = {}
    pointer = []
    earliest = earliest or {}
    with path.open() as stream:
        h = json.loads(next(stream))
        assert h["version"] == 3 and (h["term"]["cols"], h["term"]["rows"]) == (80, 24)
        for i, line in enumerate(stream, 1):
            delay, kind, data = json.loads(line)
            elapsed += delay
            if kind == "r":
                vt.resize(*map(int, data.split("x")))
                continue
            assert kind == "o"
            vt.feed(data.encode())
            screen = vt.text()
            if (checks and i >= earliest.get(checks[0][0], 1)
                    and all(s in screen for s in checks[0][1:])):
                frames[checks.pop(0)[0]] = i
            if track and "accepted" in frames and "cleared" not in frames:
                lines = screen.split("Agent")[0].splitlines()
                found = [j for j, row in enumerate(lines) if "Radio Salt" in row]
                assert len(found)==1 and "›" in lines[found[0]] and "i Evidence" in screen, (i,screen)
                pointer.append(found[0])
                if "recent" not in frames:
                    assert "Verified" not in lines[found[0]], (i,screen)
            if not track and "lost" in frames and "lookup" not in frames:
                assert "Reported · still on disk" not in screen
    assert not checks, checks
    if track:
        assert len(set(pointer))==1 and len(pointer)>=14, pointer
    return dict(frames=frames,seconds=round(elapsed,4),focusedFrames=len(pointer),
                sha256=hashlib.sha256(path.read_bytes()).hexdigest())


def check(flow, library, proof):
    assert proof["delivered"]==0 and proof["receipts"]==1 and proof["removed"]
    assert proof["status"]=="wanted"
    assert proof["sha256"]==hashlib.sha256(b"Hoardarr fixture: harmless text, not an actual media download.\n").hexdigest()
    queue = verify(flow, [
        ("accepted","Queue","ACTIVE ONLY","Accepted","Search queued"),
        ("selected","Selected","Submission pending"),
        ("downloading","Downloading","Awaiting verification"),
        ("receiving","99% received","+8 MiB / 2s","No copy yet"),
        ("lostHash","Downloading"),
        ("seed","100% · Seeding","Awaiting verification"),
        ("pausedSeed","Seed paused","Awaiting verification"),
        ("stopped","Seed stopped","Awaiting detach confirmation"),
        ("detached","Ready to copy","Detach confirmed"),
        ("conflict","Copy failed","Staging kept"),
        ("published","Published · checking","Receipt pending"),
        ("recent","Now in Recent · Enter follow"),
        ("follow","Verified 00:14 · Recent","Cleanup pending","v Receipt","Safe Harbour"),
        ("cleared","Staging cleared","v Receipt","Verified 00:14 · Recent"),
        ("boot","0 gaining bytes","4 waiting on VPN","1 owner pause","1 isolated","02:06:00Z"),
        ("held","Waiting on VPN","Paper Machines","Owner pause","Amber","Isolated"),
        ("settled","3 admitted · 2 gaining bytes","02:08:04Z","North Quay E05","220 → 244 MiB / 4s",
         "Last Ferry","384 → 400 MiB / 4s","The Clock","120 → 120 MiB / 4s","No growth yet",
         "Glass Antenna","Waiting for slot","Paper Machines","2026-12-18T01:01:00Z",
         "Amber","Interrupted probe","operator inspection"),
        ("shell","demo $")
    ], True)
    correction = verify(library, [
        ("first","first/connect"),
        ("queue","Radio Salt","Recent","Staging cleared"),
        ("manifest","Copy · present","63 bytes",proof["sha256"],"Report wrong release"),
        ("back","[ Back ]","Report wrong release"),
        ("report","[ Report wrong release ]"),
        ("unconfirmed","reply unconfirmed"),
        ("lost","client_loop: send disconnect"),
        ("second","second/connect"),
        ("lookup","Checking saved key"),
        ("reported",proof["report"],proof["request"],"Reported · still on disk"),
        ("preview","Independent export checked","Movies/Radio Salt (2026)/Radio Salt (2026).mkv",
         "recorded and current SHA-256",proof["sha256"],"Total 63 bytes","Remove local copy"),
        ("unchecked","[ ] I exported","[ Back ]"),
        ("checked","[x] I exported","[ Back ]"),
        ("remove","[ Remove local copy ]"),
        ("pending","Removal queued",proof["archive"]),
        ("completed","Archive completed · 63 bytes removed",proof["archive"]),
        ("shell","demo $")
    ])
    return dict(queue=queue,correction=correction)


def check_measurements(evidence):
    from gates import misses, verify_series

    for profile in ("host_proxy", "guest_reference"):
        runs = evidence[profile]
        assert [r["measurement"]["size"] for r in runs] == [500, 5000]
        for r in runs:
            run = r["measurement"]
            assert run["reader"] == "companion"
            expected = r["fixture"]["starting_resources"] - 1
            assert r["fixture"]["comparison"]["resources"] == expected
            assert run["comparison_after"]["resources"] == expected
            failed = misses(run)["misses"]
            assert [f for f in failed if "required" in f] == r["insufficient_samples"]
            assert [f for f in failed if "required" not in f] == r["limit_misses"]
    for r in evidence["intake_proxy"]:
        assert len(r["samples"]) == r["completed"] == r["requested"] == 100
        verify_series(r["samples"], dict(n=100, p50=r["percentiles"]["50"],
                     p95=r["percentiles"]["95"], p99=r["percentiles"]["99"],
                     max=r["percentiles"]["100"]))
    for r in evidence["read_only_host"]:
        check = r["read_only"]
        assert check["before"] == check["after"] and check["writer_commands"] == 0
    for r in evidence["outages_host"]:
        assert len(r["samples"]) == 3
        for column, metric in enumerate(("stale_after_expiry_ms", "recovery_cells_ms", "strict_recovery_ms")):
            verify_series([row[column] for row in r["samples"]], r[metric])


if __name__ == "__main__":
    if len(sys.argv)==3:
        flow, library = map(Path, sys.argv[1:])
        result = check(flow/"replay.cast",library/"library.cast",
                       json.loads((library/"run.log").read_text().splitlines()[-1]))
    else:
        evidence = json.loads((HERE/"milestone4.json").read_text())
        result = check(HERE/"milestone4-queue.cast",HERE/"milestone4-library.cast",evidence["library"])
        assert evidence["recordings"]==result
        check_measurements(evidence)
    print(json.dumps(result))
