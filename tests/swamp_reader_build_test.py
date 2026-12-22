"""Check reproducible build inputs locally, without fetching or compiling Swamp."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest

BUILDER = Path(__file__).resolve().parents[1] / "deploy/devvm/build-swamp-reader.py"
BUILD = runpy.run_path(str(BUILDER))
PINS = json.loads(BUILDER.with_name("pins.json").read_text())


class SwampBuild(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()

    def test_pins_cover_each_patch(self):
        for variant, fields in (("derivative", ("patch", "sessionPatch")), ("reader", ("patch",))):
            target = PINS["swamp"][variant]
            for field in fields:
                BUILD["verified"](BUILDER.parent / target[field], target[field + "Sha256"])

    def test_reject_unverified_inputs_and_output_overwrites(self):
        file = self.root / "source"
        file.write_bytes(b"original")
        with self.assertRaises(ValueError):
            BUILD["verified"](file, "0" * 64)
        for flags in (["--fetch", "--record"], ["--fetch", "--cache", "."], ["--source", "."]):
            result = subprocess.run([sys.executable, BUILDER, "--output", file, *flags],
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 2, result.stderr)
        with self.assertRaises(FileExistsError):
            BUILD["build"](self.root, SimpleNamespace(output=file))
        self.assertEqual(file.read_bytes(), b"original")

    def test_cache_markers_are_empty_and_never_follow_links(self):
        replay = BUILD["replay_cache_markers"]
        names = PINS["deno"]["compileCacheMarkers"]
        for name in names:
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
        replay(self.root, names)
        replay(self.root, names)
        for name in names:
            self.assertEqual((self.root / name).read_bytes(), b"")
        file = self.root / names[0]
        file.write_bytes(b"keep")
        link = self.root / "npm/link"
        link.symlink_to(self.root)
        for name in (names[0], str(self.root / names[-1]), "npm/package.json",
                     "npm/../.scripts-warned-1", "npm/link/.scripts-warned-2"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                replay(self.root, [name])
        self.assertEqual(file.read_bytes(), b"keep")
        self.assertEqual(list(self.root.glob(".scripts-warned-*")), [])

    def test_source_archive_normalizes_permissions_and_times(self):
        src = self.root / "swamp-source"
        src.mkdir()
        file = src / "main.ts"
        file.write_bytes(b"fixture")
        outputs = []
        for i, mode in enumerate((0o600, 0o644, 0o755)):
            os.utime(file, (i, i))
            file.chmod(mode)
            archive = self.root / f"source-{i}.tar.gz"
            BUILD["source_archive"](src, archive)
            outputs.append(BUILD["digest"](archive))
        self.assertEqual(outputs[0], outputs[1])
        self.assertNotEqual(outputs[1], outputs[2])
