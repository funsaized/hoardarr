"""Reconcile the SSH peer's byte checks with prefix paints for each individual link.

An edit reaching the PTY does not prove a paint. The original echo, missed input
and timeout gates remain in force, including when another attempt succeeds.
"""
import argparse
import json
from pathlib import Path

from gates import transport_misses
from release_evidence import regular, digest, require
from ssh_pressure import boundary
from verify_results import required


LINKS = {(mode, rtt) for mode in ("direct", "tmux") for rtt in (80, 160)}


def reconcile(sample):
    """Check independent timestamps, bytes, and the matching prefix witness."""
    require((sample["mode"], sample["rtt_ms"]) in LINKS, "Unknown link")
    if "failed" in sample:
        require(sample["failed"] == "ssh" and sample["elapsed"] == "Infinity", "Unknown failure")
        return dict(pty="UNTESTED", paints="FAIL", timing_and_paint="FAIL",
                    sent=len(sample["sent_us"]) if "sent_us" in sample else None,
                    elapsed="Infinity", completed=sample["completed"])
    result = transport_misses(sample)
    matched = sample.get("matched_at_pty")
    total = len(sample["echo_samples_ms"]) + sample["timeouts"]
    peer = {}
    if any(k in sample for k in ("sent_us", "peer_us_bytes", "boundary", "matched_at_pty")):
        sent = sample["sent_us"]
        trace = boundary(sent, sample["peer_us_bytes"])
        require(trace == sample["boundary"], "Changed peer trace")
        require(len(sent) == total, "Unaccounted edit")
        peer = dict(pty_writes=trace["input_writes"], largest_write_bytes=trace["largest_input_bytes"],
                    clustered=len(trace["clustered_edits"]))
    # Early peers only counted bytes, so never infer an exact sequence from them.
    arrived = "UNTESTED" if matched is None else ("PASS" if matched == total else "FAIL")
    lost = sample["missed_inputs"]
    skipped = sample["dropped_frames"]
    timed_out = sample["timeouts"]
    visible = total - skipped - timed_out
    require(0 <= lost <= skipped and visible >= 0, "Inconsistent paint counts")
    return dict(pty=arrived, sent=total, matched_at_pty=matched, **peer,
                visible=visible, dropped_frames=skipped,
                unconfirmed_across_clear=lost, timeouts=timed_out,
                paints="PASS" if visible == total and total >= 1000 else "FAIL",
                timing_and_paint="FAIL" if result["misses"] else "PASS",
                misses=result["misses"])


def report(path):
    spec = json.loads(path.read_bytes())
    paths = {(p, reader, size, mode, rtt): [] for p, reader, size, test in required()
             if test == "clients" for mode, rtt in LINKS}
    for item in spec["logs"]:
        profile, reader, size, phase = item["key"]
        if phase not in ("clients", "release"):
            continue
        source = regular(path.parent, item["file"])
        require(digest(source) == item["sha256"], "Changed transport input")
        seen = set()
        for number, line in enumerate(source.read_text().splitlines(), 1):
            if not line.lstrip().startswith("{"):
                continue
            try:
                sample = json.loads(line)
            except ValueError:
                require(item["exit"] != 0, "Unreadable successful run")
                break
            if "rtt_ms" not in sample:
                continue
            key = profile, reader, size, sample["mode"], sample["rtt_ms"]
            require(key in paths and key not in seen, "Unexpected transport sample")
            if "failed" in sample:
                require(item["exit"] != 0, "Unreported SSH failure")
            else:
                require(sample["reader"] == reader and sample["size"] == size, "Wrong profile")
            seen.add(key)
            paths[key].append(dict(file=item["file"], line=number, exit=item["exit"],
                                   **reconcile(sample)))
        require(item["exit"] != 0 or len(seen) == len(LINKS), "Missing transport sample")
    return [{"link": list(key), "attempts": attempts} for key, attempts in sorted(paths.items())]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    print(json.dumps(report(parser.parse_args().manifest), indent=2, allow_nan=False))
