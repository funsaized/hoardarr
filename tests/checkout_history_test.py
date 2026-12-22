"""Exercise the opaque, no-overwrite handoff without a guest or an existing account."""
import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest

tool = runpy.run_path(str(Path(__file__).resolve().parents[1]/"deploy/devvm/checkout_history.py"))
capture, restore = tool["capture"], tool["restore"]


class Handoff(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name).resolve()
        self.archive = root/"transfer"
        self.project = root/"project"
        self.checkout = root/"checkout"
        for name in tool["BINDINGS"]:
            item = self.project/name
            item.parent.mkdir(parents=True, exist_ok=True)
            item.write_bytes(name.encode())
        self.files = {tool["TRACKER"]:b"opaque", tool["TRACKER"]+"-wal":b"opaque journal",
                      ".swamp/outputs/fixture/method/test.log":b"output",
                      ".swamp/_output_summaries/v1/test.ndjson":b"summary"}
        for name, content in {**self.files, "cli/main.ts":b"old code",
                              ".swamp/bundles/model.js":b"old behavior",
                              ".swamp/run_tracker.db-shm":b"transient"}.items():
            path = self.checkout/name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
        capture(self.project, self.checkout, self.archive)
        self.sha = tool["digest"](self.archive/"manifest.json")
        self.checkout.rename(root/"old")
        (self.checkout/".swamp").mkdir(parents=True)

    def apply(self):
        restore(self.project, self.checkout, self.archive, self.sha)

    def test_opaque(self):
        self.apply()
        result = {str(path.relative_to(self.checkout)):path.read_bytes()
                  for path in self.checkout.rglob("*") if path.is_file()}
        self.assertEqual(result, self.files)
        with self.assertRaisesRegex(RuntimeError, "already exists"):
            self.apply()

    def test_newer_checkout(self):
        target=self.checkout/tool["TRACKER"]
        target.write_bytes(b"newer history")
        with self.assertRaisesRegex(RuntimeError, "already exists"):
            self.apply()
        self.assertEqual(target.read_bytes(), b"newer history")

    def test_other_installation(self):
        (self.project/tool["BINDINGS"][0]).write_bytes(b"moved")
        with self.assertRaisesRegex(RuntimeError, "Stale"):
            self.apply()
        self.assertFalse((self.checkout/tool["TRACKER"]).exists())

    def test_links(self):
        (self.checkout/".swamp/outputs").symlink_to(self.project)
        with self.assertRaisesRegex(RuntimeError, "already exists"):
            self.apply()

    def test_archive_changed(self):
        with (self.archive/"checkout.tar").open("ab") as out:
            out.write(b"unexpected")
        with self.assertRaisesRegex(RuntimeError, "archive changed"):
            self.apply()
        self.assertEqual(list((self.checkout/".swamp").iterdir()), [])

    def test_manifest_changed(self):
        payload=self.archive/"manifest.json"
        saved=json.loads(payload.read_bytes())
        saved["roots"][1]["files"][1]["sha256"]="a"*64
        payload.write_text(json.dumps(saved))
        with self.assertRaisesRegex(RuntimeError, "Wrong recovery manifest"):
            self.apply()
        self.sha=hashlib.sha256(payload.read_bytes()).hexdigest()
        with self.assertRaisesRegex(RuntimeError, "checksum differs"):
            self.apply()
        self.assertFalse((self.checkout/tool["TRACKER"]).exists())

    def test_unexpected_names(self):
        for name in [".swamp/run_tracker.db.bad", ".swamp/outputs/../config", "/tmp/out", "a//b"]:
            with self.assertRaises(RuntimeError):
                tool["retained"](name)


if __name__=="__main__":
    unittest.main()
