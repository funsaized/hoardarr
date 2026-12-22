"""Check both recordings and recompute launch percentiles independently of the renderer."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from check_curator import check

here = Path(__file__).resolve().parent
original = here / "milestone6.json"
limits = json.loads(original.read_text())["limitsMs"]


def failures(proxies):
    result = []
    assert set(proxies) == {"host", "guest"}
    for profile, series in proxies.items():
        assert [r["size"] for r in series] == [500, 5000]
        for i, r in enumerate(series):
            assert r["cell_checks"] == dict(edit=1000, preview=100, sample=100, single=5, burst=5)
            assert r["missed_inputs"] == r["dropped_frames"] == r["timeouts"] == 0
            assert not r["inventories_during_keys"]
            samples = r["launch_ms"]["samples"]
            assert len(samples) == 120
            for state in ("cold", "corrupt", "restart", "warm"):
                rows = [s for s in samples if s[0] == state]
                assert len(rows) == 30 and all(0 <= s[1] <= s[2] for s in rows)
                for j, name in enumerate(("input_armed_"+state, "first_echo_"+state, state), 1):
                    ordered = sorted(s[j] for s in rows)
                    assert r["ms"][name] == dict(n=30, p50=ordered[14], p95=ordered[28],
                                                 p99=ordered[29], max=ordered[29])
            for key, thresholds in limits.items():
                observed = r["ms"][key]
                if observed["p95"] > thresholds[i]:
                    result.append(dict(profile=profile, size=r["size"], check=key,
                                       p95ms=observed["p95"], limitms=thresholds[i], n=observed["n"]))
    return result


def recordings():
    result = {}
    for name in ("committed", "reserved"):
        root = here/"milestone6/followup"/name
        oracle = json.loads((root/"oracle.json").read_text())
        assert oracle["cut"] == name and oracle["reserved"] == 2576980378
        result[name] = dict(oracle=oracle, cells=check(root, oracle, inline=True))
    return result


def verify_recordings(approved):
    """Retain the original frame references and verify the actual post-SSH cells."""
    observed = recordings()
    expected = deepcopy(approved)
    references = {}
    for name in ("committed", "reserved"):
        historical = expected[name]["cells"]["curator"]["frames"]
        fresh = observed[name]["cells"]["curator"]["frames"]
        # The original checker saw leftover text on the local shell. Only this
        # pointer may move, strictly forward and before the next confirmation.
        previous = historical["again"]
        assert previous == historical["before"] + 1
        assert previous < fresh["again"] < historical["lost"]
        references[name] = dict(original=previous, reconnected=fresh["again"])
        historical["again"] = fresh["again"]
    assert observed == expected
    return references


if __name__ == "__main__":
    assert __debug__
    followup = here/"milestone6-followup.json"
    prior = json.loads((here/"milestone6-integration.json").read_text())["prior"]
    assert hashlib.sha256(followup.read_bytes()).hexdigest() == prior[followup.name]
    data = json.loads(followup.read_text())
    assert data["originalSha256"] == hashlib.sha256(original.read_bytes()).hexdigest()
    frames = verify_recordings(data["recordings"])
    assert data["failures"] == failures(data["proxies"])
    assert [r["writer"] for r in data["share"]] == ["baseline", "host", "guest"]
    for row in data["share"]:
        g = row["guest"]
        assert row["hostPayloadBytes"] == 0 and not g["effects"] and g["volumes"] == 1
        assert "quota" in g["holds"][1] and all("exceeds" in g["holds"][i] for i in (0, 2, 3))
    assert [t["role"] for t in data["local"]] == [
        "staging", "destination", "staging-bounded", "destination-bounded"]
    for trial in data["local"]:
        assert trial["workerExit"] == -9 and trial["competitor"] == "ENOSPC"
        assert trial["afterRemount"]["used"] == trial["afterRemount"]["limit"] == trial["verifiedBytes"]
        assert trial["afterWrite"]["free"] >= trial["floor"] and trial["pressure"]["available"] == 0
        assert not trial["authorized"]
        if trial["role"].endswith("-bounded"):
            assert trial["sparseGrowth"] == trial["extraByte"] == "EFBIG"
            assert trial["sidecar"] == "EACCES"
        else:
            assert trial["sparseBytes"] > trial["verifiedBytes"] and trial["sparseBlocks"] == 0
    print(json.dumps(dict(launches=480, recordings=4, failures=data["failures"],
                          review_frames=frames)))
