"""Prepare an independent durable fixture. No measured trial runs on the staging store."""
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time


def binding(repo, env, target, writer, reader):
    expected=hashlib.sha256(os.fsencode(target)).hexdigest()
    assert target.resolve(strict=True)==target and target.is_dir()
    for tool in (writer,reader):
        value=json.loads(subprocess.check_output([tool,"data","query","--session","--json"],
                         env=env,cwd=repo,input=b"",timeout=60))
        assert value["session"]==1 and value["binding"]==expected
    return expected


def import_seed(args, deno, code, repo, env, *, demo_source=None):
    root=Path.cwd()
    assert __debug__ and root.parent==Path("/tmp") and root.name.startswith("terminal-qa-")
    assert repo==root/"control" and repo.resolve()==repo and os.getuid()!=0
    assert {name for _,name in socket.if_nameindex()} <= {"lo"}
    assert not Path("/etc/hoardarr/instance.json").exists()
    parent=args.persistent
    target=parent/"datastore"
    assert parent.resolve(strict=True)==parent and parent.name.startswith("synthetic-")
    assert parent.parent.parent.name=="dist" and parent.parent.name.startswith("p")
    assert subprocess.check_output(["findmnt","-n","-o","FSTYPE","-T",parent]).strip()==b"9p"
    assert env["SWAMP_CONTROL_PLANE_DIR"]==str(parent/"control-plane")
    assert env["SWAMP_DATASTORE_DURABLE"]=="1"
    assert env["HOARDARR_SWAMP"]==str(args.derivative)
    assert not target.exists() and not target.is_symlink()
    # Compare every descriptor and body before and after the move. All
    # subsequent reads, oracle checks and writes use the imported store.
    before=json.loads(subprocess.check_output([*deno,code/"tests/terminal/release_compare.ts",
                         str(args.size),args.official,args.companion],env=env,timeout=1200))
    started=time.monotonic()
    if demo_source is None:
        assert "SWAMP_DATASTORE" not in env
        method="swamp datastore setup filesystem + config migrate"
        for command in (["setup","filesystem","--path",target],["config","migrate"]):
            subprocess.run([args.derivative,"datastore",*command,"--json"],cwd=repo,env=env,
                           stdout=subprocess.DEVNULL,check=True)
    else:
        # An installed demo cannot be enrolled in a managed native store.
        # Use the product's byte-verified, offline checkpoint path instead.
        assert demo_source==root/"stage"/"datastore" and demo_source.resolve()==demo_source
        assert env["SWAMP_DATASTORE"]=="filesystem:"+str(demo_source)
        binding(repo,env,demo_source,args.derivative,args.companion)
        method="swamp-filesystem-tar-v1"
        script="""
import { captureDatastore, verifyDatastore } from "file:///opt/hoardarr/src/library_checkpoint.ts";
const [stage,archive,parent]=Deno.args;
const {blob}=await captureDatastore(stage,archive);
await verifyDatastore("import",archive,blob,parent);
"""
        subprocess.run([*deno,"-",demo_source,root/"archive",parent],
                       input=script,text=True,check=True,env=env)
        env["SWAMP_DATASTORE"]="filesystem:"+str(target)
    assert subprocess.check_output(["findmnt","-n","-o","FSTYPE","-T",target]).strip()==b"9p"
    actual=binding(repo,env,target,args.derivative,args.companion)
    print("9p store verified",method,file=sys.stderr,flush=True)
    return dict(before=before,method=method,binding=actual,seconds=round(time.monotonic()-started,3))


def verify_seed(move, after):
    before=move["before"]
    equal=("size","resources","descriptorsSha256","projectionSha256","entriesSha256")
    if any(before[key]!=after[key] for key in equal):
        raise ValueError("Synthetic catalog changed during seed import")
    if (move["seconds"]<=0 or len(move["binding"])!=64 or move["method"] not in
            ("swamp datastore setup filesystem + config migrate","swamp-filesystem-tar-v1")):
        raise ValueError("Missing guest datastore identity")
