"""Reopen each demo snapshot at the original absolute path in a private mount namespace.

The runner bind-mounts only the restored checkout over the disposable source path.
Every command uses the applications inside that checkout. The configuration and
payloads are left unchanged. The pre-installation rollback uses v1 alone.
"""
import json
import os
from pathlib import Path
import re
import shlex
import subprocess as sp
import sys
import tempfile

from check_mapping import digest, sha
from installed import cmd, page, root
from installed_isolation import no_listener
from take import Take


def validate(phase, directory):
    assert phase in ("rollback", "recovery") and re.fullmatch("hoardarr-upgrade-[a-zA-Z0-9_]+",directory)
    assert __debug__ and not Path("/etc/hoardarr/instance.json").exists()
    no_listener()
    demo=root/directory
    repo=demo/"control"
    assert repo.resolve(strict=True)==repo
    assert repo.samefile(demo/phase) and (repo/"payload").samefile(demo/phase/"payload")
    assert not repo.samefile(demo/("rollback" if phase=="recovery" else "recovery"))
    config=(repo/"hoardarr.yaml").read_text()
    assert "profile: demo\n" in config and "  downloader: fixture\n" in config
    for name in ("downloads","state","library"):
        path=repo/"payload"/name
        assert path.resolve(strict=True)==path and str(path)+"\n" in config
    for key in ("SWAMP_REPO_DIR","SWAMP_DATASTORE","SWAMP_CONTROL_PLANE_DIR","SWAMP_SERVE_URL"):
        assert not os.getenv(key)
    return repo


def manifest(repo):
    data={}
    for name in ("downloads","library"):
        for path in sorted((repo/"payload"/name).rglob("*")):
            if not path.is_dir():
                data[str(path.relative_to(repo/"payload"))]=sha(path)
    assert len(data)==4
    return data


def restored(phase, directory, reader, compatible):
    repo=validate(phase,directory)
    before=manifest(repo)
    index=json.loads((repo.parent/"mapping/export.json").read_text())
    data=[r["value"] for r in index["records"] if r["group"]=="swamp" and r["value"]["isLatest"]]
    def previous(spec):
        return [r["content"] for r in data if r["specName"]==spec]
    def v1(op,**params):
        return json.loads(sp.check_output([repo/"bin/hoardarr","library","call","--dir",repo,"--json"],
             input=json.dumps(dict(version=1,op=op,input=params)),text=True,cwd=repo,timeout=240))
    question,=previous("message")
    assert v1("messages.get",id=question["id"])["state"]=="question"
    brief,=previous("brief")
    assert v1("briefs.get",id=brief["id"])["brief"]["settings"]==brief["settings"]
    requests=previous("request")
    assert len(requests)==2
    revisions={}
    for request in requests:
        old,=v1("requests.get",id=request["id"])["requests"]
        assert old["id"]==request["id"] and old["acceptedAt"]==request["acceptedAt"]
        revisions[old["id"]]=old["revision"]
    selected=v1("owner.read",view="requests",item="e-102")["detail"]
    assert selected["row"]["state"]=="downloading" and selected["intentCount"]==2
    deliveries={}
    for item in previous("deliveryReceipt"):
        ident=item["item"]
        got,=v1("files.get",subject=ident)
        assert got["manifest"]==item["receipt"]["manifestSha256"]
        for part in got["files"]:
            path=str(Path("library")/got["dir"]/part["path"])
            assert before[path]==part["sha256"]
        deliveries[ident]=got
    assert len(deliveries)==3
    print(json.dumps(dict(restore=phase,verified=sorted(deliveries),payload=digest(before),
                          intent_count=2,revisions=revisions,question=question["id"],shared_hash=selected["row"]["hash"])),flush=True)
    assert (repo/"deploy/board").exists()==(phase=="rollback" or compatible)
    if phase=="recovery":
        with tempfile.TemporaryDirectory(dir="/tmp",prefix="restored-demo-") as runtime:
            private=Path(runtime)
            program=repo/"bin/hoardarr-terminal"
            host=sp.Popen([program,"--serve","--dir",repo,"--runtime",private,"--reader",reader],
                          cwd=repo,stdout=sp.PIPE)
            try:
                assert host.stdout.readline().strip().endswith(b"readonly")
                os.chdir(private)
                assert not cmd("capabilities")["effects"]
                frame,_=page()
                # The mapping includes a series parent as an additional identity.
                # Only movie and episode records are counted as playable titles.
                rows = previous("movie")+previous("episode")
                assert frame["freshness"]=="current" and frame["titles"]==len(rows)==4,frame["titles"]
                assert cmd("messages.get",dict(id=question["id"]))["state"]=="question"
                for subject,evidence in deliveries.items():
                    copy,=cmd("files.get",dict(subject=subject))
                    assert copy==evidence
                no_listener()
                p=Take(root/"home/restored.cast","Installed demo after forward recovery")
                try:
                    for i in range(2):
                        argv=[str(program),"--dir",str(repo),"--runtime",runtime,"--session","restore"]
                        if i:argv+=["--motion","Skip"]
                        p.key(shlex.join(argv)+"\r",.1)
                        p.wait("Current",45)
                        if not i:
                            p.wait("Tonight")
                            p.wait("a Ask about",15)
                            p.key("3")
                        p.wait("Library",15)
                        p.key("q")
                        p.shell()
                finally:
                    p.close()
            finally:
                os.chdir(root)
                if host.poll() is None:host.terminate()
                assert host.wait(120)==0
            print(json.dumps(dict(reattached=True,receipts=3,recording=sha(root/"home/restored.cast"))),flush=True)
    assert before==manifest(repo) and v1("messages.get",id=question["id"])["state"]=="question"
    no_listener()


if __name__=="__main__":
    restored(*sys.argv[1:4], sys.argv[4:]==["--compatible"])
