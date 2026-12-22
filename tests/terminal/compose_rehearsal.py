"""Run the shipped Compose services on one disconnected, disposable loopback namespace.

Only the VPN container is replaced. It is an unprivileged namespace anchor with
no credentials, routes or tun devices. It never supplies a successful VPN probe.
"""
import argparse
import contextlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess as sp
import time
import yaml


ROOT=Path(__file__).resolve().parents[2]
BASE="localhost/hoardarr:qa-"
def owned(path):
    st=path.lstat()
    assert (path.resolve()==path and st.st_uid==os.getuid() and stat.S_ISDIR(st.st_mode)
            and st.st_mode&0o077==0)
    return path


def spec(instance,image,serve,restored=False):
    config=Path(os.getenv("SWAMP_CONFIG_DIR") or
                Path(os.getenv("XDG_CONFIG_HOME",Path.home()/".config"))/"swamp")
    assert config.is_absolute() and config.is_dir() and not config.is_symlink()
    assert not (instance/"secrets/wg0.conf").exists()
    assert not (instance/"secrets/swamp-api-key").exists()
    assert not yaml.safe_load((instance/"hoardarr.yaml").read_text())["schedule"]["enabled"]
    assert (instance/"reports/init").is_file()
    data=yaml.safe_load((ROOT/"deploy/compose/compose.yaml").read_text())
    services=data["services"]
    assert set(services)=={"gluetun","hoardarr","torlink"}
    for role in ("torlink","hoardarr"):
        service=services[role]
        assert service["network_mode"]=="service:gluetun"
        services[role]=dict(service,image=image,pull_policy="never",restart="no",userns_mode="keep-id",
                            user="1000:1000")
        if "depends_on" in services[role]:
            services[role]["depends_on"]={"gluetun":{"condition":"service_started"}}
    services["gluetun"]=dict(image=BASE+"old",pull_policy="never",network_mode="none",userns_mode="keep-id",
          user="1000:1000",cap_drop=["ALL"],security_opt=["no-new-privileges"],
          entrypoint=["bash","-c"],command=["trap 'exit 0' TERM INT; sleep infinity & wait"])
    app=services["hoardarr"]
    for key in ("SWAMP_SIGNIN_TOKEN_FILE","SWAMP_API_KEY_FILE"):
        del app["environment"][key]
    app["environment"].update(SWAMP_CONFIG_DIR="/run/cli-login",LANG="C.UTF-8",
       SWAMP_NO_UPDATE_CHECK="1",SWAMP_NO_INBOX_NOTICE="1",SWAMP_NO_TELEMETRY="1",
       DENO_NO_UPDATE_CHECK="1",PYTHONDONTWRITEBYTECODE="1")
    app["volumes"]+=[dict(type="bind",source=str(config),target="/run/cli-login",read_only=True,
                  bind={"create_host_path":False}),"./reports:/evidence"]
    if restored:
        assert not serve
        # Only re-open the restored volumes after stopping both original
        # services. Keep the same paths, UID and disconnected namespace.
        restore=instance/"reports"/"afterlive"
        mounts=["instance","downloads","state","library"]
        for role in ("torlink","hoardarr"):
            for i,item in enumerate(services[role]["volumes"]):
                if isinstance(item,str) and item.split(":")[1].lstrip("/") in mounts:
                    target=item.split(":")[1]
                    src=owned(restore/("restored-"+target[1:]))
                    services[role]["volumes"][i]=dict(type="bind",source=str(src),
                        target=target,bind={"create_host_path":False})
    if serve:app["command"]=["serve","--no-pull"]
    else:app.update(entrypoint=["bash","-c"],command=["trap 'exit 0' TERM INT; sleep infinity & wait"])
    return dict(services=services)


@contextlib.contextmanager
def compose(args):
    assert __debug__ and os.getuid()==1000 and re.fullmatch("[a-z0-9-]{1,24}",args.tag)
    instance=owned(args.instance.resolve())
    assert re.fullmatch("compose-[a-z0-9]{2,12}",instance.name)
    work=owned(args.work.resolve())
    runtime=owned(args.runtime.resolve())
    assert work.parent.parent==ROOT/"dist" and work.parent.name.startswith("terminal-")
    assert runtime.parent.parent==Path("/tmp") and work.name=="podman"
    label="terminalqa"+instance.name.split("-")[1]
    name=runtime/(label+"-"+str(os.getpid())+".sock")
    address="unix://"+str(name)
    assert not name.exists()
    env=dict(PATH="/usr/bin",HOME=str(work/"home"),XDG_RUNTIME_DIR=str(runtime),
             DOCKER_CONFIG=str(work/"home/docker"),DOCKER_HOST=address,PODMAN_USERNS="keep-id")
    command=["podman","--root",str(work/"store"),"--runroot",str(runtime/"storage"),
             "--storage-driver=overlay","--cgroup-manager=cgroupfs","--events-backend=file"]
    policy=instance/"qa-compose.json"
    policy.write_text(json.dumps(spec(instance,BASE+args.tag,args.live,args.restored)))
    with sp.Popen([*command,"system","service","--time=0",address],env=env,cwd=instance,
                  stdout=sp.DEVNULL,stderr=sp.DEVNULL) as service:
        try:
            for _ in range(500):
                if name.is_socket():break
                if service.poll() is not None:raise RuntimeError("Private API exited")
                time.sleep(.04)
            else:raise TimeoutError("No private Compose API")
            yield (["docker-compose","-p",label,"-f",str(policy)],dict(cwd=instance,env=env))
        finally:
            service.terminate()
    if name.is_socket() and name.stat().st_uid==os.getuid():
        name.unlink()


def run(a):
    with compose(a) as (base,kw):
        def call(*args,**options):
            return sp.run([*base,*args],check=True,**kw,**options)
        if a.op=="anchor":
            call("up","-d","--no-deps","gluetun")
        elif a.op=="start":
            call("up","-d","--no-deps","hoardarr")
        elif a.op=="daemon":
            call("up","-d","--no-deps","torlink")
        elif a.op in ("stop","pause-daemon"):
            role="hoardarr" if a.op=="stop" else "torlink"
            call("stop","-t","150",role)
        elif a.op=="network":
            for role in a.flags or ["gluetun","hoardarr","torlink"]:
                call("exec","-T",role,"python3","-c",
                     """import socket,os
assert os.getuid()==os.getgid()==1000
assert {name for _,name in socket.if_nameindex()}=={"lo"}
print("Isolated",os.readlink("/proc/self/ns/net"),socket.if_nameindex(),flush=True)""")
        elif a.op=="swamp":
            call("exec","-T","-w","/instance","hoardarr","swamp",*a.flags)
        elif a.op=="operator":
            call("exec","-T","hoardarr","/opt/hoardarr/deploy/compose/entrypoint.sh",*a.flags,
                 "--dir","/instance")
        elif a.op=="exec":
            call("exec","-T",*a.flags)
        elif a.op=="client":
            from compose_client import client
            name,=a.flags
            assert a.live and name.isalnum()
            client(base,kw,kw["cwd"]/"reports"/(name+".cast"),name)
        elif a.op=="inspect":
            call("ps","--all","--format","json")
        elif a.op=="finish":
            call("down","-t","150")
        else:raise ValueError(a.op)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    for key in ("work","runtime","instance"):
        parser.add_argument("--"+key,type=Path,required=True)
    parser.add_argument("--tag",required=True)
    parser.add_argument("--live",action="store_true",help="Run both installed services with no extension download")
    parser.add_argument("--restored",action="store_true",help="Reopen the four separately verified volume copies")
    parser.add_argument("op")
    parser.add_argument("flags",nargs=argparse.REMAINDER)
    run(parser.parse_args())
