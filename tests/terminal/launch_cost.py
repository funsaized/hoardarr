"""Compare entry costs with no Swamp service or listener. Never a cold-library measurement."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import random
import shutil
import socket
import subprocess
import tempfile

from benchmark import quantiles, metrics
from shared import ROOT, clock
from stability import competition, foreground, pressure
from startup import Probe

VARIANTS = ("stock", "bundle", "cache-bundle", "lite-bundle", "standalone")


def prepare(work):
    """Compile for exactly one new socket. Never grant network access to other endpoints."""
    app = ROOT/"terminal"
    pins = json.loads((ROOT/"deploy/devvm/pins.json").read_text())
    version = pins["deno"]["version"]
    runtime = Path(os.environ["DENO_DIR"])/"dl/release"/("v"+version)/"denort-x86_64-unknown-linux-gnu.zip"
    assert hashlib.sha256(runtime.read_bytes()).hexdigest() == pins["swamp"]["derivative"]["denortSha256"]
    assert subprocess.check_output(["deno","--version"],text=True).splitlines()[0].split()[1] == version
    fixture = work/"tests/terminal/fixtures"
    fixture.mkdir(parents=True)
    shutil.copy(ROOT/"tests/terminal/fixtures/friday.json", fixture)
    shutil.copy(app/"session.mjs", work)
    bundle = work/"shared.mjs"
    executable = work/"compiled"
    target = work/"sample"
    subprocess.run(["deno","bundle","--no-config","--no-lock","--no-remote","--no-npm",
                    "--external=./session.mjs","--platform","deno","--minify","--output",bundle,
                    app/"main.mjs"], check=True)
    subprocess.run(["deno","compile","--no-config","--no-lock","--no-npm","--no-code-cache",
                    "--cached-only","--no-check","--no-prompt","--allow-run",
                    "--allow-read="+str(work),"--allow-write="+str(work),"--allow-net=unix:"+str(target),
                    "--allow-env=HOARDARR_SYNC,SSH_TTY,NO_COLOR,COLORTERM,TERM","--allow-sys=uid",
                    "--output",executable,bundle],check=True)
    original = (app/"hoardarr").read_text()
    invocation = '"${runtime[@]}" "${BASH_SOURCE[0]%/*}/main.mjs"'
    assert original.count(invocation) == 1
    commands = {}
    for name in VARIANTS:
        folder = work/name
        folder.mkdir()
        shutil.copy(app/"light.json",folder)
        for file in app.glob("*.mjs"):
            shutil.copy(file,folder)
        wrapper = original
        if name == "standalone":
            wrapper = wrapper.replace(invocation,str(executable))
        if "bundle" in name:
            shutil.copy(bundle,folder/"main.mjs")
        if name == "cache-bundle":
            wrapper = wrapper.replace(" --no-code-cache","")
        elif name == "lite-bundle":
            wrapper = wrapper.replace("deno run ","deno run --v8-flags=--lite-mode ")
        path = folder/"hoardarr"
        path.write_text(wrapper)
        path.chmod(0o700)
        commands[name] = f"{path} --socket {target} --motion Skip 2>{work}/diagnostic\r".encode()
    return commands


def measure(commands, count):
    trials = {name:[] for name in VARIANTS}
    before = pressure()
    p = Probe()
    try:
        for i in range(count):
            order = list(commands)
            random.Random(1473121+i).shuffle(order)
            for name in order:
                p.armed = False
                start = clock()
                os.write(p.fd,commands[name])
                while not p.armed:
                    assert clock()-start < 3 and p.pump(.1)
                armed = clock()
                os.write(p.fd,b"/x")
                p.wait("› x▌",1)
                seen = clock()
                assert p.vt.text().count("› x▌") == 1
                trials[name].append(dict(armed=round(1000*(armed-start),3),
                                         echo=round(1000*(seen-start),3),
                                         **foreground(p.fd), private_KiB=metrics(os.tcgetpgrp(p.fd))[1]))
                os.write(p.fd,b"\x04")
                p.shell()
    finally:
        p.close()
    return dict(cpus=sorted(os.sched_getaffinity(0)),load=os.getloadavg(),
                delta={k:v-before[k] for k,v in pressure().items()},trials=trials,
                measurements={name:{k:quantiles([row[k] for row in rows]) for k in rows[0]}
                              for name,rows in trials.items()})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--launches",type=int,default=60)
    args = parser.parse_args()
    assert __debug__ and args.launches > 0 and os.getuid() != 0
    assert {name for _,name in socket.if_nameindex()} <= {"lo"}
    with tempfile.TemporaryDirectory(dir="/tmp",prefix="t-config-") as folder:
        variants = prepare(Path(folder))
        for jobs in (0,4):
            with competition(jobs):
                print(json.dumps(dict(competitors=jobs,**measure(variants,args.launches))),flush=True)
