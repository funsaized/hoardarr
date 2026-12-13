"""After timing, verify independent changes to labels created here in a sealed demo."""

import json
import re
import socket
import sys
import time
import uuid
from http.client import HTTPConnection

import authority


def test_guest(state, port):
    # control.py has verified this project, unit, owner, mount and fictitious
    # installation. Do not accept a resource identifier or path from the caller.
    n = state.n
    origin = "http://127.0.0.1:" + str(port)
    assert 19000 <= port <= 19999 and origin in state.service.read_text()
    assert state.command({"op": "census"})["movies"] == n - 120
    model = "@funsaized/hoardarr/requests"

    def owner():
        info = authority.cli(n, "swamp", "behavior", "get", "requests", "--json")
        assert info["name"] == "requests" and info["type"] == model
        return str(uuid.UUID(info["id"]))

    behavior = owner()
    description = authority.cli(n, "swamp", "behavior", "type", "describe", model, "--json")
    assert any(m["name"] == "renameSubject" for m in description["methods"])

    def read():
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            conn.settimeout(45)
            conn.connect(str(state.stream))
            http = HTTPConnection("127.0.0.1", port)
            http.sock = conn
            http.request(
                "POST",
                "/api/library",
                json.dumps(
                    dict(version=1, op="owner.read", input=dict(view="library", item="m-37"))
                ),
                {"Origin": origin, "Content-Type": "application/json"},
            )
            response = http.getresponse()
            assert response.status == 200
            view = json.loads(response.read())
            row = view["detail"]["row"]
            assert row["key"] == "m-37" and view["summary"]["titles"] == n
            return row["title"], view["catalog"]

    name = "label-m-37"
    token = uuid.uuid4().hex
    other = "label-perf-" + token
    regular = "Archive 37"
    steps = []

    def inventory():
        return authority.query(
            n,
            'modelName=="requests" && name in ' + json.dumps([name, other]),
            "[modelId,id,name,specName,attributes.subject,attributes.name,version]",
        )

    def exact(key, expected):
        rows = inventory()
        assert len(rows) == 1
        mid, data_id, actual, spec, subject, label, version = rows[0]
        assert mid == behavior and actual == key and spec == "displayLabel"
        assert subject == "m-37" and label == expected and version >= 1
        return (data_id, version)

    def changed(step, expected, previous, start):
        end = time.monotonic() + 30
        while time.monotonic() < end:
            observed, catalog = read()
            if (
                observed == expected
                and catalog["revision"] != previous
                and not catalog["stale"]
                and not catalog["refreshing"]
            ):
                steps.append(dict(step=step, elapsedMs=round((time.monotonic() - start) * 1000)))
                return catalog["revision"]
            time.sleep(0.1)
        raise AssertionError("Did not reconcile " + step)

    def rename(previous, value):
        authority.cli(
            n,
            "swamp",
            "behavior",
            "run",
            "requests",
            "renameSubject",
            "--stdin",
            "--json",
            frame={"subject": "m-37", "previous": previous, "name": value},
            writer="requests",
        )
        return exact(name, value)

    def remove(key, expected, expected_id):
        # Verify the behavior and the exact new instance again before removing
        # it. No prefix, collection-wide operation, pre-existing data or files.
        assert key in (name, other) and expected.endswith(token)
        assert re.fullmatch("[a-z0-9-]+", key)
        assert owner() == behavior and exact(key, expected) == expected_id
        authority.cli(n, "swamp", "data", "delete", "requests", key, "--yes", "--json")
        assert not inventory()

    initial, first = read()
    assert initial == regular and not inventory()
    revision = first["revision"]
    first_title, next_title, last_title = [
        prefix + token for prefix in ("First ", "Next ", "Last ")
    ]
    start = time.monotonic()
    first_id = rename(regular, first_title)
    revision = changed("add", first_title, revision, start)
    start = time.monotonic()
    second_id = rename(first_title, next_title)
    assert second_id != first_id
    revision = changed("version", next_title, revision, start)
    start = time.monotonic()
    remove(name, next_title, second_id)
    revision = changed("remove", regular, revision, start)
    start = time.monotonic()
    last_id = rename(regular, last_title)
    assert last_id != first_id
    revision = changed("recreate", last_title, revision, start)
    start = time.monotonic()
    assert owner() == behavior and exact(name, last_title) == last_id
    authority.cli(n, "swamp", "data", "rename", "requests", name, other, "--json")
    renamed = exact(other, last_title)
    revision = changed("rename", last_title, revision, start)
    start = time.monotonic()
    remove(other, last_title, renamed)
    changed("remove-renamed", regular, revision, start)
    return {"steps": steps, "ok": True}


if __name__ == "__main__":
    assert __debug__ and len(sys.argv) == 3 and not sys.stdin.read(1)
    import control

    print(json.dumps(test_guest(control, int(sys.argv[2]))))
