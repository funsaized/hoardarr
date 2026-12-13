#!/usr/bin/env python3
"""Build two sealed appliances, run paired real-browser qualification, keep redacted evidence."""

from __future__ import annotations

import argparse
import contextlib
import http.server
import json
import os
from pathlib import Path
import platform
import secrets
import shutil
import subprocess as sp
import sys
import tempfile
import threading
import time

import bench
import native

ROOT = native.ROOT
HERE = native.HERE
PINS = json.loads((ROOT / "deploy/devvm/pins.json").read_text())
REFERENCE_IMAGE = "fee7c00c9494ec305eb1af11c006c246de138987e8e5fac34d1861b331b3b6c8"


def write(path, value):
    with path.open("x") as out:
        json.dump(value, out, indent=2, sort_keys=True)
        out.write("\n")


def inventory(root):
    # Lima creates deep control sockets. A long build directory easily runs
    # past the AF_UNIX limit. Never borrow the default inventory.
    home = Path.home() / ".cache"
    home.mkdir(exist_ok=True)
    lima = Path(tempfile.mkdtemp(dir=home, prefix="astra-lima-")) / "l"
    assert len(os.fsencode(lima)) <= 46
    data, config = root / "tools", root / "config"
    images = data / "devvm/images"
    images.mkdir(parents=True)
    (config / "devvm/layers").mkdir(parents=True)
    dist = PINS["ubuntu"]
    write(
        images / "ubuntu.json",
        {
            "file": dist["image"],
            "release": dist["release"],
            "digest": "sha256:" + dist["sha256"],
            "pinned": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        },
    )
    env = native.cli_env(data, config, lima)
    assert dist["release"] == env["DEVVM_UBUNTU_RELEASE"]
    (root / "inventory").write_text(str(lima) + "\n")
    sp.run(["devvm", "doctor"], env=env, stdout=sp.DEVNULL, check=True)
    return env


def versions():
    def version(*args):
        return sp.check_output(args, text=True).splitlines()[0].strip()

    info = dict(
        devvm=version("devvm", "--version"),
        os=platform.system(),
        kernel=platform.release(),
        machine=platform.machine(),
        cpuThreads=os.cpu_count(),
        cpus=4,
        memoryGiB=4,
        mount="9p",
        network="none",
        chromium=version(os.getenv("CHROMIUM", "/usr/bin/chromium"), "--version"),
        node=version("node", "--version"),
        playwright=version("node", "-p", 'require("playwright/package.json").version'),
        deno=version("deno", "--version"),
        seed=bench.SEED,
        epoch=native.EPOCH,
        baseline=native.REFERENCE,
        ubuntu=PINS["ubuntu"],
        publicExport=native.PUBLIC_EXPORT,
        completionDriver=native.digest(HERE.parent / "owner_demo_browser.cjs"),
        harness={
            p.name: native.digest(p)
            for p in sorted(HERE.iterdir())
            if p.suffix in {".sh", ".cjs", ".ts", ".py"}
        },
    )
    assert info["devvm"] == PINS["devvm"]["version"]
    assert info["deno"].split()[1] == PINS["deno"]["version"]
    assert info["node"] == "v" + PINS["node"]["version"]
    return info


def artifacts(args, root):
    if args.candidate_artifacts:
        # prepare-layer checks every digest either way.
        return args.candidate_artifacts.resolve(strict=True)
    out = root / "artifacts"
    script = ROOT / "deploy/devvm/build-swamp-reader.py"
    sp.run(
        [
            sys.executable,
            script,
            "--source",
            args.artifacts / "swamp-hoardarr-source.tar.gz",
            "--deno",
            args.artifacts / "deno.zip",
            "--cache",
            args.compiler_cache,
            "--output",
            out,
        ],
        check=True,
    )
    browser = PINS["agentBrowser"]
    for name in (
        "deno.zip",
        "node.tar.xz",
        PINS["chromium"]["archive"],
        browser["archive"],
        browser["wrapperArchive"],
    ):
        shutil.copy2(args.artifacts / name, out / name)
    return out


def package(source, export, inputs, path, port):
    sp.run(
        [
            sys.executable,
            source / "deploy/devvm/prepare-layer.py",
            "--public-export",
            export,
            "--output",
            path,
            "--artifacts",
            inputs,
            "--bundle-url",
            f"http://host.lima.internal:{port}/runtime.tar.gz",
        ],
        check=True,
        stdout=sp.DEVNULL,
    )
    sp.run(
        [sys.executable, source / "deploy/devvm/bundle-manifest.py", "verify", path / "runtime"],
        check=True,
    )
    digest = native.digest(path / "runtime.tar.gz")
    assert f"HOARDARR_BUNDLE_SHA256='{digest}'" in (path / "hoardarr.sh").read_text()
    if source != ROOT:
        assert digest == REFERENCE_IMAGE
    return digest


def build_layer(env, path, layer, port):
    # Never expose the project, even to the build guest. Serve one immutable
    # public bundle, on loopback, for the duration of this DevVM build only.
    root = Path(env["XDG_CONFIG_HOME"]) / "devvm/layers"
    for suffix in (".sh", ".policy"):
        target = root / (layer + suffix)
        assert not target.exists()
        shutil.copyfile(path / ("hoardarr" + suffix), target)
        target.chmod(0o700 if suffix == ".sh" else 0o600)

    class Server(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/runtime.tar.gz":
                self.send_error(404)
                return
            with (path / "runtime.tar.gz").open("rb") as source:
                self.send_response(200)
                self.send_header("Content-Type", "application/gzip")
                self.send_header("Content-Length", str(os.fstat(source.fileno()).st_size))
                self.end_headers()
                shutil.copyfileobj(source, self.wfile)

        def log_message(self, *unused):
            pass

    with http.server.HTTPServer(("127.0.0.1", port), Server) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            with (path / "build.log").open("xb") as log:
                sp.run(
                    ["devvm", "build", layer, "--no-input", "--verbose"],
                    env=env,
                    stdout=log,
                    stderr=sp.STDOUT,
                    stdin=sp.DEVNULL,
                    check=True,
                )
        finally:
            server.shutdown()
            thread.join()


def source_cost(vm, directory):
    directory.mkdir(mode=0o700, exist_ok=True)
    modes = ["source"] + (["session"] if vm.variant == "candidate" else [])
    for mode in modes:
        with (directory / (mode + ".jsonl")).open("xb") as out:
            vm.shell(
                f"bash tests/owner_perf/guest.sh {vm.size} {mode} 2", stdout=out, stderr=sp.DEVNULL
            )
    return directory


def reboot_proof(vm, directory):
    before = vm.agreement()
    write(directory / "before.json", before)
    vm.reboot()
    after = vm.agreement()
    write(directory / "after.json", after)
    for key in ("identity", "census"):
        assert before[key] == after[key]
    assert before["agreement"]["rows"] == after["agreement"]["rows"]


def run_pair(size, env, args, root, *, adverse=False):
    results = root / "samples"
    boards = []
    selected = [
        stage
        for stage in (args.stage or bench.stages())
        if (stage in bench.SECOND_FIXTURE) == adverse
    ]
    if not selected:
        return
    with contextlib.ExitStack() as stack:
        for i, variant in enumerate(("baseline", "candidate")):
            project = ROOT / "dist" / ("p" + secrets.token_hex(3))
            vm = native.Appliance(
                project, env, "hoardarr-perf-" + variant, args.port + i, size, variant
            )
            vm.boot(args.reference if variant == "baseline" else ROOT)
            stack.callback(vm.stop)
            vm.provision()
            boards.append(vm)
            out = results / f"{variant}-{size}"
            out.mkdir(parents=True, exist_ok=adverse)
            seed = "adverse-seed.json" if adverse else "seed.json"
            write(out / seed, dict(**vm.control("census"), **vm.control("fixture")))
            if not args.stage and not adverse:
                source_cost(vm, out)
        assert boards[0].census() == boards[1].census()
        bench.compare(boards, results, selected)
        if adverse:
            # A blocked event stream should not change the starting state of
            # the healthy tests. Require exactly one effect for every save.
            for vm in boards:
                final = vm.census()
                write(results / f"{vm.variant}-{size}" / "adverse-final.json", final)
                if not args.stage or "adverse" in args.stage:
                    assert final["pending"] == 400
            return
        for vm in boards:
            if size == 500 and not args.stage:
                write(results / f"{vm.variant}-{size}" / "completion.json", vm.completion())
            if vm.variant == "candidate":
                path = results / f"{vm.variant}-{size}"
                if not args.stage:
                    write(path / "frozen.json", vm.compare_frozen(args.reference))
                    write(path / "lifecycle.json", vm.lifecycle())
                    vm.delta(path / "delta.jsonl")
                reboot_proof(vm, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, default=ROOT / "dist/astra-perf/baseline")
    parser.add_argument(
        "--public-export",
        type=Path,
        default=os.environ.get("PUBLIC_EXPORT"),
        required="PUBLIC_EXPORT" not in os.environ,
    )
    parser.add_argument(
        "--artifacts",
        type=Path,
        default=os.environ.get("ARTIFACTS"),
        required="ARTIFACTS" not in os.environ,
    )
    parser.add_argument(
        "--compiler-cache", type=Path, default=ROOT / "dist/astra-perf/compile-cache"
    )
    parser.add_argument(
        "--candidate-artifacts", type=Path, help="Reuse verified, already built .2 artifacts"
    )
    parser.add_argument("--port", type=int, default=19201)
    parser.add_argument("--size", type=int, choices=(500, 5000), action="append")
    parser.add_argument(
        "--stage", choices=list(bench.stages()), action="append", help="Diagnostic subset"
    )
    parser.add_argument(
        "--prepare-only", action="store_true", help="Verify and package only, no VMs"
    )
    parser.add_argument(
        "--offline-login",
        action="store_true",
        help="Allow local signed Swamp login only in non-swapping, networkless guest RAM",
    )
    args = parser.parse_args()
    if not args.prepare_only and not args.offline_login:
        parser.error("The real Swamp demo writers require explicit --offline-login")
    if not __debug__ or os.geteuid() == 0 or not 19001 <= args.port <= 19998:
        parser.error("Use an unprivileged Python with assertions enabled and ports 19001–19998")
    os.umask(0o077)
    args.reference = args.reference.resolve(strict=True)
    assert native.verify_reference(args.reference) == 340
    assert native.digest(args.public_export) == native.PUBLIC_EXPORT
    root = Path(tempfile.mkdtemp(prefix="astra-comparison-", dir=ROOT / "dist"))
    print("Private results", root, flush=True)
    write(root / "environment.json", versions())
    images = {}
    # Reproduce public file modes within the private parent. Restore the
    # restrictive umask before creating an inventory or running a writer.
    previous = os.umask(0o022)
    try:
        for name, source, inputs in (
            ("baseline", args.reference, args.artifacts),
            ("candidate", ROOT, artifacts(args, root)),
        ):
            images[name] = package(source, args.public_export, inputs, root / name, args.port - 1)
    finally:
        os.umask(previous)
    write(root / "images.json", images)
    if args.prepare_only:
        return
    if not args.stage:
        for check in ("invalidation", "parity"):
            with (root / (check + ".json")).open("xb") as out:
                sp.run(
                    [
                        "deno",
                        "run",
                        "--cached-only",
                        "--allow-read",
                        HERE / (check + ".ts"),
                        args.reference,
                    ],
                    cwd=ROOT,
                    stdout=out,
                    check=True,
                )
    env = inventory(root)
    for variant in images:
        build_layer(env, root / variant, "hoardarr-perf-" + variant, args.port - 1)
    if not args.stage:
        sp.run(["bash", HERE / "stress.sh", args.reference, root / "stress"], cwd=ROOT, check=True)
    for size in args.size or [500, 5000]:
        run_pair(size, env, args, root)
        run_pair(size, env, args, root, adverse=True)
    if not args.stage and not args.size:
        sp.run([sys.executable, HERE / "report.py", root], check=True)


if __name__ == "__main__":
    main()
