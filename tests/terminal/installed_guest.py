"""Time the sealed terminal, including its own broker, on a new demo with its data on 9p.

The performance service uses a managed external datastore. The installed
product refuses to write to one without enrollment. Keep that check intact
and exercise its normal demo configuration in a separate empty directory.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import time
import uuid


def run(args, count, project, code, mode="installed"):
    import installed
    import installed_io
    from storage import digest, PIXEL, runtime_sources
    root=Path.cwd()
    assert __debug__ and not (Path("/etc/hoardarr/instance.json")).exists()
    assert root==installed.root and args.reader=="companion" and args.size in (500,5000)
    assert {name for _,name in socket.if_nameindex()} <= {"lo"}
    assert re.fullmatch(r"p[a-f0-9]{8}",project.name) and project.parent.name=="dist"
    # libvterm is loaded in this Python driver only. Deno correctly
    # disallows passing a loader override to an allow-listed reader.
    loader=os.environ.pop("LD_LIBRARY_PATH")
    assert loader==str(project)
    store=Path(os.environ["SWAMP_CONTROL_PLANE_DIR"])
    assert args.persistent==store.parent and store.parent.parent.resolve()==project.resolve()
    assert os.environ["SWAMP_DATASTORE_DURABLE"]=="1" and not list(args.persistent.iterdir())
    assert subprocess.check_output(["findmnt","-n","-o","FSTYPE","-T",args.persistent]).strip()==b"9p"
    app=Path("/opt/hoardarr")
    pins=json.loads((app/"deploy/devvm/pins.json").read_text())["swamp"]
    reader,writer,official=args.companion,args.derivative,args.official
    for path,pin in [(reader,pins["reader"]),(writer,pins["derivative"]),(official,pins)]:
        assert digest(path)==pin["sha256"]
    assert Path(shutil.which("swamp")).resolve()==writer.resolve()
    installed.program=app/"bin/hoardarr-terminal"
    assert not os.access(installed.program,os.W_OK)
    # SQLite needs a guest-local checkout. Bind the new demo to its
    # own empty Swamp filesystem before init and check the physical
    # store opened by both executables, before the seed and after use.
    repo=installed.repo
    assert repo==root/"control" and repo.resolve()==repo and not repo.exists()
    staged=getattr(args,"import_seed",False)
    data=root/"stage"/"datastore" if staged else args.persistent/"demo"
    assert data.resolve()==data and not data.exists() and "SWAMP_DATASTORE" not in os.environ
    data.mkdir(mode=0o700,parents=staged)
    os.environ["SWAMP_DATASTORE"]="filesystem:"+str(data)
    def check_store():
        expected=hashlib.sha256(str(data).encode()).hexdigest()
        for tool in (reader,writer):
            reply=json.loads(subprocess.check_output(
                [tool,"data","query","--session","--json"],cwd=repo,input=b"",timeout=60))
            assert reply["session"]==1 and reply["binding"]==expected
        return expected
    os.environ["HOARDARR_SWAMP"]=str(writer)
    size=args.size
    start=time.time()
    load=os.getloadavg()
    deno=["deno","run","--cached-only","--no-config","-A"]
    subprocess.run([writer,"repo","init",repo,"--no-vault","--tool","none","--json"],
                   stdout=subprocess.DEVNULL,check=True)
    subprocess.run([*deno,app/"cli/main.ts","init","--dir",repo,"--profile","demo","--no-pull","--json"],
                   stdout=subprocess.DEVNULL,check=True)
    binding=check_store()
    pixel=root/"pixel.jpg"
    pixel.write_bytes(base64.b64decode(PIXEL))
    subprocess.run([*deno,code/"tests/owner_perf/seed.ts",repo,str(size),"1797629400000",pixel],
                   check=True)
    extra={}
    if staged:
        from seed_import import import_seed, verify_seed
        move=import_seed(args,deno,code,repo,os.environ,demo_source=data)
        data=args.persistent/"datastore"
        binding=check_store()
        assert binding==move["binding"]
        extra["seed_import"]=move
    compare="""import {compareReaders} from "./tests/terminal/compare_readers.ts";
    import {catalog} from "./src/owner/projection.ts";
    const [repo,size,official,reader]=Deno.args;
    console.log(JSON.stringify(await compareReaders(repo,+size,()=>catalog(repo),official,reader)));"""
    census=json.loads(subprocess.check_output(["deno","eval","--no-config","--cached-only",
                         compare,repo,str(size),official,reader],cwd=code,timeout=1800))
    if staged:
        verify_seed(move,census)
    print(json.dumps(dict(reader=args.reader,size=size,storage="DevVM durable 9p",**extra,
        checkout="new demo with data on 9p",binding=binding,load=load,driver_cpus=sorted(os.sched_getaffinity(0)),
        kernel=os.uname().release,time_utc=time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime(start)),
        starting_resources=census["resources"]+1,seed=1473121,sources=runtime_sources(),
        binaries={cmd:digest(shutil.which(cmd)) for cmd in ("deno","node")},
        official_sha256=digest(official),official=subprocess.check_output([official,"--version"],text=True).strip(),
        pinned=pins["reader"]["version"],sha256=digest(reader),writer_sha256=digest(writer),
        comparison=census)),flush=True)
    directory=project/("owner-"+str(size)+"-"+uuid.uuid4().hex)
    directory.mkdir(mode=0o700)
    assert mode in ("installed","daemon")
    overlay="installed-v2" if mode=="installed" else "daemon-paint"
    print(json.dumps(dict(overlay=overlay,size=size,requested=count,reader="companion",
        sha256=digest(reader),writer_sha256=digest(writer),program=digest(installed.program),
        manifest=digest(Path("/etc/hoardarr/runtime-manifest.json")),path=directory.name)),flush=True)
    try:
        if mode=="daemon":
            from daemon_paint import exercise
            exercise(reader,count,size,Path("/opt/torlink/dist/cli.cjs"))
            after=json.loads(subprocess.check_output(["deno","eval","--no-config","--cached-only",
                             compare,repo,str(size),official,reader],cwd=code,timeout=1800))
            for key in ("resources","descriptorsSha256","projectionSha256","entriesSha256"):
                assert after[key]==census[key]
            print(json.dumps(dict(comparison_after=after)),flush=True)
        else:
            installed_io.exercise(reader,count,size)
        assert check_store()==binding
    finally:
        path=root/("daemon.cast" if mode=="daemon" else "inbox.cast")
        if path.is_file():
            dest=directory/path.name
            with dest.open("xb") as f, path.open("rb") as src:
                shutil.copyfileobj(src,f)
                f.flush()
                os.fsync(f.fileno())
            sha=hashlib.sha256(path.read_bytes()).hexdigest()
            assert digest(dest)==sha
            print(json.dumps(dict(recording=sha,bytes=dest.stat().st_size)),flush=True)
