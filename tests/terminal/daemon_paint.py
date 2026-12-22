"""Observe a new paused queue through the sealed Torlink process and the private reader.

Use only a network namespace containing loopback and a fresh benchmark demo.
Every trial starts a new daemon from a new paused queue. No engine, peer, tracker,
move, resume, add or unlink command participates. Timing includes process startup.
"""
import contextlib
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import socket
import subprocess
import sys
import time

import installed
from installed_io import percentiles
from take import Take


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream,"sha256").hexdigest()


def paused(parent, index, target, pct):
    assert re.fullmatch("[1-6]{40}",target) and len(set(target))==1
    # A magnet with a saved byte count, still waiting for metadata.
    state=parent/"selected"
    state.mkdir(mode=0o700)
    queue=state/"data"
    queue.mkdir(mode=0o700,parents=True)
    staging=parent/f"staging-{index}"
    staging.mkdir(mode=0o700)
    row=dict(id=target,name="Synthetic partial",magnet="magnet:?xt=urn:btih:"+target,
             dir=str(staging),status="paused",progress=pct,totalBytes=1000,downloadedBytes=10*pct,
             speed=0,peers=0,addedAt=1797629400000,files=1)
    for file,body in (("queue",[row]),("history",[]),("seeds",[])):
        with (queue/(file+".json")).open("x") as out:
            json.dump(body,out)
    return state,staging,row


def inspect(state,staging,record):
    assert not list(staging.iterdir())
    for name,expected in (("queue",[record]),("history",[]),("seeds",[])):
        assert json.loads((state/"data"/(name+".json")).read_bytes())==expected


@contextlib.contextmanager
def launch(binary,state,staging,row,log):
    assert socket.if_nameindex()==[(1,"lo")] and not (state/"data/torrents").exists()
    inspect(state,staging,row)
    command=["node",str(binary),"serve","--host","127.0.0.1","--port","9161",
             "--to",str(staging),"--seed-time","0"]
    env=dict(PATH=os.environ["PATH"],HOME=str(state),LANG="C.UTF-8",TORLINK_STATE_DIR=str(state))
    before=time.time_ns()
    began=time.monotonic_ns()
    process=subprocess.Popen(command,stdout=log,stderr=subprocess.STDOUT,env=env,cwd=state)
    try:
        yield process,began,before
    finally:
        if process.poll() is None:process.terminate()
        assert process.wait(30)==0


def observe(client, events, boot, key, value, process, start, before):
    percent=str(value)+"%"
    sample=notice=None
    deadline=start+15_000_000_000
    while time.monotonic_ns()<deadline:
        assert process.poll() is None
        frame=json.loads(events.readline(1<<20))
        now=time.monotonic_ns()
        assert frame["boot"]==boot
        if frame["kind"]=="live" and frame["samples"]:
            sample,=frame["samples"]
            assert sample["status"]=="paused" and sample["hash"]==key and not sample["seed"]
            assert sample["total"]==1000 and sample["bytes"]==value*10
            notice=now
            break
        client.pump(0)
    assert notice and sample
    client.wait(percent,10)
    painted=time.monotonic_ns()
    wall=time.time_ns()
    screen=client.vt.text()
    assert percent in screen.splitlines()[0] and "Current" in screen,screen
    stamp=dt.datetime.fromisoformat(sample["observedAt"])
    # Include a possible negative clock step in the upper bound. The
    # separate daemon-to-cell measurement is entirely monotonic.
    sample_ns=round(stamp.timestamp()*1000)*1_000_000
    end=max(wall,before+painted-start)
    assert before-1_000_000<=sample_ns<=end
    return dict(pct=value,launch_ns=start,notice_ns=notice,painted_ns=painted,seq=frame["throughSeq"],
                observed=sample["observedAt"],from_launch_ms=round((painted-start)/1e6,3),
                before_ns=before,after_ns=wall,from_sample_ms=round((end-sample_ns)/1e6,3))


def exercise(reader, count, size, binary):
    root,repo=installed.root,installed.repo
    if not __debug__ or not os.getuid() or not root.name.startswith("terminal-qa-"):
        raise RuntimeError("Requires a disposable offline installation")
    assert root.parent==Path("/tmp") and not Path("/etc/hoardarr/instance.json").exists()
    assert socket.if_nameindex()==[(1,"lo")] and count in (1,3,100) and size in (500,5000)
    config=repo/"hoardarr.yaml"
    policy=config.read_text()
    assert config.resolve()==config and policy.count("  downloader: fixture\n")==1
    assert "profile: demo\n" in policy and "  network: fixture\n" in policy
    assert binary.is_file() and not os.access(binary,os.W_OK)
    parent=root/"telemetry"
    parent.mkdir(mode=0o700)
    if "TORLINK_STATE_DIR" in os.environ:
        raise RuntimeError("Expected an empty daemon environment")
    os.environ["TORLINK_STATE_DIR"]=str(parent/"selected")
    # Enable the fixed local sampler only in this reader's throwaway
    # demo configuration, after checking the unmodified fixture census.
    # No Swamp writer or scheduler runs under this configuration.
    config.write_text(policy.replace("  downloader: fixture\n","  downloader: torlink\n"))
    elapsed=[]
    samples=[]
    try:
        with installed.running(reader,enable=False):
            first,_=installed.page()
            assert first["titles"]==size
            key=first["lead"]["hash"]
            assert key in [str(i)*40 for i in range(1,7)]
            print(json.dumps(dict(daemon="Torlink",sha256=digest(binary),lead=key,
                                  requested=count,overlay="paused sessions")),flush=True)
            terminal=Take("daemon.cast","Sealed daemon through installed observation socket")
            try:
                terminal.key(shlex.join([str(installed.program),"--runtime",str(root),
                              "--motion","Skip","--observe"])+"\r",.06)
                terminal.wait("Current",40)
                terminal.wait("Tonight")
                with (installed.connect("read.sock") as wire, wire.makefile("rb") as events,
                      (root/"daemon.log").open("xb") as log):
                    wire.settimeout(16)
                    wire.sendall(installed.packet(dict(v=2,op="subscribe")))
                    hello=json.loads(events.readline(1<<20))
                    assert hello["kind"]=="ready" and not hello["ownerCommands"]
                    for index in range(count):
                        pct=51+index%40
                        state,staging,row=paused(parent,index,key,pct)
                        with launch(binary,state,staging,row,log) as current:
                            trial=observe(terminal,events,hello["boot"],key,pct,*current)
                            wire.sendall(installed.packet(dict(v=2,op="ack",boot=hello["boot"],
                                                                seq=trial["seq"])))
                            assert trial["from_sample_ms"]>=0
                            print(json.dumps(dict(trial=index+1,**trial)),flush=True)
                            elapsed.append(trial["from_launch_ms"])
                            samples.append(trial["from_sample_ms"])
                        inspect(state,staging,row)
                        state.rename(parent/f"paused-{index}")
                    terminal.key("q")
                    terminal.shell()
            finally:
                terminal.close()
            final,_=installed.page()
            assert first["revision"]==final["revision"] and first["lead"]==final["lead"]
    finally:
        del os.environ["TORLINK_STATE_DIR"]
        config.write_text(policy)
        print(json.dumps(dict(requested=count,completed=len(elapsed),
                              from_launch_ms=percentiles(elapsed,count),
                              from_sample_ms=percentiles(samples,count))),flush=True)


if __name__=="__main__":
    exercise(sys.argv[1],int(sys.argv[2]),int(sys.argv[3]),Path(sys.argv[4]))
