"""Check a stopped-at-45% queue in a credential-free Compose rehearsal."""
import json
import os
from pathlib import Path
import socket
import subprocess as sp
import sys
import tempfile
import time
import uuid


def request(path,payload):
    connection=socket.socket(socket.AF_UNIX)
    connection.settimeout(60)
    connection.connect(path)
    connection.sendall((json.dumps(payload)+"\n").encode())
    return connection


def read_once(folder):
    with request(folder+"/read.sock",dict(v=2,op="subscribe")) as peer:
        events=peer.makefile("rb")
        opening=json.loads(events.readline())
        assert opening["reader"]=="session" and not opening["ownerCommands"]
        query=dict(v=2,op="read",consistency="strict",queryId=str(uuid.uuid4()),
                   query=dict(view="library",q="",sort="delivery",offset=0,limit=10))
        peer.sendall((json.dumps(query)+"\n").encode())
        while True:
            data=json.loads(events.readline())
            if data["kind"]=="page":break
            assert data["kind"]!="unavailable"
        assert data["freshness"]=="current" and data["titles"]==2
        row,=(r for r in data["items"] if r["key"]=="m-99123001")
        return row["hash"],data["samples"]


def run(env,source):
    with tempfile.TemporaryDirectory(prefix="meter-",dir="/tmp") as folder:
        p=sp.Popen(["/opt/hoardarr/bin/hoardarr-terminal","--serve","--runtime",folder,
                    "--dir","/instance"],stdout=sp.PIPE,env=env)
        try:
            assert p.stdout.readline().startswith(b"Ready")
            for retry in range(7):
                target,live=read_once(folder)
                if live:break
                time.sleep(1)
            frame=dict(v=2,op="owner.read",input=dict(item="m-99123001",view="library",filter="all"))
            with request(folder+"/command.sock",frame) as peer:
                info=json.loads(peer.makefile("rb").readline())
            assert "control" not in info and info["detail"]["transfer"]["state"]=="paused"
            result="FAIL"
            if live:
                entry,=live
                assert target==entry["hash"]=="d83a493b4a24255d7ed4f31e0d97ba7299ae1cf5"
                assert entry["status"]=="paused" and entry["bytes"]==450 and entry["total"]==1000
                assert entry["seed"] is False
                result="PASS"
            print(json.dumps(dict(configuration=source,state="paused",live=live,status=result)),flush=True)
            return result
        finally:
            p.terminate()
            assert p.wait(120)==0


if __name__=="__main__":
    assert __debug__ and os.getuid()==1000 and socket.if_nameindex()==[(1,"lo")]
    assert not Path("/secrets/wg0.conf").exists() and Path("/evidence/afterlivecheck/export.json").is_file()
    assert not list(Path("/tmp").glob("hoardarr-*/command.sock"))
    assert os.environ["TORLINK_STATE_DIR"]=="/state/torlink"
    if sys.argv[1:]==["--compare"]:
        isolated=os.environ.copy()
        del isolated["TORLINK_STATE_DIR"]
        run(isolated,"without state path")
    else:
        assert not sys.argv[1:]
    assert run(os.environ.copy(),"installed default")=="PASS"
