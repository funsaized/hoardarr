"""Fault injection exclusively in a new, throwaway demo's copied behaviors."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import socket
import subprocess as sp
import sys
import uuid
from durable import broker, start, stop, repo, call, query, Take, launch, choose
from episode_take import cli


def check_endpoints(c,status):
    from faults import get,wire
    for frame in (c,status):
        with socket.socket(socket.AF_UNIX) as s,s.makefile("rb") as reader:
            s.settimeout(5)
            s.connect("read.sock")
            s.sendall(wire(op="subscribe"))
            assert get(reader)["kind"]=="ready"
            s.sendall(wire(**frame))
            assert not reader.readline()
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(5)
        s.connect("command.sock")
        s.sendall(b"x"*32768+b"\n")
        assert not s.recv(1)
    assert Path("command.sock").stat().st_mode&0o777==0o600
    print("Subscriber denied get and status, oversized command closed",flush=True)


def report(name,workflow=False):
    category="workflow" if workflow else "method"
    args=["swamp","report","get","@swamp/"+category+"-summary","--workflow" if workflow else "--model",name,"--json"]
    result=json.loads(sp.check_output(args,cwd=repo))
    print(name,result["json"].get("status"),flush=True)
    return json.dumps(result)


def inject(file,anchor,marker):
    path=repo/"extensions/models"/file
    assert path.resolve().is_relative_to(repo) and not path.is_symlink()
    source=path.read_text()
    assert source.count(anchor)==1,anchor
    path.write_text(source.replace(anchor,anchor+'\nthrow Error("'+marker+'");'))
    return lambda:path.write_text(source)


def run(reader):
    assert not query('modelName=="requests" && specName=="request"')
    service=start(reader)
    writer=broker()
    p=Take()
    launch(p,"loss","--ascii --color mono")
    choose(p)
    stop(writer)
    p.key("\r")
    p.wait("Unknown")
    p.key("q")
    p.shell()
    saved=Path("command-loss")
    c=json.loads(saved.read_text())
    assert c["op"]=="episode.get"
    Path("client-loss").unlink()
    assert saved.stat().st_mode & 0o777 == 0o600
    writer=broker()
    launch(p,"loss")
    p.wait("Key absent")
    p.key("q")
    p.shell()
    p.close()
    status={k:c[k] for k in ("v","installation","generation","key")}
    status["op"]="command.status"
    check_endpoints(c,status)
    assert call(status)["state"]=="absent"
    assert not query('specName=="request"')
    for bad in [dict(c,v=1),dict(c,role="owner"),dict(c,op="arbitrary"),dict(c,generation=str(uuid.uuid4())),dict(c,installation=str(uuid.uuid4()))]:
        assert call(bad)["state"]=="denied"
    print("absent, session deletion and five denials",flush=True)
    stale=dict(c,key=str(uuid.uuid4()),ifMatch="0"*64)
    assert call(stale)["reason"]=="changed"
    for marker,anchor in [
        ("after journal",'const { selection, candidate } = c.input;'),
        ("after slot",'Object.assign(part, { command: key, fingerprint, actor, choice });\n    await saveMessage(ctx, m);'),
        ("after request","part.requestId = requestId(idempotencyKey);"),
    ]:
        restore=inject("requests.ts",anchor,marker)
        assert call(c)["state"]=="unknown"
        assert marker in report("requests")
        assert call(status)["state"]=="reserved"
        restore()
        print(marker,flush=True)
    # Let the existing inbox worker reconcile the reserved choice.
    cli("control","library","tick")
    accepted=call(status)
    assert accepted["state"]=="accepted",accepted
    rid=accepted["requestId"]
    with ThreadPoolExecutor(2) as pool:
        assert [r["requestId"] for r in pool.map(call,[c,c])]==[rid,rid]
    assert call(dict(c,key=str(uuid.uuid4())))["reason"]=="chosen"
    assert call(dict(c,ifMatch="0"*64))["state"]=="conflict"
    assert "Command conflict" in report("requests")
    assert len(query('specName=="request"'))==1
    print("replay, competing choice and conflict",flush=True)
    stop(service,writer)
    restore=inject("fixture_provider.ts","await save(ctx, items);","after fixture save")
    attempt=cli("control","library","tick")
    print(attempt["run"]["status"],flush=True)
    finish(restore,rid,status)


def finish(restore,rid,status):
    # The provider deliberately tolerates an uncertain add. The nested
    # fixture has no method report. Inspect the invoking step's saved output.
    report("media",True)
    report("hoardarr-acquisition",True)
    report("download-provider")
    steps=query('modelName=="download-provider" && stepName=="add" && version>=0')
    effect,=[s for s in steps if s.get("operation")=="add"]
    assert not effect["ok"] and effect["records"][0]["name"]=="fixture-state"
    assert not query('name=="operation-add" || specName=="deliveryReceipt"')
    restore()
    states=query('name=="fixture-state" && version>=0')
    assert sum(len(s["torrents"]) for s in states)>=1
    print("fixture persisted",flush=True)
    for _ in range(2):
        assert cli("control","request","run","--id",rid)["execution"]["status"]=="succeeded"
    writer=broker(False)
    try:
        outcome=call(status)
        assert outcome["state"]=="complete",outcome
        assert len(query('specName=="deliveryReceipt"'))==1
        check_changed_file(status,outcome)
        states=query('name=="fixture-state" && version>=0')
        assert len({t["infoHash"] for s in states for t in s["torrents"]})==1
        assert not any(r["outcome"]=="added" for op in query('name=="operation-add" && version>=0') for r in op["results"])
        print("One durable fixture add and receipt",flush=True)
    finally:
        stop(writer)


def check_changed_file(status,outcome):
    library=repo/"payload/library"
    path=library/outcome["receipt"]["path"]
    assert path.resolve().is_relative_to(library) and not path.is_symlink()
    original=path.read_bytes()
    assert len(original)==63
    try:
        path.write_bytes(bytes([original[0]^1])+original[1:])
        held=call(status)
        assert held["state"]=="unknown" and "receipt" not in held
    finally:
        path.write_bytes(original)
    assert call(status)==outcome
    print("Changed file held until restored",flush=True)


if __name__=="__main__":
    run(sys.argv[1])
