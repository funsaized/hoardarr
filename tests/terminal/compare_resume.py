"""Check effects of a Compose restart independently of the exporter and owner service."""
from collections import Counter
from pathlib import Path
import argparse
import json

from terminal.compare_contracts import read, object_path


def compare(before, after, sessions):
    identity, a = read(before)
    installed, b = read(after)
    assert identity == installed and a.keys() <= b.keys()
    renamed = set()
    updated = set()
    for k, old in a.items():
        new = b[k]
        if old == new:
            continue
        assert new.keys() == old.keys()
        fields = {i for i in old if old[i] != new[i]}
        if k[0] == "downloader-file":
            assert k[1] in ("data/queue.json", "data/history.json", "data/seeds.json")
            if k[1] == "data/queue.json":
                assert fields <= {"bytes", "sha256", "blob", "modified"}
                left, right = (json.loads(object_path(path, row).read_bytes()) for path,row
                               in [(before, old), (after, new)])
                assert left == right
            else:
                assert fields == {"modified"}
            updated.add(k[1])
        elif k == ("installation", "mapping-v1"):
            assert fields == {"observedAt"}
        else:
            assert k[0] == "swamp" and fields == {"isLatest"} and not new["isLatest"]
            name = (old["modelName"], old["name"])
            assert name not in renamed
            renamed.add(name)
    commands = {}
    messages = {}
    added = b.keys() - a.keys()
    runs = Counter()
    reports = Counter()
    notes = Counter()
    latest = set()
    telemetry = []
    for k in added:
        r = b[k]
        if k[0] == "run":
            assert r["status"] == "completed"
            runs[r["methodName"]] += 1
            continue
        assert k[0] == "swamp"
        name, model = r["name"], r["modelName"]
        if r["isLatest"]:
            assert (model, name) not in latest
            latest.add((model, name))
        if name == "report-swamp-method-summary-json":
            row = json.loads(object_path(after,r).read_bytes())
            assert model == row["modelName"]
            reports[model,row["methodName"]] += 1
        elif name == "report-swamp-method-summary":
            notes[model] += 1
        elif name == "telemetry-current":
            assert model == "torlink" and r["isLatest"]
            telemetry.append(r["content"])
        elif name.startswith("owner-command-"):
            row = r["content"]
            assert model == "requests" and name == "owner-command-" + row["key"]
            versions = commands.setdefault(row["key"], {})
            assert r["isLatest"] not in versions
            versions[r["isLatest"]] = row
        else:
            m = r["content"]
            assert model == "requests" and name == m["id"] and name.startswith("msg-")
            assert r["isLatest"] and m["actor"] == "terminal-owner" and not m["requestId"]
            assert name not in messages
            messages[name] = m
    count = len(sessions)
    assert count > 0 and count == len(set(sessions)) == len(messages) == len(commands)
    sample, = telemetry
    item, = sample["torrents"]
    assert item["infoHash"] == "d83a493b4a24255d7ed4f31e0d97ba7299ae1cf5" and item["status"] == "paused"
    assert runs == {"sampleTransfers":1, "acceptOwner":count}
    assert reports == {("torlink","sampleTransfers"):1, ("requests","acceptOwner"):count}
    assert notes == {"torlink":1, "requests":count}
    expected = {(m,"report-swamp-method-summary"+ext) for m in notes for ext in ("","-json")}
    assert renamed == expected | {("torlink","telemetry-current")} and renamed <= latest
    left = set(sessions)
    owners = set()
    for key, versions in commands.items():
        pending, done = versions[False], versions[True]
        assert pending == {k:v for k,v in done.items() if k not in ("outcome","finished")}
        assert pending["installation"] == identity and pending["actor"] == "terminal-owner"
        assert pending["op"] == "messages.put" and pending["uid"] == 1000
        assert done["outcome"]["state"] == "complete"
        m = messages.pop(done["outcome"]["result"]["id"])
        assert pending["started"] <= m["createdAt"] <= done["finished"]
        s = m["input"]["text"].removeprefix("Fresh synthetic question ")
        left.remove(s)
        assert m["input"] == dict(key=key, text="Fresh synthetic question "+s, subject="m-99123001")
        assert pending["subject"] == m["input"]["subject"]
        owners.add(pending["generation"])
    assert not left and not messages and len(owners)==1
    return dict(installation=identity, before=len(a), after=len(b), runs=runs, reports=notes,
                commands=sorted(commands), generation=owners.pop(), rewritten=sorted(updated),
                lost=0, unexplained=0)


if __name__ == "__main__":
    p=argparse.ArgumentParser()
    p.add_argument("before",type=Path)
    p.add_argument("after",type=Path)
    p.add_argument("sessions",nargs="+")
    print(json.dumps(compare(**vars(p.parse_args()))))
