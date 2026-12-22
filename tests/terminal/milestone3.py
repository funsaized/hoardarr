"""Reproduce one offline test. No existing catalog or runtime directory argument."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess as sp
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0,str(ROOT/"tests/owner_perf"))
from native import PIXEL


CASES = {
    "tour":"owner_take.py",
    "still":"owner_take.py",
    "weekly":"weekly.py",
    "reattach":"reattach.py",
    "installed":"installed.py",
    "isolation":"installed_isolation.py",
    "matrix":"matrix.py",
    "stats":"stats_ranges.py",
    "replacement":"replacement.py",
    "decisions":"decisions.py",
    "edit":"brief_edit.py",
    "fast":"fast_owner.py",
    "walk":"walkthrough.py",
    "turn":"turn.py",
    "linked":"linked_draft.py",
    "progress":"thread_progress.py",
    "authority":"authority.py",
    "curator": "curator_swamp.py",
    "curator-stop": "curator_stop.py",
    "curator-owner": "curator_owner.py",
    "curator-race": "curator_race.py",
    "hunt-switch":"hunt_switch.py",
    "hunt-guards":"hunt_guards.py",
    "reserve":"reserve.py",
    "hunt": "hunting.py",
    "hunt-take": "hunt_take.py",
    "episode": "episode_take.py",
    "faults": "command_faults.py",
    "race": "command_race.py",
    "replay": "replay.py",
    "library": "library_take.py",
    "copies": "copies_take.py",
    "pause": "pause.py",
    "paused-owner": "paused_owner.py",
    "conflict": "conflict.py",
    "unlink": "unlink.py",
    "series": "series.py",
}


def verify(path, pin):
    with path.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != pin["sha256"]:
            raise ValueError("Unpinned executable: "+path.name)


def inside(test, reader):
    if not __debug__ or not os.getuid() or {n for _,n in socket.if_nameindex()} - {"lo"}:
        raise RuntimeError("Requires offline unprivileged test environment")
    root=Path.cwd()
    if root.parent!=Path("/tmp") or not root.name.startswith("terminal-qa-") or (root/"control").exists():
        raise RuntimeError("Expected fresh test directory")
    pins=json.loads((ROOT/"deploy/devvm/pins.json").read_text())["swamp"]
    verify(Path(shutil.which("swamp")),pins)
    verify(reader,pins["reader"])
    with open("setup.log","xb") as log:
        sp.run(["swamp","repo","init","control","--no-vault","--tool","none","--json"],stdout=log,check=True)
        sp.run([ROOT/"bin/hoardarr","init","--profile","demo","--no-pull","--dir","control","--json"],stdout=log,check=True)
        sp.run(["swamp","behavior","type","describe","@funsaized/hoardarr/requests","--json"],cwd="control",stdout=log,check=True)
    if test=="identity":
        sp.run([sys.executable,"-u",ROOT/"tests/episode_review_smoke.py","--terminal"],check=True)
        return
    if test.isdigit() or test in ("intake500","intake5000","cost500"):
        size=test.removeprefix("intake").removeprefix("cost")
        Path("pixel.jpg").write_bytes(base64.b64decode(PIXEL))
        sp.run(["deno","run","--cached-only","--frozen","--config",ROOT/"deno.json","-A",
                ROOT/"tests/owner_perf/seed.ts",root/"control",size,"1797629400000","pixel.jpg"],check=True)
        args=(["writer_cost.py", reader] if test=="cost500" else ["installed_io.py",reader,"100",size] if test.startswith("intake")
              else ["durable.py",reader,size,"100"])
    else:
        args=[CASES[test],reader]
        if test in ("tour","still"):
            args.append(test)
    sp.run([sys.executable,"-u",HERE/args[0],*args[1:]],check=True)


def offline(test,reader,cache,out):
    with tempfile.TemporaryDirectory(prefix="terminal-qa-",dir="/tmp") as tmp:
        root=Path(tmp)
        for part in ("dl","npm"):
            shutil.copytree(cache/part,root/"cache/deno-cache"/part)
        config=os.environ.get("SWAMP_CONFIG_DIR") or Path(os.environ.get("XDG_CONFIG_HOME",Path.home()/".config"))/"swamp"
        env=dict(PATH=os.environ["PATH"],LANG="C.UTF-8",HOME=tmp,TMPDIR=tmp,
                 SWAMP_CONFIG_DIR=str(config),SWAMP_HOME=tmp+"/cache",DENO_DIR=tmp+"/cache/deno-cache",
                 SWAMP_NO_UPDATE_CHECK="1",SWAMP_NO_INBOX_NOTICE="1",SWAMP_NO_TELEMETRY="1",
                 DENO_NO_UPDATE_CHECK="1",HOARDARR_DENO=shutil.which("deno"),HOARDARR_SWAMP=shutil.which("swamp"))
        args=["bwrap","--unshare-net","--die-with-parent","--ro-bind","/","/","--proc","/proc",
              "--dev","/dev",*(["--tmpfs","/tmp"] if test=="isolation" else []),"--bind",tmp,tmp,"--chdir",tmp,"--",sys.executable,
              Path(__file__).resolve(),"--inside",test,"--reader",reader.resolve()]
        out.mkdir(mode=0o700)
        with (out/"run.log").open("x") as log:
            result=sp.run(args,env=env,stdout=log)
        for name in (*(prefix+"-"+stage+".cast" for prefix in ("send","reopen") for stage in ("commit","before","reserve","withdraw")) ,"stats.cast","linked.cast","default.cast","paused.cast","tour.cast","begin/wire.jsonl","resume/wire.jsonl","downgrade.cast","edit.cast","inbox.cast","walkthrough.cast","turn.cast","authority.cast","salt.cast","reconnect.cast","weekly.cast","copies.cast","series.cast","curator.cast","owner.cast","installed.cast","matrix.cast","matrix.json","episode.cast", "replay.cast", "library.cast","hunt.cast","switch.cast"):
            if (root/name).is_file():
                shutil.copyfile(root/name, out/name.replace("/","-"))
        for name in ("progress.cast","race-one.cast","race-two.cast"):
            if (root/name).is_file():
                shutil.copyfile(root/name, out/name)
        result.check_returncode()


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("test",choices=(*CASES,"identity","500","5000","intake500","intake5000","cost500"))
    parser.add_argument("--reader",type=Path,required=True)
    parser.add_argument("--cache",type=Path)
    parser.add_argument("--out",type=Path)
    parser.add_argument("--inside",action="store_true",help=argparse.SUPPRESS)
    options=parser.parse_args()
    if options.inside:
        inside(options.test,options.reader)
    elif options.cache and options.out:
        offline(options.test,options.reader,options.cache,options.out)
    else:
        parser.error("Supply --cache and a new --out directory")
