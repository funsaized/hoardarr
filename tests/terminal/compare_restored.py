"""Require an exact Compose restore except for proven re-created inode and tar precision."""
from datetime import datetime
from pathlib import Path
import hashlib
import json
import sys
from terminal.compare_contracts import read


def compare(instance):
    reports=instance/"reports"
    source,a=read(reports/"afterlivecheck")
    restored,b=read(reports/"recovered")
    assert __debug__ and source==restored and set(a)==set(b)
    verified=[]
    for key,old in a.items():
        new=b[key]
        if key==("installation","mapping-v1"):
            assert new==dict(old,observedAt=new["observedAt"])
            continue
        group,name=key
        if group not in ("downloader-file","staging-file","library-file"):
            assert old==new,key
            continue
        relative={"downloader-file":"state/torlink","staging-file":"downloads","library-file":"library"}[group]
        left=instance/"payload"/relative
        right=reports/"afterlive"/("restored-"+relative)
        for record,folder in ((old,left),(new,right)):
            path=folder/name
            assert path.is_relative_to(folder) and path.resolve()==path and path.is_file()
            stat=path.stat()
            assert record["bytes"]==stat.st_size
            assert record["sha256"]==hashlib.sha256(path.read_bytes()).hexdigest()
            date=datetime.fromisoformat(record["modified"])
            assert stat.st_mtime_ns//1000000==round(date.timestamp()*1000)
            if group!="downloader-file":
                assert record["identity"]==dict(device=str(stat.st_dev),inode=str(stat.st_ino),
                  bytes=stat.st_size,modified=stat.st_mtime_ns//1000000,changed=stat.st_ctime_ns//1000000000*1000)
        assert not (left/name).samefile(right/name)
        assert (right/name).stat().st_mtime_ns==((left/name).stat().st_mtime_ns//10**9)*10**9
        assert {k:v for k,v in old.items() if k not in ("modified","identity")}=={
          k:v for k,v in new.items() if k not in ("modified","identity")}
        verified.append(dict(group=group,path=name,bytes=old["bytes"],sha256=old["sha256"],
                             original=old["modified"],restored=new["modified"]))
    assert len(verified)==5
    return dict(installation=source,records=len(a),verified=verified,unexplained=0)


if __name__=="__main__":
    print(json.dumps(compare(Path(sys.argv[1]).resolve(strict=True))))
