"""Recompute the recorded hashes, accounting invariants and launch percentiles."""
from hashlib import sha256
import json
from pathlib import Path

root = Path(__file__).resolve().parent


def verify_receipt(row, name, target, reserved):
    raw = b"Hoardarr fixture: harmless text, not an actual media download.\n"
    digest = sha256(raw).hexdigest()
    assert row["target"] == target
    assert row["reserved"] == reserved and row["settled"] == len(raw)
    assert row["sha256"] == digest
    assert row["manifest"] == sha256((digest + "  " + name + "\n").encode()).hexdigest()
    assert row["attempts"] == row["receipts"] == 1


def check_timings(probes, limits):
    failures = []
    for profile, series in probes.items():
        assert [run["size"] for run in series] == [500, 5000]
        for i, run in enumerate(series):
            assert run["missed_inputs"] == run["timeouts"] == run["dropped_frames"] == 0
            assert run["cell_checks"] == dict(edit=1000, preview=100, sample=100, single=5, burst=5)
            samples = run["launch_ms"]["samples"]
            assert len(samples) == 20
            for kind in ("cold", "warm", "restart", "corrupt"):
                rows = [s for s in samples if s[0] == kind]
                assert len(rows) == 5 and all(0 <= s[1] <= s[2] <= s[3] for s in rows)
                for index, name in enumerate(("input_armed_"+kind,"first_echo_"+kind,kind), 1):
                    values = sorted(row[index] for row in rows)
                    assert run["ms"][name]["p95"] == values[-1]
            for key, thresholds in limits.items():
                measured = run["ms"][key]
                if measured["p95"] > thresholds[i]:
                    failures.append(dict(profile=profile, size=run["size"], check=key,
                        p95ms=measured["p95"], limitms=thresholds[i], n=measured["n"]))
    return failures


def check(data):
    for filename, digest in data["prior"].items():
        assert sha256((root/filename).read_bytes()).hexdigest() == digest
    assert len(data["automatic"]) == 3
    assert data["pauseRace"] == dict(pause="rejected", requests=1, revoked=True, replayEffects=0)
    assert data["model"]["winningQuotes"] == 1 and data["model"]["unknownUsageHeld"]
    assert data["pressure"]["duplicateAddHeld"] and data["pressure"]["stagePayloadBytes"] == 0
    for run in data["automatic"]:
        assert run["actor"] == "automation"
        verify_receipt(run, "Night Train 1 (1980).mkv", "m-4101", 2**32)
    assert len(set(row["grant"] for row in data["automatic"])) == len(data["automatic"])
    direct = data["owner"]
    verify_receipt(direct, "Radio Salt (1986).mkv", "m-4002", 2576980378)
    assert direct["source"] == "direct" and direct["status"] == "suggestions"
    assert direct["release"].endswith("-SOUTH.mkv")
    book = data["race"]
    assert len(book["charges"]) == 2 and len(book["decisions"]) == 8
    assert sorted(c["reserved"] for c in book["charges"]) == [100, 200]
    assert sum(c["source"]=="direct" for c in book["charges"]) == 1
    assert sorted(c["decision"] for c in book["decisions"][:4]) == ["count","count","reserved","reserved"]
    automatic, = [c for c in book["charges"] if c["source"]!="direct"]
    assert all(c["decision"]=="shared" and c["target"]==automatic["target"] for c in book["decisions"][4:])
    assert [r["writer"] for r in data["shared"]] == ["baseline","host","guest"]
    for r in data["shared"]:
        assert not r["hostPayloadBytes"] and not r["guest"]["effects"]
        assert "unverified" in r["guest"]["admission"]
        assert all("exceeds" in r["guest"]["holds"][i] for i in (0,2,3))
    limits = json.loads((root/"milestone6.json").read_text())["limitsMs"]
    misses = check_timings(data["probes"], limits)
    assert misses == data["newTimingFailures"]
    print(json.dumps(dict(automatic=len(data["automatic"]), owner=1, launches=80,
                          cellChecks=4840, timingFailures=misses)))


if __name__ == "__main__":
    check(json.loads((root/"milestone6-integration.json").read_text()))
