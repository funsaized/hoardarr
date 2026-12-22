"""Run only in an empty, offline user namespace. Verify the extracted Linux release."""
import hashlib
import json
import os
from pathlib import Path
import shlex
import socket
import subprocess as sp
import sys
from take import Take


def run(package):
    root = Path.cwd()
    control = root/"control"
    assert __debug__ and root.parent == Path("/tmp") and root.name.startswith("terminal-qa-")
    assert root.stat().st_uid == os.getuid() != 0 and not control.exists()
    assert {name for _,name in socket.if_nameindex()} <= {"lo"}
    assert package == package.resolve() and not os.access(package,os.W_OK)
    assert not Path("/etc/hoardarr/instance.json").exists()
    sp.run(["sha256sum","--quiet","-c","SHA256SUMS"],cwd=package,check=True)
    terminal=package/"hoardarr-terminal"
    assert all(not os.getenv(key) for key in ("DENO_DIR","SWAMP_HOME","HOARDARR_DENO","HOARDARR_SWAMP"))
    assert not (Path.home()/".cache/hoardarr").exists()

    def cli(*args,frame=None):
        argv=[str(package/"hoardarr"),*args,"--dir",control,"--json"]
        text=sp.check_output(argv,text=True,input=None if frame is None else json.dumps(frame),timeout=360)
        print("Completed",*args,flush=True)
        return json.loads(text)

    def call(op,**inputs):
        return cli("library","call",frame={"version":1,"op":op,"input":inputs})

    cli("init","--profile","demo","--no-pull")
    assert call("owner.read")["rules"]["profile"]=="demo"
    cli("doctor")
    cli("run")
    # The first cycle discovers the title and hands it to the fixture.
    # The next observation cycle can verify and deliver those bytes.
    progress=cli("status")
    assert progress["lease"] is None
    entry,=progress["catalog"]["results"]
    assert entry["status"]=="downloading" and not entry["error"]
    source,=(p for p in (control/"payload/downloads").rglob("*") if p.is_file())
    staged=hashlib.sha256(source.read_bytes()).hexdigest()
    assert not any(p.is_file() for p in (control/"payload/library").rglob("*"))
    cli("run")
    files=[p for p in (control/"payload/library").rglob("*") if p.is_file()]
    assert len(files)==1
    file,=files
    assert file.resolve()==file and file.is_relative_to(control)
    digest=hashlib.sha256(file.read_bytes()).hexdigest()
    assert staged==digest
    inventory=call("owner.read",view="deliveries")
    item,=inventory["items"]
    receipt,=call("files.get",subject=item["key"])
    assert receipt["files"][0]["sha256"]==digest
    cli("run")
    assert call("files.get",subject=item["key"])==[receipt]
    assert file.is_file() and digest==hashlib.sha256(file.read_bytes()).hexdigest()
    print(json.dumps(dict(verified=file.stat().st_size,digest=digest,subject=item["key"])),flush=True)
    for i, options in enumerate((["--enable"], ["--enable"], ["--paged"])):
        proc=sp.Popen([terminal,"--serve","--dir",control,*options],stdout=sp.PIPE)
        try:
            ready = proc.stdout.readline().decode().strip().split(" · ")
            assert ready[0]=="Ready" and ready[2]==("readonly" if i==2 else "enabled")
            address=Path(ready[1]).with_name("command.sock")
            with socket.socket(socket.AF_UNIX) as connection:
                connection.settimeout(10)
                connection.connect(str(address))
                connection.sendall(b'{"v":2,"op":"capabilities","input":{}}\n')
                with connection.makefile("rb") as stream:
                    caps=json.loads(stream.readline(1048576))
            assert caps["reader"]==("paged" if i==2 else "companion")
            assert bool(caps["effects"])==(i<2)
            assert not caps["model"] and not caps["automatic"]
            if not i:
                stats=call("library.stats",range="1h")
                assert stats["transfers"]==1 and stats["verifiedBytes"]==file.stat().st_size
            p=Take(root/("launch"+str(i)+".cast"),"Extracted Linux demo")
            try:
                launch=["env","HOME="+str(Path.home()),str(terminal),"--dir",str(control)]
                p.key(shlex.join(launch)+"\r",.06)
                p.wait("Current",30)
                p.wait("Tonight")
                p.wait("Hoardarr Demo",10)
                # Opening art can already include the title. Printable
                # keys are search input until Tonight takes the keyboard.
                p.wait("a Ask about",10)
                p.key("q")
                p.shell()
                print("Opened Tonight, normal exit",i+1,caps["reader"],ready[2],flush=True)
            finally:
                p.close()
        finally:
            if proc.poll() is None:proc.terminate()
            assert proc.wait(120)==0
        for name in ("read.sock", "chat.sock", "command.sock"):
            assert not (address.parent / name).exists(), name
    assert call("files.get",subject=item["key"])==[receipt]
    prepared=root/"compose"
    assert not prepared.exists()
    command=[package/"hoardarr","init","--profile","compose-vpn-local","--dir",prepared,"--json"]
    assert json.loads(sp.check_output(command))["prepared"]==str(prepared)
    for file in ("compose.yaml",".env.example","secrets/gluetun-auth.example.toml"):
        assert (prepared/file).read_bytes()==(package/"app/deploy/compose"/Path(file).name).read_bytes()
    config=prepared/"hoardarr.yaml"
    assert config.stat().st_mode&0o077==0 and (prepared/"secrets").stat().st_mode&0o077==0
    config.write_bytes(config.read_bytes()+b"\n# retained operator configuration\n")
    before=config.read_bytes()
    assert sp.run(command,capture_output=True).returncode!=0 and config.read_bytes()==before
    print("Prepared Compose templates, repeat init retained configuration",flush=True)


if __name__=="__main__":
    run(Path(sys.argv[1]))
