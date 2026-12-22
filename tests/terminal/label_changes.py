"""Port the display-label lifecycle oracle to the strict terminal read socket."""
import json
import os
from pathlib import Path
import socket
import subprocess
import time
import uuid

from faults import dial, get, request, wire


def exercise(lib):
    # Storage created this new control repo inside the offline namespace.
    # Never accept a repo, subject, name or resource to remove from the caller.
    if not __debug__:
        raise RuntimeError("Requires assertions")
    assert lib.root == Path.cwd() and lib.root.parent == Path("/tmp")
    assert lib.root.name.startswith("terminal-qa-") and lib.root.stat().st_uid == os.getuid() != 0
    assert lib.control.resolve(strict=True) == lib.control == lib.root / "control"
    assert not any(k.startswith("SWAMP_DATASTORE") for k in lib.env)
    assert {name for _, name in socket.if_nameindex()} <= {"lo"}
    assert lib.profile["size"] in (500, 5000) and not lib.commits
    nonce = uuid.uuid4().hex
    key, other = "label-m-37", "label-perf-" + nonce
    model = "@funsaized/hoardarr/requests"

    def call(*args, frame=None):
        def run(argv, payload):
            return subprocess.run([lib.env["HOARDARR_SWAMP"], *argv, "--json"], text=True,
                                  input=payload, capture_output=True, cwd=lib.control, env=lib.env)

        result = run(args, json.dumps(frame) if frame else None)
        if result.returncode and frame:
            report = run(["report", "get", "@swamp/method-summary", "--model", "requests"], None)
            summary = json.loads(report.stdout) if report.returncode == 0 else {}
            print(json.dumps(dict(method=args[3], report=bool(summary),
                                  status=summary.get("status"), fields=sorted(summary))), flush=True)
        result.check_returncode()
        return json.JSONDecoder().raw_decode(result.stdout)[0]

    def owner():
        record = call("behavior", "get", "requests")
        assert record["name"] == "requests" and record["type"] == model
        return str(uuid.UUID(record["id"]))

    behavior = owner()
    methods = call("behavior", "type", "describe", model)["methods"]
    assert any(m["name"] == "renameSubject" for m in methods)

    def inventory():
        records = call("data", "query", 'modelName=="requests" && name in ' + json.dumps([key, other]),
                       "--select", "[modelId,id,name,specName,attributes.subject,attributes.name,version]",
                       "--limit", "5000", "--sort", "createdAt:asc")
        assert not records["limited"] and not records.get("nextCursor")
        return records["results"]

    def exact(name, title):
        assert name in (key, other) and title.endswith(nonce)
        (mid, resource, actual, spec, subject, label, version), = inventory()
        assert mid == behavior and name == actual and spec == "displayLabel"
        assert subject == "m-37" and label == title and version >= 1 and resource
        return resource, version

    def edit(previous, title):
        call("behavior", "run", "requests", "renameSubject", "--stdin",
             frame={"subject": "m-37", "previous": previous, "name": title})
        return exact(key, title)

    def remove(name, title, expected):
        assert owner() == behavior and exact(name, title) == expected
        call("data", "delete", "requests", name, "--yes")
        assert not inventory()

    lib.start()
    steps = []
    with dial(lib) as sock, sock.makefile("rb") as stream:
        sock.settimeout(45)
        sock.sendall(wire(op="subscribe"))
        assert get(stream)["kind"] == "ready"
        revision = subject_id = None

        def verify(step, title, identity, start):
            nonlocal revision, subject_id
            until = time.monotonic() + 30
            while time.monotonic() < until:
                sock.sendall(request("Frühling 37"))
                page = get(stream)
                assert page["kind"] == "page" and page["freshness"] == "current"
                sock.sendall(wire(op="cancel", queryId=page["queryId"]))
                assert page["titles"] == lib.profile["size"]
                item, = [r for r in page["items"] if r["key"] == "m-37"]
                if subject_id is None:
                    subject_id = item["id"]
                assert item["id"] == subject_id
                if page["revision"] != revision and item["title"] == title:
                    revision = page["revision"]
                    steps.append(dict(step=step, elapsed_ms=round((time.monotonic()-start)*1000, 3),
                                      revision=revision, resource=identity))
                    print("Label", step, "verified", flush=True)
                    return
                time.sleep(.1)
            raise AssertionError("Missing label change " + step)

        regular = "Archive 37"
        first, second, last = [prefix + nonce for prefix in ("First ", "Next ", "Last ")]
        assert not inventory()
        verify("original", regular, None, time.monotonic())
        start = time.monotonic()
        initial = edit(regular, first)
        verify("add", first, initial, start)
        start = time.monotonic()
        updated = edit(first, second)
        assert updated != initial
        verify("version", second, updated, start)
        start = time.monotonic()
        remove(key, second, updated)
        verify("remove", regular, None, start)
        start = time.monotonic()
        recreated = edit(regular, last)
        assert recreated != initial
        verify("recreate", last, recreated, start)
        start = time.monotonic()
        assert owner() == behavior and exact(key, last) == recreated
        call("data", "rename", "requests", key, other)
        renamed = exact(other, last)
        verify("rename", last, renamed, start)
        start = time.monotonic()
        remove(other, last, renamed)
        verify("remove-renamed", regular, None, start)
    return dict(label_changes=steps, subject_id=subject_id, owner=behavior, evidence=lib.evidence())
