"""Read back every measured mutation through an independent CLI in the sealed demo."""

from datetime import datetime
from collections import Counter
import hashlib
import os
import json
from pathlib import Path
import re
import subprocess as sp
import time
import uuid


def millis():
    return time.time_ns() / 1e6


def timestamp(value):
    return datetime.fromisoformat(value).timestamp() * 1000


def command(size, *args, frame=None):
    assert size in (500, 5000) and not Path("/etc/hoardarr/instance.json").exists()
    return sp.run(
        [
            "bash",
            "-c",
            'source tests/owner_perf/guest.sh "$1" check; shift; cd "$repo"; exec "$@"',
            "qualified-cli",
            str(size),
            *args,
        ],
        input=json.dumps(frame) if frame else None,
        capture_output=True,
        text=True,
        timeout=600 if args[0] == "deno" else 300,
        env=dict(os.environ, HOARDARR_OWNER_TRACE="1", SWAMP_DATA_TIMINGS="1"),
    )


def cli(size, *args, frame=None, writer=None, timings=None):
    reply = command(size, *args, frame=frame)
    if reply.returncode and writer:
        kind = "workflow" if writer.startswith("perf-") else "method"
        key = "--workflow" if kind == "workflow" else "--model"
        report = command(
            size, "swamp", "report", "get", "@swamp/" + kind + "-summary", key, writer, "--json"
        )
        try:
            summary = json.loads(report.stdout)
        except ValueError:
            summary = None
        # Only emit an enum. The user can inspect the structured failure in the disposable demo.
        raise RuntimeError("Report available" if summary else "Report unavailable")
    if timings is not None:
        for line in reply.stderr.splitlines():
            try:
                record = json.loads(line)
                moment = record.get("dataCommit") or record.get("committed")
                if type(moment) is int and type(record.get("created")) is int:
                    timings.append((record["created"], moment))
            except (ValueError, TypeError, AttributeError):
                pass
    reply.check_returncode()
    return json.JSONDecoder().raw_decode(reply.stdout)[0]


def query(size, predicate, select):
    value = cli(
        size,
        "swamp",
        "data",
        "query",
        predicate,
        "--select",
        select,
        "--limit",
        "5000",
        "--sort",
        "createdAt:asc",
        "--json",
    )
    assert not value["limited"] and not value.get("nextCursor")
    return value["results"]


def message(size, key, actor, label):
    assert actor in ("board", "operator", "adapter.local")
    assert re.fullmatch(r"[A-Za-z0-9 -]{3,72}", label)
    assert re.fullmatch(r"[a-f0-9-]{36}", key)
    raw = json.dumps([actor, key], separators=(",", ":")).encode()
    expected = "msg-" + hashlib.sha256(raw).hexdigest()
    rows = query(
        size,
        'modelName=="requests" && specName=="message" && name in ["' + expected + '"]',
        "[version,createdAt,attributes.actor,attributes.input.key,attributes.input.text]",
    )
    assert len(rows) == 1
    version, created, actual, unique, text = rows[0]
    assert version == 1 and unique == key and actual == actor and text == label
    return {"created": timestamp(created), "verified": millis(), "version": version}


def external(size, actor, label):
    assert actor in ("adapter.local", "operator")
    assert re.fullmatch(r"[A-Za-z0-9 -]{3,72}", label)
    key = str(uuid.uuid4())
    started = millis()
    timings = []
    result = cli(
        size,
        "/opt/hoardarr/bin/hoardarr",
        "library",
        "call" if actor == "operator" else "adapter-call",
        "--json",
        "--dir",
        f"/var/lib/astra-perf-{size}/control",
        writer="requests",
        timings=timings,
        frame={"version": 1, "op": "messages.put", "input": {"key": key, "text": label}},
    )
    completed = millis()
    assert result["state"] == "saved" and result["actor"] == actor
    checked = message(size, key, actor, label)
    match = [t for created, t in timings if created == checked["created"]]
    return {
        "started": started,
        "completed": completed,
        **checked,
        "commit": match[0] if len(match) == 1 else None,
    }


def census(size):
    catalog = query(size, 'modelName=="movie-catalog" && specName=="movie"', "id")
    shows = query(size, 'modelName=="episode-catalog" && specName=="episode"', "id")
    receipts = query(size, 'modelName=="pipeline" && specName=="deliveryReceipt"', "id")
    decisions = query(
        size,
        'modelName=="requests" && specName=="message"',
        '["reply" in attributes && attributes.reply!=null, attributes.createdAt]',
    )
    assert len(catalog) + len(shows) == size
    assert len(receipts) == int(0.536 * size) and len(decisions) >= 180
    return {
        "movies": len(catalog),
        "episodes": len(shows),
        "receipts": len(receipts),
        "pending": sum(not row[0] for row in decisions),
        "time": millis(),
    }


def fixture(size):
    # Only on the quiescent, freshly seeded fixture. A cursor is not a
    # snapshot. A later board/write comparison uses independent key proofs.
    expected = {
        "movie-catalog": size - 120,
        "episode-catalog": 120,
        "requests": 234,
        "pipeline": 776 if size == 500 else 7688,
        "artwork": 381 if size == 500 else 401,
    }
    seen, pages, cursors, counts = set(), [], set(), Counter()
    args = []
    while True:
        data = cli(
            size,
            "swamp",
            "data",
            "query",
            'specName != ""',
            "--select",
            "[modelName,id,version]",
            "--sort",
            "createdAt:asc",
            "--limit",
            "5000",
            *args,
            "--json",
        )
        pages.append(len(data["results"]))
        for name, identity, version in data["results"]:
            assert version == 1 and identity not in seen and identity
            seen.add(identity)
            counts[name] += 1
        token = data.get("nextCursor")
        if not token:
            assert not data.get("limited")
            break
        assert token not in cursors and len(pages) < 4
        cursors.add(token)
        args = ["--cursor", token]
    assert counts == expected and len(pages) == (1 if size == 500 else 3)
    return {"resources": dict(counts), "pages": pages, "unique": len(seen)}


def marks(size, count):
    """Check the exact set, including every earlier receipt and every version."""
    assert type(count) is int and 0 <= count <= 200
    epoch = int(Path("epoch").read_text())
    rows = query(
        size,
        'modelName=="requests" && specName=="arrivalMark"',
        "[attributes.id,version,createdAt]",
    )
    assert len(rows) == count
    times = {}
    for key, version, created in rows:
        subject, when = key.split("@")
        match = re.fullmatch(r"m-([1-9][0-9]*)", subject)
        assert match and version == 1
        index = int(match[1])
        assert index not in times and timestamp(when) == epoch - index * 60000
        times[index] = timestamp(created)
    assert set(times) == set(range(1, count + 1))
    return {
        "marks": count,
        "version": 1 if count else 0,
        "created": times.get(count),
        "verified": millis(),
    }


def receipt(size, acknowledged):
    """Independently check the fixture's exact newest receipt and mark."""
    sha = hashlib.sha256(b"[1]").hexdigest()
    total = hashlib.sha256((sha + "  Evening.mkv\n").encode()).hexdigest()
    name = "delivery-m-1-83-" + total
    data = query(
        size,
        'modelName=="pipeline" && specName=="deliveryReceipt" && name in ["' + name + '"]',
        "[attributes.item,attributes.receipt.verifiedAt,attributes.receipt.manifestSha256,"
        "attributes.manifest.entries[0].sha256,attributes.manifest.entries[0].relativePath]",
    )
    assert len(data) == 1
    subject, at, manifest, digest, file = data[0]
    assert subject == "m-1" and manifest == total and digest == sha and file == "Evening.mkv"
    assert timestamp(at) == int(Path("epoch").read_text()) - 60000
    marks = query(
        size, 'modelName=="requests" && specName=="arrivalMark"', "[attributes.id,version]"
    )
    assert marks == ([[subject + "@" + at, 1]] if acknowledged else [])
    return {"verified": millis(), "marks": len(marks)}


workflow = "perf-observation"


def definition(identity):
    properties = {k: {"type": "string"} for k in ["key", "text"]}
    step = {
        "name": "observe",
        "dependsOn": [],
        "weight": 0,
        "allowFailure": False,
        "task": {
            "type": "model_method",
            "modelIdOrName": "requests",
            "methodName": "putMessage",
            "inputs": {
                "actor": "operator",
                "region": "US",
                "input": {k: "$" + "{{ inputs." + k + " }}" for k in properties},
            },
        },
    }
    return {
        "id": identity,
        "name": workflow,
        "version": 1,
        "description": "Record a qualification note",
        "tags": {"app": "owner-qualification"},
        "concurrency": 1,
        "inputs": {"type": "object", "properties": properties, "required": list(properties)},
        "jobs": [{"name": "main", "concurrency": 1, "dependsOn": [], "weight": 0, "steps": [step]}],
    }


def create(size, resume=False):
    # Author only the scaffold returned by this invocation, like install.ts.
    result = cli(size, "swamp", "workflow", "get" if resume else "create", workflow, "--json")
    assert result["name"] == workflow
    if resume:
        assert not result.get("description") and not result.get("tags")
    path = Path(result["path"])
    root = Path(f"/var/lib/astra-perf-{size}/control")
    instance = Path.cwd() / f"library-{size}" / "instance"
    assert path.is_absolute() and path.is_file() and not path.is_symlink()
    assert path.stat().st_uid == os.getuid() and (
        path.resolve().is_relative_to(root) or path.resolve().is_relative_to(instance)
    )
    path.write_text(json.dumps(definition(result["id"]), indent=2) + "\n")
    cli(size, "swamp", "workflow", "validate", workflow, "--json")
    return {"valid": True}


def scheduled(size, label):
    assert re.fullmatch(r"[A-Za-z0-9 -]{3,72}", label)
    key = str(uuid.uuid4())
    started = millis()
    timings = []
    run = cli(
        size,
        "swamp",
        "workflow",
        "run",
        workflow,
        "--stdin",
        "--json",
        frame={"key": key, "text": label},
        writer=workflow,
        timings=timings,
    )
    completed = millis()
    if run["status"] != "succeeded":
        command(
            size,
            "swamp",
            "report",
            "get",
            "@swamp/workflow-summary",
            "--workflow",
            workflow,
            "--json",
        )
        command(
            size, "swamp", "report", "get", "@swamp/method-summary", "--model", "requests", "--json"
        )
        raise RuntimeError("Scheduled writer failed")
    proof = message(size, key, "operator", label)
    times = [t for created, t in timings if created == proof["created"]]
    return {
        "started": started,
        "completed": completed,
        **proof,
        "commit": times[0] if len(times) == 1 else None,
    }
