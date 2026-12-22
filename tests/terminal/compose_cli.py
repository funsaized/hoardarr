"""Separate rootless Compose qualification with the Dockerfile's pinned Swamp and client runtimes."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import time

from guest import ROOT,copy,runtimes,project
from terminal_readers import reader_argument

IMAGE="localhost/hoardarr-terminal"


def build(args, podman):
    pins=json.loads((ROOT/"deploy/devvm/pins.json").read_text())
    base=pins["swamp"]
    with tempfile.TemporaryDirectory(dir=args.work) as tmp:
        stage=Path(tmp)
        copy(ROOT/"tests/terminal/Containerfile",stage/"Containerfile")
        copy(ROOT/"tests/terminal/ssh_peer.c",stage/"ssh_peer.c")
        app=stage/"app"
        project(app)
        # Use the same public input allowlist as the disposable DevVM layer.
        # Demo init installs a complete control checkout, including notices.
        for name in ("extensions","src","cli","bin","deploy","docs","examples","licenses"):
            shutil.copytree(ROOT/name,app/name,dirs_exist_ok=True,
                           ignore=shutil.ignore_patterns("*_test.ts","upstream_extensions.json","__pycache__"))
        for name in ("tests/owner_perf/native.py","manifest.yaml","LICENSE","README.md","THIRD_PARTY_NOTICES.md"):
            copy(ROOT/name,app/name)
        for part in ("dl","npm"):
            shutil.copytree(args.cache/part,stage/"deps"/part)
        with tempfile.TemporaryDirectory(dir=args.work) as scratch:
            programs=runtimes(args.artifacts,Path(scratch))
            copy(programs["deno"],stage/"bin/deno")
        for src, name, pin in [(args.official,"swamp",base),(args.native,"swamp-hoardarr",base["derivative"]),
                               (args.companion,"swamp-reader",base["reader"])]:
            with src.open("rb") as stream:
                assert hashlib.file_digest(stream,"sha256").hexdigest()==pin["sha256"]
            copy(src,stage/"bin"/name)
        assert not any(p.is_symlink() for p in stage.rglob("*"))
        sp.run(["chmod","-R","a+rX",stage],check=True)
        podman("build","--layers","--pull=never","--tag",args.image,str(stage))


def run(args):
    assert __debug__ and os.getuid()!=0
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,35}", args.tag):
        raise ValueError("Expected a local qualification tag")
    args.image = IMAGE + ":" + args.tag
    work=args.work.resolve()
    run=args.runtime.resolve()
    assert work.parent.parent == ROOT/"dist" and work.parent.name.startswith("terminal-")
    assert work.name=="podman" and run.parent.parent==Path("/tmp")
    for p in (work,run,work/"home"):
        p.mkdir(mode=0o700,exist_ok=True)
        assert p.stat().st_uid==os.getuid() and p.stat().st_mode&0o777==0o700
    name = "terminalqa" + str(os.getpid())
    path = run/(name+".sock")
    address="unix://"+str(path)
    env=dict(PATH="/usr/bin",HOME=str(work/"home"),XDG_RUNTIME_DIR=str(run))
    cmd=["podman","--root",str(work/"store"),"--runroot",str(run/"storage"),
         f"--storage-driver={args.driver}","--cgroup-manager=cgroupfs","--events-backend=file"]
    def podman(*flags):
        sp.run([*cmd,*flags],check=True,cwd=work,env=env)
    if args.op=="build":
        base = (ROOT/"tests/terminal/Containerfile").read_text()
        ref = re.search(r"^FROM (docker.io/library/node):[\w.-]+@(sha256:[0-9a-f]{64}) AS tools$",
                        base, re.MULTILINE)
        if not ref:
            raise ValueError("Expected the pinned Compose runtime")
        image="@".join(ref.groups())
        if sp.run([*cmd,"image","exists",image],env=env,cwd=work).returncode:
            podman("pull",image)
        build(args,podman)
        return
    config=Path(os.getenv("SWAMP_CONFIG_DIR") or
                Path(os.getenv("XDG_CONFIG_HOME",Path.home()/".config"))/"swamp")
    assert config.is_absolute() and config.is_dir() and not config.is_symlink()
    assert min(args.launches,args.updates)>0 and args.idle_seconds>=0
    if args.hint_loss and args.reader != "companion":
        raise ValueError("The hint-loss probe requires the companion")
    if (args.clients or args.continuity or args.scheduling or args.hint_loss or args.read_only or args.ssh_pressure) and (args.idle_seconds or args.suite):
        raise ValueError("Use a separate fresh fixture for each test")
    mode = ("ssh-pressure" if args.ssh_pressure else "scheduling" if args.scheduling
            else "continuity" if args.continuity
            else "loss" if args.hint_loss else "read-only" if args.read_only else int(args.clients))
    # Never mount a home, instance or media volume. Only Swamp opens its usual
    # login directory, read-only, outside the image and build context.
    spec=dict(image=args.image,pull_policy="never",network_mode="none",userns_mode="keep-id",
              user="1000:1000",cap_drop=["ALL"],security_opt=["no-new-privileges"],
              environment=dict(SWAMP_CONFIG_DIR="/run/cli-login",
                   LANG="C.UTF-8",SWAMP_NO_UPDATE_CHECK="1",SWAMP_NO_TELEMETRY="1",
                   SWAMP_NO_INBOX_NOTICE="1",DENO_NO_UPDATE_CHECK="1",PYTHONDONTWRITEBYTECODE="1"),
              volumes=[dict(type="bind",source=str(config),target="/run/cli-login",read_only=True,
                            bind={"create_host_path":False})],
              command=list(map(str,[args.size,args.reader,args.launches,args.updates,args.idle_seconds,
                                    int(args.suite),mode])))
    if args.ssh_pressure and (args.reader != "companion" or args.size != 5000):
        raise ValueError("SSH contention control uses the 5,000-title default reader")
    if args.scheduling or args.ssh_pressure:
        cores = sorted(os.sched_getaffinity(0))
        if len(cores) != 4:
            raise ValueError("Use taskset to choose four CPUs for the scheduling probe")
        spec["environment"]["TERMINAL_TEST_CPUS"] = ",".join(map(str,cores))
    connection=dict(env,DOCKER_CONFIG=str(work/"home/docker"),DOCKER_HOST=address,PODMAN_USERNS="keep-id")
    assert not path.exists()
    with (tempfile.TemporaryDirectory(dir=run) as out,
          tempfile.TemporaryDirectory(dir=work, prefix="instance-") as instance,
          tempfile.TemporaryDirectory(dir=work, prefix="runtime-home-") as home):
        # The synthetic control checkout and HOME use separate disposable
        # bind mounts. Keep the guarded /tmp path instead of /instance.
        for source, target in ((instance, "/tmp"), (home, "/home/node")):
            spec["volumes"].append(dict(type="bind",source=source,target=target,
                                        bind={"create_host_path":False}))
        services = dict(probe=spec)
        pending = {}
        if args.idle_seconds:
            from compose_viewers import bindings
            for n in (0,1,4):
                target = bindings(n)
                shared = Path(instance)/target.name
                shared.mkdir(mode=0o700)
                if not n:
                    continue
                pending[n] = shared
                # No credentials, control repository or home mounts in a viewer.
                services[f"watch{n}"] = dict(
                    image=args.image,pull_policy="never",network_mode="none",userns_mode="keep-id",
                    user="1000:1000",cap_drop=["ALL"],security_opt=["no-new-privileges"],
                    entrypoint=["/usr/bin/python3","-u","tests/terminal/compose_viewers.py"],
                    volumes=[dict(type="bind",source=str(shared),target=str(target),
                                  bind={"create_host_path":False})])
        (Path(out)/"compose.json").write_text(json.dumps(dict(services=services)))
        with sp.Popen([*cmd,"system","service","--time=0",address],env=connection,cwd=out,
                      stdout=sp.DEVNULL,stderr=sp.DEVNULL) as service:
            try:
                for _ in range(400):
                    if path.is_socket():break
                    if service.poll() is not None:raise RuntimeError("Private API exited")
                    time.sleep(.05)
                else:raise TimeoutError("No private Compose API")
                command = ["docker-compose","-p",name,"-f","compose.json","run","--rm",
                           "--no-deps","-T"]
                clients = []
                with sp.Popen([*command,"probe"],cwd=out,env=connection) as probe:
                    while pending and probe.poll() is None:
                        for n, directory in list(pending.items()):
                            if not (directory/"join").is_file():
                                continue
                            del pending[n]
                            for i in range(n):
                                clients.append(sp.Popen([*command,f"watch{n}",str(n),str(i),
                                                         str(args.idle_seconds)],cwd=out,env=connection))
                        time.sleep(.15)
                    status = [probe.wait(), *(p.wait() for p in clients)]
                    if any(status) or pending:
                        raise RuntimeError(f"Incomplete Compose run: {status}")
            finally:
                service.terminate()
        if path.is_socket() and path.stat().st_uid==os.getuid():
            path.unlink()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", default="test", help="Keep multiple disposable builds in one private store")
    parser.add_argument("--driver", choices=("overlay","vfs"), default="overlay",
                        help="Use a distinct private store for each driver")
    for key in ("work","runtime"):
        parser.add_argument("--"+key,type=Path,required=True)
    sub=parser.add_subparsers(dest="op",required=True)
    image=sub.add_parser("build")
    for name in ("artifacts","cache","official","native","companion"):
        image.add_argument("--"+name,type=Path,required=True)
    probe=sub.add_parser("probe")
    probe.add_argument("size",type=int,choices=[500,5000])
    reader_argument(probe,"compose")
    probe.add_argument("--launches",type=int,default=30)
    probe.add_argument("--updates",type=int,default=100)
    probe.add_argument("--idle-seconds",type=int,default=0)
    probe.add_argument("--suite",action="store_true")
    mode=probe.add_mutually_exclusive_group()
    mode.add_argument("--read-only",action="store_true",
                      help="Compare the complete Swamp inventory before and after four viewers")
    mode.add_argument("--clients",action="store_true")
    mode.add_argument("--continuity",action="store_true")
    mode.add_argument("--ssh-pressure",action="store_true",
                      help="Time the two real SSH links with zero and four CPU competitors")
    mode.add_argument("--scheduling",action="store_true",
                      help="Compare startup with zero and four competitors on four CPUs")
    mode.add_argument("--hint-loss",action="store_true",
                      help="Suppress change hints and writer notices in the companion fixture")
    run(parser.parse_args())
