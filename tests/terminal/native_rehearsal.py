"""Disposable DevVM replacement rehearsal. Only synthetic QA projects in the private inventory."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import shutil
import socket
import subprocess as sp
import sys

from appliance import launch_env, native, qualify, ROOT, PINS


def previous(a):
    """Build the retained release in a different registered layer from the clean-install trial."""
    old=a.previous.resolve(strict=True)
    assert "version: 2026.12.12.1" in (old/"manifest.yaml").read_text().splitlines()
    assert (old/"deploy/board/index.html").is_file()
    env=launch_env(a.work)
    assert native.digest(a.export)==native.PUBLIC_EXPORT
    assert sp.check_output(["devvm","--version"],env=env,text=True).strip()==PINS["devvm"]["version"]
    name="qa"+secrets.token_hex(4)
    stage=a.work/name
    stage.mkdir(mode=0o700)
    print(name,flush=True)
    layer="hoardarr-perf-"+name
    with socket.socket() as listener:
        listener.bind(("127.0.0.1",0))
        port=listener.getsockname()[1]
    out=stage/"previous"
    sp.run([sys.executable,old/"deploy/devvm/prepare-layer.py","--public-export",a.export,
            "--artifacts",a.inputs,"--output",out,"--bundle-url",
            f"http://host.lima.internal:{port}/runtime.tar.gz"],check=True)
    sp.run([sys.executable,old/"deploy/devvm/bundle-manifest.py","verify",out/"runtime"],check=True)
    digest=native.digest(out/"runtime.tar.gz")
    assert f"HOARDARR_BUNDLE_SHA256='{digest}'" in (out/"hoardarr.sh").read_text()
    qualify.build_layer(env,out,layer,port)
    data=dict(layer=layer,old=digest,manifest=native.digest(out/"runtime/bundle-manifest.json"),profile="qualification")
    qualify.write(stage/"old.json",data)
    print(json.dumps(data))


def machine(a):
    assert re.fullmatch("qa[a-f0-9]{8}",a.id)
    data=json.loads((a.work/a.id/"old.json").read_text())
    assert data["layer"]=="hoardarr-perf-"+a.id and data["profile"]=="qualification"
    return native.Appliance(ROOT/"dist"/("p"+a.id),launch_env(a.work),data["layer"])


def mount_launch(vm,args,log):
    config=Path(os.getenv("SWAMP_CONFIG_DIR") or Path(os.getenv("XDG_CONFIG_HOME",Path.home()/".config"))/"swamp")
    assert config.is_absolute() and config.is_dir() and config.resolve()==config
    path=vm.project/"login"
    assert path.resolve()==path and not any(path.iterdir())
    with log.open("xb") as out:
        sp.run(["bwrap","--dev-bind","/","/","--ro-bind",config,path,
                "--chdir",vm.project,"--","devvm",*args,"--no-input","--verbose"],
               env=vm.vm,stdin=sp.DEVNULL,stdout=out,stderr=sp.STDOUT,cwd=vm.project,check=True)
    vm.verify()
    assert not any(path.iterdir())


def boot(a):
    vm=machine(a)
    root=vm.project
    root.mkdir(mode=0o700)
    (root/"login").mkdir(mode=0o700)
    (root/"tests").mkdir(mode=0o700)
    # The native test transport checks this sentinel before running any command.
    (root/"tests/qualification-only").write_text("# disposable qualification\n")
    stage=a.work/a.id
    key=stage/"private.pem"
    assert not key.exists()
    sp.run(["openssl","genpkey","-algorithm","RSA","-pkeyopt","rsa_keygen_bits:3072","-out",key],
           check=True,stderr=sp.DEVNULL)
    assert key.stat().st_mode&0o077==0
    sp.run(["openssl","pkey","-in",key,"-pubout","-out",root/"public.pem"],check=True)
    mount_launch(vm,["--here","--layers",vm.layer,"--tools","none","--agents","none","--network",
                 "none","--ports","none","--cpus","4","--memory","4","--no-devcontainer","--no-git-protect"],stage/"boot.log")
    vm.shell('test ! -e /etc/hoardarr/instance.json && test "$(findmnt -n -o FSTYPE -T "$PWD")" = 9p && sha256sum /etc/hoardarr/runtime-manifest.json')
    manifest=json.loads((stage/"old.json").read_text())["manifest"]
    assert re.fullmatch("[a-f0-9]{64}",manifest)
    vm.shell(f'test "$(sha256sum /etc/hoardarr/runtime-manifest.json | cut -d\" \" -f1)" = {manifest}')


def resume(a):
    vm=machine(a)
    rows=sp.check_output(["devvm","ls"],env=vm.vm,cwd=vm.project,text=True).splitlines()
    wanted=[vm.name,"Stopped",vm.layer,"-","off","none","-",str(vm.project)]
    assert sum(row.split()==wanted for row in rows)==1
    mount_launch(vm,["--here","--layers",vm.layer,"--tools","none","--agents","none","--network",
                 "none","--ports","none","--cpus","4","--memory","4","--no-devcontainer","--no-git-protect"],
                 a.work/a.id/("resume-"+secrets.token_hex(4)+".log"))
    expected=json.loads((a.work/a.id/"old.json").read_text())["manifest"]
    assert re.fullmatch("[a-f0-9]{64}",expected)
    vm.shell(f'test ! -e /etc/hoardarr/commissioned.json && test -f /etc/hoardarr/instance.json && '
             f'test "$(sha256sum /etc/hoardarr/runtime-manifest.json | cut -d" " -f1)" = {expected}')


PHASES=("fresh","inspect","seed","legacy","seal","snapshot","provision","compare","quiesce",
        "interrupt","recover")


def procedure(a):
    vm=machine(a).verify()
    assert a.phase in PHASES
    script=(ROOT/"tests/terminal/native_fence.sh").read_text()
    if a.phase=="interrupt":
        code=(ROOT/"tests/terminal/interrupt_apply.ts").read_text()
        assert "INJECT" not in code and script.count("@interrupt_apply.ts@")==1
        script=script.replace("@interrupt_apply.ts@",code)
    try:
        vm.shell("bash -c "+shlex.quote(script)+" -- "+a.phase,stdin=sp.DEVNULL,timeout=3600)
    except sp.CalledProcessError as err:
        raise SystemExit(err.returncode) from None



def preserve(a):
    """Keep private backup material outside both VM lifetimes."""
    vm=machine(a).verify()
    assert re.fullmatch(r"/var/tmp/qa-snapshot-[a-zA-Z0-9]+/[a-f0-9-]{36}",a.backup)
    root=a.work/a.id
    out=root/("safety-"+Path(a.backup).name)
    out.mkdir(mode=0o700)
    script=(ROOT/"tests/terminal/native_fence.sh").read_text().split('case "$1"')[0]
    verify=script+"""
assert_identity >/dev/null
detached
test ! -e state/maintenance/ownership/lease.json
sudo -n /usr/local/libexec/hoardarr-maintenance-status </dev/null | python3 -c '
import json,sys
s=json.load(sys.stdin)
assert s["credentialWritersStopped"]
assert not any(s[k] for k in ("swampPids","workerPids","torlinkPids"))
assert not any(unit["pids"] for unit in s["services"])
assert json.load(open("state/maintenance/ownership/admission.json"))["inhibited"]
'
cd "$1"
test -f manifest.json
"""
    for filename in ("manifest.json","checkout.tar","project.tar"):
        with (out/filename).open("xb") as f:
            vm.shell("bash -c "+shlex.quote(verify+"cat "+filename)+" -- "+a.backup,
                     stdout=f,stdin=sp.DEVNULL,timeout=180)
    manifest=json.loads((out/"manifest.json").read_text())
    assert manifest["id"]==Path(a.backup).name and manifest["schemaVersion"]==1
    assert sorted(r["label"] for r in manifest["roots"])==["checkout","project"]
    for r in manifest["roots"]:
        assert native.digest(out/(r["label"]+".tar"))==r["archiveSha256"]
        assert not any(f["path"].startswith(("login/","runtime-home/.config/swamp/","secrets/swamp")) for f in r["files"])
    unchanged(vm,out)
    print(out,native.digest(out/"manifest.json"))

def unchanged(vm,out):
    import hashlib
    r,=[root for root in json.loads((out/"manifest.json").read_text())["roots"] if root["label"]=="project"]
    assert r["path"]==str(vm.project)
    assert not any((vm.project/"login").iterdir())
    assert not (vm.project/"state/maintenance/ownership/lease.json").exists()
    assert json.loads((vm.project/"state/maintenance/ownership/admission.json").read_text())["inhibited"]
    ignore={"state/maintenance/ownership/lease.json","state/maintenance/ownership/admission.json"}
    paths=[p for p in vm.project.rglob("*") if str(p.relative_to(vm.project)) not in ignore]
    assert not any(p.is_symlink() or not(p.is_dir() or p.is_file()) for p in paths)
    observed={str(p.relative_to(vm.project)):(native.digest(p),p.stat().st_size,p.stat().st_mode&0o7777)
              for p in paths if p.is_file()}
    expected={e["path"]:(e["sha256"],e["bytes"],e["mode"]) for e in r["files"] if e["path"] not in ignore}
    delta=sorted(k for k in observed.keys()|expected.keys() if observed.get(k)!=expected.get(k))
    if delta:raise ValueError(f"Project drift: {len(delta)} paths, {delta[:5]}")
    assert {str(p.relative_to(vm.project)):p.stat().st_mode&0o7777 for p in paths if p.is_dir()}=={
        d["path"]:d["mode"] for d in r["directories"]}
    print(json.dumps({"compared":len(expected),"roots":"project","ignored":sorted(ignore)}))

def selected(a):
    if a.image=="previous":
        root=a.work/a.id
        rec=json.loads((root/"old.json").read_text())
        return root/"previous",rec["old"],rec["manifest"]
    assert re.fullmatch("[a-f0-9]{8}",a.image)
    root=a.work/a.image
    rec=json.loads((root/"image.json").read_text())
    assert rec["layer"]=="hoardarr-perf-"+a.image and rec["qualification"] is True
    return root/"bundle",rec["runtime"],rec["manifest"]

def build_copy(a,stage,layer,*,replace):
    src,sha,manifest=selected(a)
    script=(src/"hoardarr.sh").read_text()
    match=re.search(r"^HOARDARR_BUNDLE_URL='http://host.lima.internal:(\d+)/runtime.tar.gz'$",script,re.M)
    assert match and sha==native.digest(src/"runtime.tar.gz") and "HOARDARR_BUNDLE_SHA256='"+sha+"'" in script
    assert native.digest(src/"runtime/bundle-manifest.json")==manifest
    with socket.socket() as probe:
        probe.bind(("127.0.0.1",0))
        port=probe.getsockname()[1]
    stage.mkdir(mode=0o700)
    print(stage,flush=True)
    (stage/"hoardarr.sh").write_text(script.replace(match.group(1)+"/runtime.tar.gz",str(port)+"/runtime.tar.gz",1))
    shutil.copyfile(src/"hoardarr.policy",stage/"hoardarr.policy")
    os.link(src/"runtime.tar.gz",stage/"runtime.tar.gz")
    qualify.build_layer(launch_env(a.work),stage,layer,port,replacement=a.work if replace else None)
    data={"image":a.image,"manifest":manifest,"runtime":sha,"layer":layer}
    qualify.write(stage/"ready.json",data)
    print(json.dumps(data))
    return data


def clean(a):
    """Register an independent test layer from the already verified runtime archive."""
    assert re.fullmatch("[a-f0-9]{8}",a.image)
    name="qa"+secrets.token_hex(4)
    print(name,flush=True)
    root=a.work/name
    root.mkdir(mode=0o700)
    data=build_copy(a,root/"initial","hoardarr-perf-"+name,replace=False)
    qualify.write(root/"old.json",dict(layer=data["layer"],old=data["runtime"],
        manifest=data["manifest"],profile="qualification",initialImage=a.image))


def rebuild(a):
    vm=machine(a).verify()
    stage=a.work/a.id/("build-"+a.image+"-"+secrets.token_hex(3))
    build_copy(a,stage,vm.layer,replace=True)


def update(a):
    vm=machine(a).verify()
    stage=a.work/a.id
    assert re.fullmatch(r"build-([a-f0-9]{8}|previous)-[a-f0-9]{6}",a.build)
    assert re.fullmatch("safety-[a-f0-9-]{36}",a.safety)
    here=stage/a.build
    selection=json.loads((here/"ready.json").read_text())
    assert vm.layer==selection["layer"]
    registered=Path(vm.vm["XDG_CONFIG_HOME"])/"devvm/layers"/(vm.layer+".sh")
    assert native.digest(registered)==native.digest(here/"hoardarr.sh")
    assert native.digest(here/"runtime.tar.gz")==selection["runtime"]
    for r in json.loads((stage/a.safety/"manifest.json").read_text())["roots"]:
        assert native.digest(stage/a.safety/(r["label"]+".tar"))==r["archiveSha256"]
    unchanged(vm,stage/a.safety)
    old=vm.shell("sha256sum /etc/hoardarr/runtime-manifest.json",capture_output=True,text=True).stdout.split()[0]
    print("previous runtime manifest",old,flush=True)
    fence=(ROOT/"tests/terminal/native_fence.sh").read_text().split('case "$1"')[0]
    fence+="""
assert_identity
detached
sudo -n /usr/local/libexec/hoardarr-maintenance-status </dev/null | python3 -c '
import json,sys
s=json.load(sys.stdin)
assert s["credentialWritersStopped"]
assert not any(s[k] for k in ("swampPids","workerPids","torlinkPids"))
assert not any(unit["pids"] for unit in s["services"])
'
"""
    vm.shell("bash -c "+shlex.quote(fence),stdin=sp.DEVNULL,timeout=30)
    mount_launch(vm,["update","--here","--force","--no-export"],here/"update.log")
    vm.shell('test ! -e /etc/hoardarr/instance.json && test "$(findmnt -n -o FSTYPE -T "$PWD")" = 9p')
    sha=vm.shell("sha256sum /etc/hoardarr/runtime-manifest.json",capture_output=True,text=True).stdout.split()[0]
    assert sha==selection["manifest"]
    print("replacement runtime manifest",sha,flush=True)
    unchanged(vm,stage/a.safety)

def rehydrate(a):
    """Pipe encrypted-capsule contents to a new private *guest* tmpfs, never to the share."""
    import tarfile
    import tempfile
    vm=machine(a).verify()
    _,_,expected=selected(a)
    stage=a.work/a.id
    sha=vm.shell("sha256sum /etc/hoardarr/runtime-manifest.json",capture_output=True,text=True).stdout.split()[0]
    assert expected==sha
    with tempfile.TemporaryDirectory(dir="/tmp") as scratch:
        root=Path(scratch)/"qa-only"
        sp.run([sys.executable,ROOT/"deploy/devvm/recovery-capsule.py","decrypt",
          vm.project/"secrets/guest-recovery.json",stage/"private.pem",root],check=True)
        ident=json.loads((root/"etc/hoardarr/instance.json").read_text())
        assert ident["purpose"]=="qualification" and ident["projectRoot"]==str(vm.project)
        assert not (root/"etc/hoardarr/commissioned.json").exists()
        setup="""
set -euo pipefail
umask 077
test ! -e /etc/hoardarr/instance.json
test "$(findmnt -n -o FSTYPE -T /run)" = tmpfs
test "$(findmnt -n -o TARGET -T "$PWD")" = "$PWD"
test "$(findmnt -n -o FSTYPE -T "$PWD")" = 9p
test ! -f state/maintenance/ownership/lease.json
sudo -n systemctl stop nordvpnd.socket nordvpnd.service
scratch=$(sudo -n mktemp -d /run/qa-recovery-XXXXXXXX)
sudo -n tar --no-same-owner -xf - -C "$scratch"
sudo -n /usr/local/sbin/hoardarr-rehydrate --source "$scratch"
"""
        with tempfile.TemporaryFile(dir=scratch) as incoming:
            with tarfile.open(fileobj=incoming,mode="w") as tar:
                for sub in ("etc/hoardarr","var/lib/nordvpn"):
                    tar.add(root/sub,arcname=sub)
            incoming.seek(0)
            vm.shell("bash -c "+shlex.quote(setup),stdin=incoming,timeout=180)
    assert sha==vm.shell("sha256sum /etc/hoardarr/runtime-manifest.json",capture_output=True,text=True).stdout.split()[0]
    print("restored private identity on",sha)


def history(a):
    """Pass only the verified checkout archive and manifest to a private guest directory."""
    import tarfile
    import tempfile
    vm=machine(a).verify()
    assert re.fullmatch(r"safety-[a-f0-9-]{36}",a.safety)
    source=a.work/a.id/a.safety
    manifest=source/"manifest.json"
    sha=native.digest(manifest)
    summary=json.loads(manifest.read_text())
    assert summary["id"]==a.safety.removeprefix("safety-")
    for row in summary["roots"]:
        assert row["label"] in ("checkout","project")
        assert native.digest(source/(row["label"]+".tar"))==row["archiveSha256"]
    prefix=(ROOT/"tests/terminal/native_fence.sh").read_text().split('case "$1"')[0]
    prefix+="\nassert_identity\n"
    folder=vm.shell("bash -c "+shlex.quote(prefix+"""
test ! -f state/maintenance/ownership/lease.json
mktemp -d /var/tmp/qa-history-XXXXXXXX
"""),capture_output=True,text=True).stdout.splitlines()[-1]
    assert re.fullmatch(r"/var/tmp/qa-history-[a-zA-Z0-9]{8}",folder)
    with tempfile.TemporaryFile(dir="/tmp") as staged:
        with tarfile.open(fileobj=staged,mode="w") as bundle:
            for part in ("manifest.json","checkout.tar"):
                assert (source/part).resolve()==source/part
                bundle.add(source/part,arcname=part,recursive=False)
        staged.seek(0)
        vm.shell("umask 077 && tar --no-same-owner -xf - -C "+folder,stdin=staged,timeout=120)
    if a.previous:
        # A previous image does not ship the new restore command. Use the
        # offline data restore utility as the installation user. No code is
        # copied into the old installation or control checkout.
        check=prefix+"""
sudo -n /usr/local/libexec/hoardarr-maintenance-status </dev/null | python3 -c '
import json,sys
s=json.load(sys.stdin)
assert not any(s[k] for k in ("swampPids","workerPids","torlinkPids"))
assert not any(unit["pids"] for unit in s["services"])
'
"""
        vm.shell("bash -c "+shlex.quote(check),stdin=sp.DEVNULL,timeout=30)
        with (ROOT/"deploy/devvm/checkout_history.py").open("rb") as program:
            vm.shell("python3 -I - restore "+folder+" --sha256 "+sha,stdin=program,timeout=120)
    else:
        script=prefix+"""
attach_config
sudo -n /usr/local/sbin/hoardarr-provision rebuild --project "$PWD" --history "$1" --history-sha256 "$2"
assert_identity
"""
        vm.shell("bash -c "+shlex.quote(script)+" -- "+folder+" "+sha,stdin=sp.DEVNULL,timeout=3600)
    print(json.dumps(dict(recovered=sha,snapshot=summary["id"],path=folder)),flush=True)


def main():
    assert __debug__ and os.getuid()!=0
    os.umask(0o077)
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work",type=Path,required=True)
    sub=parser.add_subparsers(required=True)
    setup=sub.add_parser("previous")
    for name in ("previous","export","inputs"):
        setup.add_argument("--"+name,type=Path,required=True)
    setup.set_defaults(func=previous)
    candidate=sub.add_parser("clean")
    candidate.add_argument("image")
    candidate.set_defaults(func=clean)
    for op in (boot,resume,procedure,preserve,rebuild,update,rehydrate,history):
        cmd=sub.add_parser(op.__name__)
        cmd.add_argument("id")
        if op==procedure:cmd.add_argument("phase",choices=PHASES)
        if op==preserve:cmd.add_argument("backup")
        if op==history:
            cmd.add_argument("safety")
            cmd.add_argument("--previous",action="store_true")
        if op in (rebuild,rehydrate):cmd.add_argument("image")
        if op==update:
            cmd.add_argument("build")
            cmd.add_argument("safety")
        cmd.set_defaults(func=op)
    args=parser.parse_args()
    args.work=args.work.resolve(strict=True)
    assert args.work.parent==ROOT/"dist" and re.fullmatch(r"terminal-[a-zA-Z0-9.-]+",args.work.name)
    args.func(args)


if __name__=="__main__":main()
