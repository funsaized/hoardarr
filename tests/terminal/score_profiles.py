"""Score fresh profile JSONL files named as in terminal-demo.md. This is no release decision."""
import argparse
import collections
import json
from pathlib import Path
import sys

from storage import runtime_sources
from verify_results import (APPROVED, measurement_bytes, HERE, ROOT, calibration, digest, measured_gates, proof_identity,
                            qualify, require, required, result, summarize)


def filename(profile, reader, size, mode):
    prefix = {"demo":"", "compose":"container-", "devvm":"vm-"}[profile]
    suffix = {"suite":"", "recovery":"-revisions", "active_recovery":"-active-recovery"}.get(mode,"-"+mode)
    return f"{prefix}{size}-{reader}{suffix}.jsonl"


def fixture_projections():
    # The milestone 4 catalog added the release and receipt fields. Pin the
    # approved integrated catalog independently of any submitted measurement.
    integrated = json.loads((HERE/"milestone6-integration.json").read_text())
    rows = [entry["fixture"]["comparison"] for entry in integrated["probes"]["hostSwamp"]]
    require(sorted(r["size"] for r in rows) == [500,5000], "Missing reference projections")
    return {str(r["size"]):r["projectionSha256"] for r in rows}


def collect(directories):
    # Use only binary and deterministic fixture identities from the published archive.
    # All timings and statuses must come from the supplied directories.
    expected = json.loads(measurement_bytes(APPROVED))
    programs = expected["recording"]["profile"]["binaries"]
    projections = fixture_projections()
    pins = json.loads((ROOT/"deploy/devvm/pins.json").read_text())["swamp"]
    sources = runtime_sources()
    seen = collections.defaultdict(list)
    runs = {}
    for i, folder in enumerate(directories,1):
        require(folder.is_dir(),"Missing measurement directory")
        for key in required():
            profile, reader, size, mode = key
            paths = (mode,"active","active_recovery") if mode=="suite" else (mode,)
            for name in paths:
                path = folder/filename(profile, reader, size, name)
                if not path.exists():
                    continue
                label = f"{i}/{path.name}"
                try:
                    rows = [json.loads(line) for line in path.read_text().splitlines()]
                    proof_identity(rows, reader)
                    if profile == "devvm":
                        calibration(*rows[:2])
                    meta = rows[2 if profile == "devvm" else 0]
                    require(meta["binaries"] == programs, "Unexpected Deno or Node executable")
                    require(meta["comparison"]["projectionSha256"] == projections[str(size)],
                            "Different synthetic catalog")
                    measured, checks = qualify(rows,profile,name,pins,sources)
                    require(measured == (profile,reader,size,name), "Mislabeled profile")
                except (OSError,IndexError,KeyError,TypeError,ValueError) as error:
                    raise ValueError(label + " cannot be scored. Preserve this attempt.") from error
                state = result(checks)
                repeat = mode != name
                if not repeat or state != "PASS":
                    seen[key].append(state)
                runs[label] = dict(stage="repeat" if repeat else "qualification", profile=profile,
                                   mode=name,sha256=digest(path),checks=checks,status=state)
    return dict(coverage=summarize(seen), measured_gates=measured_gates(dict(runs=runs,attempts=[])),
                runs=runs)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory",nargs="+",type=Path,help="One or more fresh run directories, in order")
    parser.add_argument("--require-pass",action="store_true")
    options = parser.parse_args()
    result_data = collect(options.directory)
    print(json.dumps(result_data,indent=2,allow_nan=False))
    if options.require_pass:
        sys.exit(int(any(r["status"]!="PASS" for group in ("coverage","measured_gates")
                         for r in result_data[group])))
