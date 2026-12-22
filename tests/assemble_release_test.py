import hashlib
from http.client import HTTPConnection
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from assemble_release import check_layer, checksums, setup, verify_files
from serve_bundle import server


class LocalRelease(unittest.TestCase):
    def test_signed_digest_covers_exactly_the_files_supplied(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            src = root / "input"
            src.write_bytes(b"original")
            kit = root / "kit"
            setup(kit, {"demo/test": src})
            entries = checksums(kit)
            expected = hashlib.sha256(entries).hexdigest()
            listing = kit / "SHA256SUMS"
            listing.write_bytes(entries)
            verify_files(kit, expected)
            with self.assertRaisesRegex(ValueError, "digest"):
                verify_files(kit, "1"*64)
            setup(kit / "other", {"extra": src})
            with self.assertRaisesRegex(ValueError, "extra"):
                verify_files(kit, expected)
            (kit / "other/extra").unlink()
            (kit / "demo/test").write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "modified"):
                verify_files(kit, expected)
            listing.write_bytes(checksums(kit))
            with self.assertRaisesRegex(ValueError, "digest"):
                verify_files(kit, expected)

    def test_does_not_follow_links_or_replace_a_release(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            file = root / "input"
            file.write_text("public")
            link = root / "link"
            link.symlink_to(file)
            out = root / "release"
            setup(out, {"demo/file": file})
            with self.assertRaises(FileExistsError):
                setup(out, {"demo/file": link})
            self.assertEqual(checksums(out), (hashlib.sha256(b"public").hexdigest() + "  demo/file\n").encode())
            with self.assertRaises(ValueError):
                setup(root / "unsafe", {"demo/file": link})
            (out / "fake").symlink_to(file)
            with self.assertRaises(ValueError):
                checksums(out)

    def test_upgrade_uses_the_port_registered_for_rebuilds(self):
        with TemporaryDirectory() as folder:
            out = Path(folder)
            native = out / "native"
            native.mkdir()
            (native / "hoardarr.policy").write_text("")
            digest = "9"*64
            script = native / "hoardarr.sh"
            script.write_text("#!/usr/bin/env bash\n"
                              "HOARDARR_BUNDLE_URL='http://host.lima.internal:18765/runtime.tar.gz'\n"
                              "HOARDARR_BUNDLE_SHA256='" + digest + "'\n" +
                              (ROOT / "deploy/devvm/hoardarr-layer.sh").read_text())
            setup(out / "compose", {f: ROOT / "deploy/compose" / f for f in
                                    ("compose.yaml", ".env.example", "gluetun-auth.example.toml")})
            check_layer(out, dict(runtime=digest))
            with self.assertRaisesRegex(ValueError, "pin this runtime"):
                check_layer(out, dict(runtime="0"*64))
            script.write_text(script.read_text().replace("18765", "18766"))
            with self.assertRaisesRegex(ValueError, "registered port"):
                check_layer(out, dict(runtime=digest))

    def test_loopback_has_one_checked_file(self):
        with TemporaryDirectory() as folder:
            bundle = Path(folder) / "runtime.tar.gz"
            data = b"public demo"
            bundle.write_bytes(data)
            with self.assertRaises(ValueError):
                server(bundle,"0"*64)
            with server(bundle,hashlib.sha256(data).hexdigest(),0) as httpd:
                host,port = httpd.server_address
                self.assertEqual(host,"127.0.0.1")
                def fetch(path):
                    t=Thread(target=httpd.handle_request,daemon=True)
                    t.start()
                    conn=HTTPConnection(host,port,timeout=4)
                    try:
                        conn.request("GET",path)
                        res=conn.getresponse()
                        return res.status,res.read()
                    finally:
                        conn.close()
                        t.join(4)
                self.assertEqual(fetch("/runtime.tar.gz"), (200,data))
                self.assertEqual(fetch("/")[0],404)
                self.assertEqual(fetch("/hoardarr.sh")[0],404)
                bundle.write_bytes(b"changed")
                self.assertEqual(fetch("/runtime.tar.gz")[0],409)


if __name__ == "__main__":
    unittest.main()
