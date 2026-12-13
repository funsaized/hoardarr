import io
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/devvm"))
from public_inputs import export_member, portable_member, runtime_modes


class NativePublicInputs(unittest.TestCase):
    def test_local_compilation_and_analysis_never_ship(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            cache = root / "deno-cache"
            keep = ["npm/registry.npmjs.org/module/file", "dl/esbuild/tool"]
            for name in keep + [
                "gen/file/home/example/private/app.ts.js",
                "dep_analysis_cache_v2",
                "node_analysis_cache_v2",
                "new_local_cache",
            ]:
                file = cache / name
                file.parent.mkdir(exist_ok=True, parents=True)
                file.write_bytes(b"public" if name in keep else b"/home/example")
            for legacy in (False, True):
                buf = io.BytesIO()
                with tarfile.open(fileobj=buf, mode="w") as archive:
                    archive.add(cache, "deno-cache", filter=None if legacy else export_member)
                if not legacy:
                    self.assertNotIn(b"/home/example", buf.getvalue())
                buf.seek(0)
                dest = root / str(legacy)
                with tarfile.open(fileobj=buf) as archive:
                    portable = [m for m in archive if portable_member(m)]
                    if not legacy:
                        self.assertTrue(all(m.uname == m.gname == "root" and m.mtime == 0
                                            for m in portable))
                    archive.extractall(dest, members=portable, filter="data")
                received = dest / "deno-cache"
                self.assertEqual({str(p.relative_to(received)) for p in received.rglob("*")
                                  if p.is_file()}, set(keep))

    def test_modes_independent_of_worktree_and_umask(self):
        with tempfile.TemporaryDirectory() as directory:
            parent = Path(directory)
            outside = parent / "outside"
            outside.touch(mode=0o600)
            runtime = parent / "runtime"
            runtime.mkdir(mode=0o700)
            (runtime / "link").symlink_to(outside)
            for name, mode in [("cli", 0o700), ("file", 0o600), ("archive", 0o664)]:
                file = runtime / name
                file.touch()
                file.chmod(mode)
            runtime_modes(runtime)
            self.assertEqual(runtime.stat().st_mode & 0o777, 0o755)
            self.assertEqual(outside.stat().st_mode & 0o777, 0o600)
            self.assertEqual((runtime / "cli").stat().st_mode & 0o777, 0o755)
            for name in ("file", "archive"):
                self.assertEqual((runtime / name).stat().st_mode & 0o777, 0o644)
