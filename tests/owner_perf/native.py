"""Isolated native comparison. Only the two local board HTTP sockets are forwarded."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess as sp
import tarfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
REFERENCE = "ecae58eb917b15d033e6d3e194aa4c0f41df8341ff9884026bd88cd4e6a4022b"
PUBLIC_EXPORT = "7475a1e5a8f24ee41fe88fd2166bfdf0524304647fba9c51df7d94a2b16eea70"
EPOCH = 1797066589000
PIXEL = "/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYzLjI0LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABgEBAQAAAAAAAAAAAAAAAAAAAAUQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAwACADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCOAVE0AAAAAAAAAB//2Q=="


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def verify_reference(root):
    manifest = root.with_suffix(".sha256")
    assert digest(manifest) == REFERENCE
    indexed = set()
    for line in manifest.read_text().splitlines():
        checksum, relative = line.split("  ", 1)
        path = root / relative
        assert path.resolve().is_relative_to(root) and not path.is_symlink()
        assert digest(path) == checksum
        indexed.add(path)
    assert indexed == {p for p in root.rglob("*") if p.is_file()}
    return len(indexed)


def frozen_modules(reference):
    """Include the frozen board's non-TypeScript dependencies without copying its runtime."""
    for group in ("src", "deploy/board", "extensions/models"):
        yield from sorted((reference / group).rglob("*.ts"))
    yield reference / "deploy/board/reference.js"
    yield reference / "deploy/board/operations.json"
    yield reference / "deploy/devvm/pins.json"


def prepare(project, application):
    name = project.name
    assert project.parent == ROOT / "dist" and re.fullmatch(r"p[a-z0-9]+", name)
    project.mkdir(mode=0o700, exist_ok=False)
    scripts = project / "tests"
    dst = scripts / "owner_perf"
    dst.mkdir(parents=True)
    # Smoke-test each image against the contracts it actually shipped.
    # In particular Astra's old receipt frame did not carry the manifest.
    # The timed driver, independent authority and fixture below are shared.
    for name in (
        "native_config.ts",
        "stats_browser.js",
        "stats_timing.js",
        "owner_image.sh",
        "owner_socket.py",
        "owner_server.ts",
        "owner_fixture.ts",
        "owner_browser.cjs",
        "owner_switch.ts",
        "owner_recovery.cjs",
    ):
        shutil.copy2(application / "tests" / name, scripts / name)
    shutil.copy2(HERE.parent / "owner_demo_browser.cjs", scripts)
    for name in (
        "completion.sh",
        "seed.ts",
        "source.ts",
        "session.ts",
        "delta.ts",
        "lifecycle.py",
        "units.ts",
        "agreement.ts",
        "trace.py",
        "authority.py",
        "control.py",
        "provider.py",
        "guest.sh",
        "units.sh",
    ):
        shutil.copy2(HERE / name, dst / name)
    (project / "epoch").write_text(str(EPOCH) + "\n")
    (project / "pixel.jpg").write_bytes(base64.b64decode(PIXEL))
    package = Path(
        sp.check_output(["node", "-p", 'require.resolve("playwright")'], text=True).strip()
    ).parent
    assert package.name == "playwright"
    with tarfile.open(project / "playwright.tar", "w") as archive:
        archive.add(package, "playwright")


def cli_env(data, config, lima):
    env = {
        k: v
        for k, v in os.environ.items()
        if k in ("PATH", "HOME", "LANG", "TZ", "USER", "LOGNAME", "XDG_RUNTIME_DIR")
    }
    env.update(
        DEVVM_LIMA_HOME=str(lima),
        XDG_CONFIG_HOME=str(config),
        XDG_DATA_HOME=str(data),
        DEVVM_UBUNTU_RELEASE="release-20261016",
        DEVVM_NO_RELEASE_CHECK="1",
        TMPDIR="/tmp",
    )
    return env


class Appliance:
    def __init__(self, project, env, layer, port, size, variant):
        assert not os.geteuid() == 0 and __debug__
        assert project == project.resolve() and project.parent == ROOT / "dist"
        assert re.fullmatch(r"/[a-zA-Z0-9_./-]+/dist/p[a-z0-9]+", str(project))
        assert re.fullmatch(r"hoardarr-perf-[a-z0-9]+", layer)
        assert 19000 <= port <= 19999 and size in (500, 5000)
        assert variant in ("baseline", "candidate")
        self.project, self.vm, self.layer, self.port, self.size, self.variant = (
            project,
            env,
            layer,
            port,
            size,
            variant,
        )
        suffix = hashlib.sha1(str(project).encode()).hexdigest()[:14]
        self.name = f"devvm-{project.name}-{suffix}"
        self.ssh = Path(env["DEVVM_LIMA_HOME"]) / self.name / "ssh.config"
        self.tunnel = None

    def verify(self):
        rows = sp.check_output(
            ["devvm", "ls"], env=self.vm, cwd=self.project, text=True
        ).splitlines()
        assert (
            sum(
                r.split()
                == [self.name, "Running", self.layer, "-", "off", "none", "-", str(self.project)]
                for r in rows
            )
            == 1
        )
        assert (
            self.ssh.is_file()
            and not self.ssh.is_symlink()
            and self.ssh.stat().st_uid == os.getuid()
        )
        return self

    def browser_env(self):
        self.verify()
        return dict(
            PERF_CONFIG=str(self.ssh),
            PERF_GUEST="lima-" + self.name,
            PERF_PROJECT=str(self.project),
        )

    def connect(self):
        self.verify()
        return ["ssh", "-T", "-o", "ForwardAgent=no", "-o", "BatchMode=yes", "-F", str(self.ssh)]

    def shell(self, script, **kwargs):
        remote = (
            "cd " + shlex.quote(str(self.project)) + " && test -f tests/owner_image.sh && " + script
        )
        return sp.run(
            [*self.connect(), "lima-" + self.name, remote], env=self.vm, check=True, **kwargs
        )

    def boot(self, application=ROOT):
        if self.variant == "baseline":
            assert verify_reference(application) == 340
        else:
            assert application == ROOT
        prepare(self.project, application)
        with (self.project / "boot.log").open("xb") as log:
            sp.run(
                [
                    "devvm",
                    "--here",
                    "--layers",
                    self.layer,
                    "--tools",
                    "none",
                    "--agents",
                    "none",
                    "--network",
                    "none",
                    "--ports",
                    "none",
                    "--cpus",
                    "4",
                    "--memory",
                    "4",
                    "--no-devcontainer",
                    "--no-git-protect",
                    "--no-input",
                    "--verbose",
                ],
                stdin=sp.DEVNULL,
                stdout=log,
                stderr=sp.STDOUT,
                cwd=self.project,
                env=self.vm,
                check=True,
            )
        self.verify()

    def login(self):
        # Never place a login in the project, image, environment, command or log.
        # Verify both the inventory and the guest before streaming to no-swap RAM.
        self.shell(
            "test ! -e /etc/hoardarr/instance.json && test ! -e /run/astra-auth && "
            # Lima may advertise an IPv6 next hop on the host-only link.
            # No default IPv4 route or routable IPv6 address is needed here.
            "command -v ip >/dev/null && "
            'route=$(ip -4 route show default) && test -z "$route" && '
            'v6=$(ip -6 -o address show scope global) && test -z "$v6" && '
            'test -z "$(swapon --show)" && test "$(findmnt -n -o FSTYPE -T /run)" = tmpfs'
        )
        auth = Path.home() / ".config/swamp"
        files = ("auth.json", "auth_verified.json")
        with io.BytesIO() as data:
            with tarfile.open(fileobj=data, mode="w") as archive:
                for name in files:
                    path = auth / name
                    assert (
                        not path.is_symlink()
                        and path.is_file()
                        and path.stat().st_uid == os.getuid()
                    )
                    archive.add(path, name, recursive=False)
            self.shell(
                "set -eu; umask 077; test ! -e /etc/hoardarr/instance.json; "
                'test -z "$(swapon --show)"; test "$(findmnt -n -o FSTYPE -T /run)" = tmpfs; '
                'test ! -e /run/astra-auth; sudo -n install -d -m 700 -o "$(id -u)" -g "$(id -g)" /run/astra-auth; '
                "tar --no-same-owner -xf - -C /run/astra-auth auth.json auth_verified.json; "
                "chmod 600 /run/astra-auth/auth.json /run/astra-auth/auth_verified.json",
                input=data.getvalue(),
                stdout=sp.DEVNULL,
                stderr=sp.DEVNULL,
            )

    def forward(self):
        assert self.tunnel is None
        self.tunnel = sp.Popen(
            [
                *self.connect(),
                "-N",
                "-S",
                "none",
                "-o",
                "ControlMaster=no",
                "-o",
                "ExitOnForwardFailure=yes",
                "-L",
                f"127.0.0.1:{self.port}:/run/hoardarr-board/http.sock",
                "lima-" + self.name,
            ],
            env=self.vm,
            stdin=sp.DEVNULL,
            stderr=sp.DEVNULL,
        )
        try:
            self.tunnel.wait(timeout=0.5)
            raise RuntimeError("Local board tunnel unavailable")
        except sp.TimeoutExpired:
            pass

    def disconnect(self):
        if self.tunnel:
            self.tunnel.terminate()
            self.tunnel.wait(timeout=10)
            self.tunnel = None

    def provision(self):
        self.login()
        self.shell(
            "TEST_PRIVATE_SOCKET=1 bash tests/owner_image.sh >image.log 2>&1 && "
            f"bash tests/owner_perf/guest.sh {self.size} seed >seed.log 2>&1"
        )
        self.units()
        assert self.control("configure")["valid"]
        self.forward()

    def units(self):
        self.shell(f"bash tests/owner_perf/units.sh {self.size} {self.port} >>units.log 2>&1")

    def control(self, op, **params):
        r = self.shell(
            f"python3 -u tests/owner_perf/control.py {self.size}",
            input=json.dumps(dict(op=op, **params)) + "\n",
            text=True,
            capture_output=True,
        )
        value = json.loads(r.stdout)
        if "error" in value:
            raise RuntimeError("Guest operation " + op + " failed: " + value["error"])
        return value

    def trace(self, out, seconds):
        assert 0 < seconds <= 86400
        with out.open("xb") as file:
            self.shell(f"python3 tests/owner_perf/trace.py {seconds}", stdout=file)

    def lifecycle(self):
        assert self.variant == "candidate"
        result = self.shell(
            f"python3 tests/owner_perf/lifecycle.py {self.size} {self.port} </dev/null",
            capture_output=True,
        )
        return json.loads(result.stdout)

    def completion(self):
        result = self.shell(
            "bash tests/owner_perf/completion.sh", capture_output=True, timeout=1200
        )
        return json.loads(result.stdout)

    def compare_frozen(self, reference):
        """Run both implementations over the same quiescent demo via supported reads."""
        assert self.variant == "candidate" and verify_reference(reference) == 340
        with io.BytesIO() as bundle:
            with tarfile.open(fileobj=bundle, mode="w") as archive:
                for f in frozen_modules(reference):
                    archive.add(f, "oracle/" + str(f.relative_to(reference)), recursive=False)
                for f in (HERE / "model.ts", HERE / "seed.ts", HERE.parent / "owner_fixture.ts"):
                    archive.add(f, "check/" + str(f.relative_to(ROOT)), recursive=False)
            result = self.shell(
                f"source tests/owner_perf/guest.sh {self.size} check; "
                'temp=$(mktemp -d "$root/compare.XXXXXXXX"); '
                'tar --no-same-owner -xf - -C "$temp"; '
                'for name in src deploy extensions; do ln -s "/opt/hoardarr/$name" "$temp/check/$name"; done; '
                'deno run --cached-only --no-config -A "$temp/check/tests/owner_perf/model.ts" '
                '"$temp/oracle" "$repo" "$temp"',
                input=bundle.getvalue(),
                capture_output=True,
                timeout=1200,
            )
        rows = [json.loads(row) for row in result.stdout.splitlines()]
        assert rows[0]["principals"] == 5 and rows[0]["views"] == 60 and rows[0]["denied"] > 0
        assert len(rows[1:-1]) == 9 and all(r["ok"] is True for r in rows[1:-1])
        assert rows[-1] == {"rows": self.size, "recovered": True}
        return dict(**rows[0], **rows[-1], indexed=[r["op"] for r in rows[1:-1]])

    def delta(self, out):
        assert self.variant == "candidate"
        with out.open("xb") as file:
            self.shell(
                f"source tests/owner_perf/guest.sh {self.size} check; "
                'cp tests/owner_perf/{seed,delta}.ts "$root/tests/owner_perf/"; '
                'deno run --cached-only --no-config -A "$root/tests/owner_perf/delta.ts" "$repo" "$n"',
                stdout=file,
            )

    def identity(self):
        files = [
            f"/var/lib/astra-perf-{self.size}/identity.json",
            f"library-{self.size}/state/maintenance/.hoardarr-storage.json",
            f"library-{self.size}/hoardarr.yaml",
        ]
        command = " && ".join(f"test -f {f} && test ! -L {f}" for f in files)
        content = self.shell(
            command + " && sha256sum " + " ".join(files), capture_output=True
        ).stdout
        assert len(content.splitlines()) == len(files)
        return hashlib.sha256(content).hexdigest()

    def agreement(self):
        census = self.census()
        agreement = self.control("agreement", port=self.port)
        assert agreement["ok"] and agreement["views"] == 12
        return dict(census=census, identity=self.identity(), agreement=agreement)

    def census(self):
        sample = self.control("census")
        return {field: sample[field] for field in ("movies", "episodes", "receipts", "pending")}

    def reboot(self):
        self.verify()
        original = self.identity()
        self.disconnect()
        sp.run(
            ["devvm", "restart", "--here", "--no-input"],
            env=self.vm,
            cwd=self.project,
            check=True,
            stdin=sp.DEVNULL,
            stdout=sp.DEVNULL,
        )
        assert self.identity() == original
        self.login()
        self.units()
        assert self.identity() == original
        self.forward()

    def stop(self):
        self.disconnect()
        self.verify()
        sp.run(["devvm", "stop", "--here", "--no-input"], env=self.vm, cwd=self.project, check=True)
