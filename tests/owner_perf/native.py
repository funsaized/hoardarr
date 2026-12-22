"""Guest and fixture helpers for isolated terminal qualification."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import shlex
import subprocess as sp

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
REFERENCE = "ecae58eb917b15d033e6d3e194aa4c0f41df8341ff9884026bd88cd4e6a4022b"
PUBLIC_EXPORT = "7475a1e5a8f24ee41fe88fd2166bfdf0524304647fba9c51df7d94a2b16eea70"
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
    def __init__(self, project, env, layer):
        assert not os.geteuid() == 0 and __debug__
        assert project == project.resolve() and project.parent == ROOT / "dist"
        assert re.fullmatch(r"/[a-zA-Z0-9_./-]+/dist/p[a-z0-9]+", str(project))
        assert re.fullmatch(r"hoardarr-perf-[a-z0-9]+", layer)
        self.project, self.vm, self.layer = project, env, layer
        suffix = hashlib.sha1(str(project).encode()).hexdigest()[:14]
        self.name = f"devvm-{project.name}-{suffix}"
        self.ssh = Path(env["DEVVM_LIMA_HOME"]) / self.name / "ssh.config"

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

    def connect(self):
        self.verify()
        return ["ssh", "-T", "-o", "ForwardAgent=no", "-o", "BatchMode=yes", "-F", str(self.ssh)]

    def shell(self, script, **kwargs):
        remote = (
            "cd " + shlex.quote(str(self.project)) + " && test -f tests/qualification-only && " + script
        )
        return sp.run(
            [*self.connect(), "lima-" + self.name, remote], env=self.vm, check=True, **kwargs
        )

    def stop(self):
        self.verify()
        sp.run(["devvm", "stop", "--here", "--no-input"], env=self.vm, cwd=self.project, check=True)
