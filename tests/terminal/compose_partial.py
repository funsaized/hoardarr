"""Create a *paused* synthetic Torlink serialization in the empty fixture.

No API add, tracker, engine, provider or peer is used. Call only after the QA
daemon has stopped. Compare every byte and the Swamp owner after restart.
"""
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess as sp
import sys


def sample():
    name="Delta-2025.mkv"
    data=b"0123456789"*100
    info=(b"d6:lengthi1000e4:name"+str(len(name)).encode()+b":"+name.encode()+
          b"12:piece lengthi16384e6:pieces20:"+hashlib.sha1(data).digest()+b"e")
    meta=b"d4:info"+info+b"e"
    key=hashlib.sha1(info).hexdigest()
    item=dict(id=key,name=name,magnet="magnet:?xt=urn:btih:"+key,dir="/downloads",
              status="paused",progress=45,totalBytes=len(data),downloadedBytes=450,
              speed=0,peers=0,addedAt=1797629400000,files=1,qaOriginalField="retain")
    return item,meta,data[:450]


def main(mode):
    assert __debug__ and os.getuid()==1000 and socket.if_nameindex()==[(1,"lo")]
    assert Path("/evidence/previous-key").is_file() and not Path("/secrets/wg0.conf").exists()
    assert mode in ("create","verify")
    root=Path("/state/torlink/data")
    data=Path("/downloads")
    for name in (root,data):
        assert name.resolve()==name and name.is_dir()
    queue=root/"queue.json"
    assert queue.resolve()==queue
    item,meta,partial=sample()
    key=item["id"]
    path=data/item["name"]
    torrent=root/"torrents"/(key+".torrent")
    if mode=="create":
        assert not list(data.iterdir()) and not torrent.exists()
        assert all(json.loads((root/name).read_text())==[] for name in ("history.json","seeds.json","queue.json"))
        assert json.loads(sp.check_output(["swamp","run","history","--active","--json"],cwd="/instance"))=={"runs":[]}
        for state in ("selected","downloading"):
            body=dict(transitions=[dict(tmdbId=99123001,to=state,infoHash=key,releaseName=item["name"])])
            op=sp.run(["swamp","behavior","run","movie-catalog","transition","--stdin","--json"],
                cwd="/instance",input=json.dumps(body).encode(),capture_output=True)
            if op.returncode:
                report=json.loads(sp.check_output(["swamp","report","get","@swamp/method-summary",
                    "--model","movie-catalog","--json"],cwd="/instance"))
                print(report["markdown"][:640])
                raise ValueError("Failed test catalog transition")
            assert json.loads(op.stdout)["status"]=="succeeded"
        torrent.parent.mkdir(mode=0o700,exist_ok=True)
        assert torrent.parent.resolve()==torrent.parent
        for name,body in ((torrent,meta),(path,partial),(root/"fixture.json",json.dumps([item]).encode())):
            with name.open("xb") as stream:
                stream.write(body)
                stream.flush()
                os.fsync(stream.fileno())
        (root/"fixture.json").replace(queue)
    assert [item]==json.loads(queue.read_text())
    for name,value in ((path,partial),(torrent,meta)):
        assert name.resolve()==name and name.read_bytes()==value
    owner=json.loads(sp.check_output(["swamp","data","query",'modelName=="movie-catalog" && specName=="movie"',
                    "--select","content","--json"],cwd="/instance"))
    assert not owner["limited"] and owner["total"]==2
    row,=[r for r in owner["results"] if r.get("infoHash")==key]
    assert row["tmdbId"]==99123001
    print(json.dumps(dict(hash=key,owner="m-99123001",status=item["status"],progress=item["progress"],
               metadata=hashlib.sha256(meta).hexdigest(),payload=hashlib.sha256(partial).hexdigest(),
               bytes=len(partial),inode=path.stat().st_ino)))


if __name__=="__main__":
    main(sys.argv[1])
