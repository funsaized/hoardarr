"""Measure the sealed application separately from any Swamp datastore qualification."""
import argparse
import shutil
import subprocess as sp
import tempfile
from pathlib import Path

from appliance import ROOT, machine

parser = argparse.ArgumentParser()
parser.add_argument("--work", type=Path, required=True)
parser.add_argument("id")
parser.add_argument("--repeat-500", action="store_true")
parser.add_argument("--launches", type=int, choices=range(1, 101))
args = parser.parse_args()
args.work = args.work.resolve()
vm = machine(args)
vm.verify()

# The test-only CEL package isn't part of the image. Send only its synthetic output.
with tempfile.TemporaryDirectory(dir=vm.project, prefix="curator-") as path:
    root = Path(path)
    for n in (500, 5000):
        with tempfile.TemporaryDirectory(dir="/tmp") as temp:
            sp.run(["deno", "run", "--cached-only", "--frozen", "-A",
                    ROOT/"tests/terminal/fixture.ts", temp, str(n)], cwd=ROOT, check=True)
            shutil.copytree(temp, root/str(n))
    shutil.copy(ROOT/"tests/request_harness.ts", root)
    shutil.copy(ROOT/"tests/terminal/curator_test.ts", root)
    if args.repeat_500: (root/"repeat").touch()
    (root/"launches").write_text(str(args.launches or (5 if args.repeat_500 else 2)))
    (root/"test-volume").mkdir(mode=0o700)
    for mount in ("mount -t tmpfs -o size=512m,mode=1777 tmpfs /tmp", 'mount --bind "$1" /tmp'):
        vm.shell('''test ! -e /etc/hoardarr/instance.json && test "$(nproc)" = 4 &&
    sudo -n unshare --mount --net -- bash -ec ''' + "'" + mount + ';' + ''' shift; exec "$@"' isolated ''' + root.name + '''/test-volume setpriv --reuid="$(id -u)" --regid="$(id -g)" --init-groups \
    env -i PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 HOME=/nonexistent \
    LD_LIBRARY_PATH="$PWD" DENO_NO_UPDATE_CHECK=1 PYTHONDONTWRITEBYTECODE=1 \
    python3 -u - ''' + root.name + ''' <<'GUEST'
import os,shutil,socket,sys,json,tempfile,subprocess as sp
from pathlib import Path
assert {n for _,n in socket.if_nameindex()} <= {"lo"}
project=Path.cwd()
data=project/sys.argv[1]
local = os.stat("/tmp").st_dev != os.stat(data).st_dev
mounts = [line.split(" - ")[1].split()[0] for line in Path("/proc/self/mountinfo").read_text().splitlines()
          if line.split()[4] == "/tmp"]
assert ("tmpfs" if local else "9p") in mounts, mounts
print("Temporary mounts", mounts)
print(sp.check_output(["df","-B1","/tmp","."],text=True))
with tempfile.TemporaryDirectory(dir="/var/tmp") as temp:
    code=Path(temp)
    for folder in ("deploy","src","extensions","cli","terminal","bin"):
        (code/folder).symlink_to(Path("/opt/hoardarr")/folder)
    shutil.copytree(project/"tests",code/"tests")
    (code/"tests/terminal/fixtures").symlink_to("/opt/hoardarr/tests/terminal/fixtures")
    shutil.copy(data/"request_harness.ts",code/"tests")
    shutil.copy(data/"curator_test.ts",code/"tests/terminal")
    cache=code/"cache"
    shutil.copytree("/opt/hoardarr-cache",cache)
    for f in [cache,*cache.rglob("*")]:
        if not f.is_symlink():f.chmod(f.stat().st_mode|0o600)
    os.environ.update(DENO_DIR=str(cache),HOME=str(code))
    os.chdir(code)
    assert sp.check_output(["findmnt","-n","-o","FSTYPE","-T",data]).strip()==b"9p"
    if local:
        sp.run(["deno","test","--no-config","--cached-only","--no-check","-A",
                "--filter","Scheduled automatic fixture","tests/terminal/curator_test.ts"],check=True)
        sys.exit()
    sp.run(["deno","test","--no-config","--cached-only","--no-check","-A",
            "tests/terminal/curator_test.ts"],check=True)
    sys.path.insert(0,str(code/"tests/terminal"))
    import benchmark
    class Precomputed(benchmark.Library):
        def __init__(self,size,reader,data_dir):
            self.reader,self.notices=reader,False
            self.temp=self.runtime=tempfile.TemporaryDirectory(dir="/tmp")
            self.root=Path(self.temp.name)
            shutil.copytree(data/str(size),self.root,dirs_exist_ok=True)
            self.socket=str(self.root/"read.sock")
            self.server=None
            self.overlay={}
            self.percent=75
            self.deno=["deno","run","--no-config","--cached-only","-A"]
    benchmark.Library=Precomputed
    repeat=(data/"repeat").exists()
    for n in ((500,) if repeat else (500,5000)):
        print(json.dumps(benchmark.bench(n,int((data/"launches").read_text()),5,0)),flush=True)
GUEST''')
