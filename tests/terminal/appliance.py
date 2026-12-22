"""Build and test an isolated terminal appliance. Never provision an installation."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess as sp
import sys
import time
from terminal_readers import reader_argument

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tests/owner_perf"))
import native
import qualify

PINS = qualify.PINS


def launch_env(work):
    assert work.parent == ROOT / "dist" and work.stat().st_uid == os.getuid()
    assert work.stat().st_mode & 0o777 == 0o700
    inventory = Path((work / "inventory").read_text().strip())
    assert inventory.name == "l" and inventory.parent.name.startswith("astra-lima-")
    assert inventory.parent.parent == Path.home() / ".cache" and inventory.resolve() == inventory
    return native.cli_env(work / "tools", work / "config", inventory)


def build(args):
    work = args.work
    if not work.exists():
        work.mkdir(mode=0o700)
        env = qualify.inventory(work)
        with (work / "base.log").open("xb") as log:
            sp.run(["devvm", "build", "base", "--no-input", "--verbose"], env=env, cwd=work,
                   stdout=log, stderr=sp.STDOUT, check=True)
    env = launch_env(work)
    assert native.digest(args.export) == native.PUBLIC_EXPORT
    assert sp.check_output(["devvm", "--version"], env=env, text=True).strip() == PINS["devvm"]["version"]
    ident = secrets.token_hex(4)
    layer = "hoardarr-perf-" + ident
    stage = work / ident
    stage.mkdir(mode=0o700)
    inputs = stage / "inputs"
    inputs.mkdir()
    for name in ("deno.zip", "node.tar.xz", PINS["agentBrowser"]["archive"],
                 PINS["agentBrowser"]["wrapperArchive"], PINS["chromium"]["archive"]):
        shutil.copyfile(args.artifacts / name, inputs / name)
    for suffix in ("", "-source.tar.gz"):
        shutil.copy(args.native / ("swamp-hoardarr" + suffix), inputs / ("swamp-hoardarr" + suffix))
        shutil.copy(args.companion / ("swamp-hoardarr" + suffix), inputs / ("swamp-reader" + suffix))
    shutil.copy(args.official, inputs / "swamp-official")
    # Verify every digest in prepare-layer, then the resulting sealed manifest.
    out = stage / "bundle"
    with socket.socket() as probe:
        # The installed host lifecycle serves the pinned bundle on this port.
        # Ordinary experiments use ephemeral ports and never contend with it.
        probe.bind(("127.0.0.1", 18765 if args.release_port else 0))
        port = probe.getsockname()[1]
    sp.run([sys.executable, ROOT / "deploy/devvm/prepare-layer.py", "--public-export", args.export,
            "--artifacts", inputs, "--output", out, "--terminal-qualification",
            "--bundle-url", f"http://host.lima.internal:{port}/runtime.tar.gz"], check=True)
    sp.run([sys.executable, ROOT / "deploy/devvm/bundle-manifest.py", "verify", out / "runtime"], check=True)
    digest = native.digest(out / "runtime.tar.gz")
    assert f"HOARDARR_BUNDLE_SHA256='{digest}'" in (out / "hoardarr.sh").read_text()
    qualify.build_layer(env, out, layer, port)
    meta = dict(layer=layer, runtime=digest, manifest=native.digest(out / "runtime/bundle-manifest.json"),
                devvm=PINS["devvm"]["version"], lima=PINS["lima"], ubuntu=PINS["ubuntu"],
                export=native.PUBLIC_EXPORT, qualification=True)
    qualify.write(stage / "image.json", meta)
    print(json.dumps(meta))



def replica(args):
    """Reserve a new, empty fixture project for an already qualified layer."""
    launch_env(args.work)
    assert re.fullmatch(r"[a-f0-9]{8}", args.id)
    source = args.work / args.id
    meta = json.loads((source / "image.json").read_text())
    assert meta.get("qualification") is True and meta["layer"] == "hoardarr-perf-" + args.id
    assert native.digest(source / "bundle/runtime.tar.gz") == meta["runtime"]
    assert native.digest(source / "bundle/runtime/bundle-manifest.json") == meta["manifest"]
    assert native.digest(source / "inputs/swamp-official") == PINS["swamp"]["sha256"]
    ident = secrets.token_hex(4)
    stage = args.work / ident
    stage.mkdir(mode=0o700)
    (stage / "inputs").mkdir(mode=0o700)
    shutil.copy(source / "inputs/swamp-official", stage / "inputs/swamp-official")
    qualify.write(stage / "image.json", dict(meta, replica_of=args.id))
    print(json.dumps(dict(id=ident, layer=meta["layer"], runtime=meta["runtime"])))


def machine(args):
    assert re.fullmatch(r"[a-f0-9]{8}", args.id)
    meta = json.loads((args.work / args.id / "image.json").read_text())
    project = ROOT / "dist" / ("p" + args.id)
    base = meta.get("replica_of", args.id)
    assert re.fullmatch(r"[a-f0-9]{8}",base) and meta["layer"] == "hoardarr-perf-" + base
    if base != args.id:
        original = json.loads((args.work / base / "image.json").read_text())
        assert original["qualification"] is True and meta == dict(original,replica_of=base)
    return native.Appliance(project, launch_env(args.work), meta["layer"])


def drivers(project):
    # Only test drivers and a VT emulator travel via the fixture project.
    # All executable application code is sealed into the image.
    for pat in ("tests/terminal/*.py", "tests/terminal/appliance.sh", "tests/terminal/*.ts", "tests/terminal/session.mjs",
                "tests/native_config.ts", "tests/owner_perf/native.py", "tests/owner_perf/*.ts"):
        for source in ROOT.glob(pat):
            target = project / source.relative_to(ROOT)
            target.parent.mkdir(parents=True, exist_ok=True)
            assert source.is_file() and not source.is_symlink() and target.resolve() == target
            shutil.copy(source, target)


def transport(project):
    # Test peer only. The pinned image has OpenSSH and tmux but no libssh
    # headers. Give the peer its own search path, never the CLI or renderer.
    dest = project / "tests/terminal/transport"
    dest.mkdir(mode=0o700, exist_ok=True)
    assert dest.resolve() == dest and dest.stat().st_uid == os.getuid()
    peer = dest / "peer"
    sp.run(["cc", "-Wall", "-Wextra", "-Werror", ROOT / "tests/terminal/ssh_peer.c",
            "-o", peer, "-Wl,--disable-new-dtags,-rpath,$ORIGIN", "-lssh", "-lutil"], check=True)
    for line in sp.check_output(["ldd", peer], text=True).splitlines():
        fields = line.split()
        if len(fields) < 3 or fields[1] != "=>":
            continue
        name, source = fields[0], Path(fields[2])
        if not name.startswith(("libssh.", "libcrypto.", "libbrotli", "libzstd.", "libz.")):
            continue
        target = dest / name
        if source == target:
            continue
        assert source.is_absolute() and source.name == name and target.resolve() == target
        shutil.copy(source, target)
    assert list(dest.glob("libssh.so.*"))


def boot(args):
    vm = machine(args)
    vm.project.mkdir(mode=0o700, exist_ok=False)
    project = vm.project
    drivers(project)
    (project / "tests/qualification-only").touch(mode=0o600, exist_ok=False)
    shutil.copy(args.work / args.id / "inputs/swamp-official", project / "swamp-official")
    shutil.copy("/usr/lib/libvterm.so", project / "libvterm.so")
    (project / "login").mkdir(mode=0o700)
    config = Path(os.getenv("SWAMP_CONFIG_DIR") or
                  Path(os.getenv("XDG_CONFIG_HOME", Path.home()/".config")) / "swamp")
    assert config.is_absolute() and config.is_dir() and not config.is_symlink()
    # Private mount namespace for this QEMU process only. The CLI opens its
    # existing configuration read-only. No provisioning, copying or forwarding.
    with (project / "boot.log").open("xb") as log:
        sp.run(["bwrap", "--dev-bind", "/", "/", "--ro-bind", config, project / "login",
                "--chdir", project, "--", "devvm", "--here", "--layers", vm.layer,
                "--tools", "none", "--agents", "none", "--network", "none", "--ports", "none",
                "--cpus", "4", "--memory", "4", "--no-devcontainer", "--no-git-protect",
                "--no-input", "--verbose"], stdin=sp.DEVNULL, stdout=log, stderr=sp.STDOUT,
               env=vm.vm, cwd=project, check=True)
    vm.verify()
    vm.shell('bash tests/terminal/appliance.sh verify')
    assert not any((project / "login").iterdir())


def package(args):
    vm=machine(args)
    vm.verify()
    drivers(vm.project)
    mode="compatible" if args.compatible else "package"
    vm.shell("bash tests/terminal/appliance.sh measure 500 companion 1 1 0 0 "+mode)


def probe(args):
    vm = machine(args)
    vm.verify()
    drivers(vm.project)
    if args.hint_loss and args.reader != "companion":
        raise ValueError("The hint-loss probe requires the companion")
    if (args.release_clients or args.pressure_pair or args.clients or args.continuity or args.scheduling or args.cpu_check or
            args.hint_loss or args.read_only or args.intake or args.installed or args.daemon_paint) and (args.idle_seconds or args.suite):
        raise ValueError("Use a separate fresh fixture for each test")
    if (args.intake or args.installed or args.daemon_paint) and args.reader != "companion":
        raise ValueError("Intake requires the pinned default reader")
    if args.clients or args.release_clients:
        transport(vm.project)
    assert min(args.launches, args.updates) > 0 and args.idle_seconds >= 0
    mode = ("release" if args.release_clients else "pressure" if args.pressure_pair else "clients" if args.clients else "continuity" if args.continuity
            else "scheduling" if args.scheduling else "cpu" if args.cpu_check
            else "loss" if args.hint_loss else "read-only" if args.read_only
            else "daemon" if args.daemon_paint else "installed" if args.installed else "intake" if args.intake else "service")
    cmd = (f"bash tests/terminal/appliance.sh measure {args.size} {args.reader} "
           f"{args.launches} {args.updates} {args.idle_seconds} {int(args.suite)} {mode}")
    if args.import_seed:
        cmd += " import"
    # All commit, input and paint timestamp pairs are measured inside the VM.
    # Bound cross-host uncertainty separately by the SSH round trip.
    estimates = []
    # Do not include an extra local DevVM status check in the offset bound.
    connection = vm.connect()
    for _ in range(10):
        before = time.time_ns()
        remote = int(sp.check_output([*connection, "lima-" + vm.name, "date +%s%N"], env=vm.vm))
        after = time.time_ns()
        estimates.append(((after-before)/2e6,(remote-(before+after)/2)/1e6))
    uncertainty, offset = min(estimates)
    print(json.dumps(dict(guest_offset_ms=offset,uncertainty_ms=uncertainty,clock_samples=len(estimates),
                          host_load=os.getloadavg(),host_kernel=os.uname().release,
                          calibration_ms=estimates,
                          clocks="same guest for all timed operations")),flush=True)
    vm.shell(cmd)


def stop(args):
    vm = machine(args)
    vm.stop()
    assert not any((vm.project / "login").iterdir())


if __name__ == "__main__":
    assert __debug__ and os.geteuid() != 0
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    sub = parser.add_subparsers(required=True)
    image = sub.add_parser("build")
    image.add_argument("--release-port", action="store_true",
                       help="Use the host lifecycle's loopback URL in the registered layer")
    for arg in ("export", "artifacts", "native", "companion", "official"):
        image.add_argument("--" + arg, type=Path, required=True)
    image.set_defaults(func=build)
    for label, func in (("replica", replica), ("boot", boot), ("probe", probe), ("package",package), ("stop", stop)):
        cmd = sub.add_parser(label)
        cmd.add_argument("id")
        cmd.set_defaults(func=func)
        if label == "package":
            cmd.add_argument("--compatible",action="store_true",help="Verify the previous dual installation")
        if label == "probe":
            cmd.add_argument("size", type=int, choices=[500, 5000])
            reader_argument(cmd, "devvm")
            cmd.add_argument("--launches", type=int, default=30)
            cmd.add_argument("--updates", type=int, default=100)
            cmd.add_argument("--idle-seconds", type=int, default=0)
            cmd.add_argument("--suite", action="store_true")
            cmd.add_argument("--import-seed", action="store_true",
                             help="Seed the fresh guest checkout first, import into the empty 9p store, verify all three views before timing")
            mode = cmd.add_mutually_exclusive_group()
            mode.add_argument("--pressure-pair",action="store_true",help="Measure both persistent readers without and with four guest competitors")
            mode.add_argument("--installed", action="store_true",
                              help="Time the sealed broker on a separate uncommissioned demo on 9p")
            mode.add_argument("--daemon-paint",action="store_true",
                              help="Observe paused queue changes from the sealed Torlink on private loopback")
            mode.add_argument("--intake", action="store_true",
                              help="Time episode confirmations against the durable fixture writer")
            mode.add_argument("--read-only", action="store_true",
                              help="Compare the complete Swamp inventory before and after four viewers")
            mode.add_argument("--release-clients", action="store_true",
                              help="Read-only audit, PTYs, expiry and returns. Also test hints and intake with the companion.")
            mode.add_argument("--clients", action="store_true",
                              help="Run encrypted links, opening, typing and four-viewer tests")
            mode.add_argument("--continuity", action="store_true",
                              help="Hold the reader offline through expiry, then park and return")
            mode.add_argument("--scheduling", action="store_true",
                              help="Pair a baseline with four competing guest processes")
            mode.add_argument("--cpu-check", action="store_true",
                              help="Compare process trees with a dedicated cgroup under durable writes")
            mode.add_argument("--hint-loss", action="store_true",
                              help="Suppress change hints and writer notices in the companion fixture")
    args = parser.parse_args()
    args.work = args.work.resolve()
    assert args.work.parent == ROOT / "dist" and re.fullmatch(r"terminal-[a-zA-Z0-9.-]+", args.work.name)
    args.func(args)
