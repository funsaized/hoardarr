from pathlib import Path
import tempfile
import unittest

from release_evidence import seal, verify


class Evidence(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.inputs = self.root / "in"
        self.inputs.mkdir()
        self.out = self.root / "out"
        self.names = ["raw/one.cast", "measurements/results.json", "logs/empty"]
        for name in self.names:
            file = self.inputs / name
            file.parent.mkdir()
            file.write_bytes(b"" if name.endswith("empty") else b"\x00\xff\n")
        self.ids = dict.fromkeys(["runtime", "demo", "source", "compose"], "a"*64)

    def build(self):
        return seal(self.out, 7, self.ids, [("proof", self.inputs, n) for n in self.names])

    def test_exact_bytes_no_overwrite(self):
        result = self.build()
        self.assertEqual(result["files"], 3)
        self.assertEqual(result["groups"], {"proof": 3})
        for name in self.names:
            self.assertEqual((self.out/name).read_bytes(), (self.inputs/name).read_bytes())
        with self.assertRaises(FileExistsError):
            self.build()
        with self.assertRaisesRegex(ValueError, "Index changed"):
            verify(self.out, "b"*64)

    def test_equally_long_changed_file_and_extra_files_rejected(self):
        sha = self.build()["sha256"]
        file = self.out / "extra"
        file.touch()
        with self.assertRaisesRegex(ValueError, "Missing or extra"):
            verify(self.out, sha)
        file.unlink()
        (self.out/self.names[0]).write_bytes(b"new")
        with self.assertRaisesRegex(ValueError, "Changed evidence"):
            verify(self.out, sha)

    def test_no_traversal_or_hidden_credentials(self):
        for i, name in enumerate(["/absolute", "../in/logs/empty", "logs//empty", ".env", ".swamp/config"]):
            with self.assertRaisesRegex(ValueError, "Unsafe"):
                seal(self.root / str(i), 8, self.ids, [("series", self.inputs, name)])

    def test_no_directory_or_file_symlinks(self):
        (self.inputs / "link").symlink_to(self.inputs/"raw", target_is_directory=True)
        (self.inputs / "cast").symlink_to(self.inputs/self.names[0])
        for i, name in enumerate(["link/one.cast", "cast"]):
            with self.assertRaisesRegex(ValueError, "symlink"):
                seal(self.root / str(i), 8, self.ids, [("series", self.inputs, name)])

    def test_duplicate_labels_rejected(self):
        self.names.append(self.names[0])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            self.build()


if __name__ == "__main__":
    unittest.main()
