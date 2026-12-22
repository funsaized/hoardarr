"""Disposable KVM measurement. No disk, networking, login or host project mount."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
import sysconfig
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]


def copy(src, dst):
    dst.parent.mkdir(exist_ok=True, parents=True)
    shutil.copy(src, dst)


def runtimes(artifacts, tmp):
    if not artifacts:
        return {k: Path(shutil.which(k)) for k in ("node", "deno")}
    pins = json.loads((ROOT/"deploy/devvm/pins.json").read_text())

    def verified(name, file):
        src = artifacts/file
        if hashlib.sha256(src.read_bytes()).hexdigest() != pins[name]["archiveSha256"]:
            raise ValueError(f"Archive does not match the {name} pin")
        return src

    with zipfile.ZipFile(verified("deno","deno.zip")) as archive:
        (tmp/"deno").write_bytes(archive.read("deno"))
    with tarfile.open(verified("node","node.tar.xz")) as archive:
        member = "node-v"+pins["node"]["version"]+"-linux-x64/bin/node"
        (tmp/"node").write_bytes(archive.extractfile(member).read())
    for k in ("node","deno"):
        (tmp/k).chmod(0o755)
    return {k:tmp/k for k in ("node","deno")}


def bundle(root, kernel, tools):
    # A small initramfs made only from executables, libraries and public npm packages.
    for d in ("usr/bin", "usr/lib", "dev", "sys", "proc", "tmp", "etc", "run"):
        (root/d).mkdir(parents=True, exist_ok=True)
    for link, target in (("bin","usr/bin"),("lib","usr/lib"),("lib64","usr/lib")):
        (root/link).symlink_to(target)
    libs = set()
    for name in ["bash","insmod","env","stty","mount","mkdir","chmod","chown","setpriv","deno","node","python3"]:
        src = tools.get(name) or Path(shutil.which(name))
        copy(src, root/"usr/bin"/name)
        libs.add(src)
    libs.add(Path("/usr/lib/libvterm.so"))
    copy("/usr/lib/libvterm.so", root/"usr/lib/libvterm.so")
    std = Path(sysconfig.get_path("stdlib"))
    for path in std.rglob("*.py"):
        if not {"site-packages","test","tests","idlelib","tkinter"}.intersection(path.parts):
            copy(path, root/path.relative_to("/"))
    for path in (std/"lib-dynload").glob("*.so"):
        copy(path, root/path.relative_to("/"))
        libs.add(path)
    for path in libs:
        for line in sp.check_output(["ldd",path],text=True).splitlines():
            dep = re.search(r"(/[^ ]+) \(0x", line)
            if dep:
                src = Path(dep[1])
                copy(src, root/"usr/lib"/src.name)
    shutil.copytree("/usr/lib/locale/C.utf8", root/"usr/lib/locale/C.utf8")
    modules = []
    for name in (("9pnet_virtio","9p") if kernel else ()):
        output = sp.check_output(["modprobe","-S",kernel,"--show-depends",name],text=True)
        for line in output.splitlines():
            if not line.startswith("insmod "):
                continue
            src = Path(line.split()[1])
            if src.name in modules:
                continue
            modules.append(src.name)
            with (root/f"m{len(modules)}.ko").open("wb") as f:
                sp.run(["zstd","-dc",src],stdout=f,check=True)
    registry = Path("npm/registry.npmjs.org")
    for name, version in (("yaml","2.8.1"),("zod","4.5.1"),("@marcbachmann/cel-js","7.6.1")):
        src = Path(os.environ["DENO_DIR"])/registry/name
        dst = root/"deps"/registry/name
        shutil.copytree(src/version, dst/version)
        copy(src/"registry.json", dst/"registry.json")
    return len(modules)


def project(dst):
    for pat in ("deno.json","deno.lock","tests/owner_perf/seed.ts","terminal/*.mjs",
                "terminal/hoardarr","terminal/light.json","tests/terminal/*.py",
                "tests/terminal/fixtures/friday.json","tests/terminal/*.ts","tests/terminal/*.mjs","src/*.ts","src/owner/*.ts",
                "extensions/models/local_destination.ts","extensions/models/_lib/**/*.ts","deploy/board/*.ts"):
        for path in ROOT.glob(pat):
            if not path.is_file() or path.resolve() != path:
                raise ValueError(f"Expected a regular source file: {path}")
            copy(path, dst/path.relative_to(ROOT))


def read_sample(share, index, marker):
    """Accept a complete guest result exactly once, in the order it was measured."""
    match = re.fullmatch(r"RESULT ([0-9]+) ([0-9]+) ([0-9a-f]{64})",marker.strip())
    if not match or match[1] != str(index):
        raise ValueError("Missing or reordered guest measurement")
    path = share/f"sample-{index}.json"
    if path.is_symlink() or not path.is_file():
        raise ValueError("Missing guest result")
    data = path.read_bytes()
    if match[2] != str(len(data)) or match[3] != hashlib.sha256(data).hexdigest():
        raise ValueError("Guest result changed during transfer")
    return json.loads(data)


def run(args, tmp):
    root, share = tmp/"initrd", tmp/"project"
    share.mkdir(mode=0o700)
    project(root/"app")
    version = args.kernel
    kernel = Path("/usr/lib/modules")/version/"vmlinuz"
    tools = runtimes(args.artifacts, tmp)
    modules = bundle(root, version, tools)
    extra = ""
    load = contextlib.nullcontext()
    metadata = {}
    if args.host_workers is not None:
        from stability import competition
        if args.reader != "session" or len(os.sched_getaffinity(0)) != 4:
            raise ValueError("Use four host CPUs and the session double for this comparison")
        extra = f" {args.host_workers}"
        metadata = dict(host_workers=args.host_workers,host_cpus=sorted(os.sched_getaffinity(0)),
                        host_load=os.getloadavg(),swap=False)
        load = competition(args.host_workers)
    # Guest PID 1. The lock, socket and client state are local to guest RAM.
    # The project, seed, overlay, process log and checkpoints all use 9p.
    (root/"init").write_text(f"""#!/bin/bash
export PATH=/usr/bin LANG=C.UTF-8 HOME=/tmp DENO_DIR=/deps DENO_NO_UPDATE_CHECK=1 PYTHONDONTWRITEBYTECODE=1
mount -t devtmpfs devtmpfs /dev
exec </dev/console >/dev/console 2>&1
set -e
mount -t proc proc /proc
mount -t sysfs sysfs /sys
trap 'echo FAILED; echo b >/proc/sysrq-trigger' EXIT
mkdir -p /dev/pts /dev/shm /tmp/project
mount -t devpts devpts /dev/pts
mount -t tmpfs tmpfs /dev/shm
chmod 1777 /tmp /dev/shm
chmod -R a+rX /app
chown -R {os.getuid()}:{os.getgid()} /deps
for ((i=1; i<={modules}; i++)); do insmod /m$i.ko; done
mount -t 9p -o trans=virtio,version=9p2000.L,msize=262144 fixtures /tmp/project
cd /app
setpriv --reuid={os.getuid()} --regid={os.getgid()} --clear-groups python3 -u tests/terminal/guest_run.py {args.launches} {args.updates} {args.idle} {args.reader}{extra}
echo 'MEASURED'
# Let the host receive the final serial marker and stop QEMU. An immediate
# reboot can discard the console tail even after the measurements succeed.
IFS= read -r -t 30 _ || true
echo b >/proc/sysrq-trigger
""")
    (root/"init").chmod(0o755)
    image = tmp/"ram.cpio"
    with image.open("wb") as f:
        names = "".join(str(p.relative_to(root))+"\n" for p in root.rglob("*"))
        sp.run(["cpio","-o","-H","newc","--owner=0:0","--quiet"],cwd=root,
               input=names,text=True,stdout=f,check=True)
    command = ["qemu-system-x86_64","-nodefaults","-no-user-config","-no-reboot",
               "-display","none","-serial","stdio","-nic","none","-machine","q35,accel=kvm",
               "-cpu","host","-smp","4","-m","4096","-kernel",str(kernel),
               "-initrd",str(image),"-append","console=ttyS0 quiet panic=1",
               "-virtfs",f"local,path={share},mount_tag=fixtures,security_model=none,id=fixtures"]
    print(json.dumps(dict(kernel=version,sha256=hashlib.sha256(kernel.read_bytes()).hexdigest(),
                          runtime_sha256={k:hashlib.sha256(v.read_bytes()).hexdigest() for k,v in tools.items()},
                          vcpus=4,memory_MiB=4096,network=False,storage="9p",code="initramfs",
                          **metadata)),flush=True)
    with load, sp.Popen(command,stdin=sp.DEVNULL,stdout=sp.PIPE,text=True) as proc:
        success = False
        received = 0
        try:
            for line in proc.stdout:
                if line.startswith("RESULT "):
                    print(json.dumps(read_sample(share,received,line)),flush=True)
                    received += 1
                elif line.strip()=="MEASURED":
                    success = received == (4 if args.host_workers is not None else 2)
                    break
                else:
                    print(line.rstrip(), file=sys.stderr, flush=True)
        finally:
            if proc.poll() is None:
                proc.terminate()
    if not success:
        raise SystemExit("Incomplete guest run")


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kernel",type=str)
    parser.add_argument("--artifacts",type=Path,help="Directory of pinned deno.zip and node.tar.xz")
    parser.add_argument("--launches",type=int,default=30)
    parser.add_argument("--updates",type=int,default=100)
    parser.add_argument("--idle",type=int,default=60)
    parser.add_argument("--reader",choices=["session","paged"],default="session")
    parser.add_argument("--host-workers", type=int, choices=[0,4],
                        help="Run the scheduling comparison with competitors outside the guest")
    args=parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9.+_-]+", args.kernel) or args.kernel in (".", ".."):
        parser.error("Expected a kernel version")
    if min(args.launches, args.updates, args.idle) <= 0 or os.getuid() == 0:
        parser.error("Use positive counts and run as an unprivileged user")
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        run(args, Path(tmp))
