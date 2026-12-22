"""Regression checks for the independent SSH recording verifier."""
from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest

from check_curator import check, ssh_transitions
from check_curator_followup import verify_recordings


HERE = Path(__file__).resolve().parent
CAPTURE = HERE / "milestone6/followup/reserved"
DIAGNOSTIC = "client_loop: send disconnect: Broken pipe\r\n"
CLOSE = "Connection to fixture.invalid closed by remote host.\r\n"


class CuratorRecording(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.capture = self.root / "curator.cast"
        self.lines = (CAPTURE / "curator.cast").read_text().splitlines()

    def variant(self, change):
        with self.capture.open("w") as output:
            print(self.lines[0], file=output)
            for line in self.lines[1:]:
                delay, kind, data = json.loads(line)
                if kind != "o":
                    print(line, file=output)
                    continue
                for part in change(data):
                    if part:
                        print(json.dumps([delay, kind, part]), file=output)
                        delay = 0

    def test_split_close_without_optional_diagnostic(self):
        def split(data):
            text = data.replace(DIAGNOSTIC, "")
            return (text[:7], text[7:]) if CLOSE in text else (text,)

        self.variant(split)
        self.assertNotIn("Broken pipe", self.capture.read_text())
        (self.root / "owner.cast").write_bytes((CAPTURE / "owner.cast").read_bytes())
        result = check(self.root, json.loads((CAPTURE / "oracle.json").read_bytes()), inline=True)
        frames = result["curator"]["frames"]
        self.assertLess(frames["cut"], frames["newConnection"])
        self.assertLess(frames["newConnection"], frames["lookupPin"])

    def test_missing_close_wrong_session_or_stale_screen_fails(self):
        for old, new in ((CLOSE, ""), ("demo $ ", ""), ("/after/connect", "/before/connect"),
                         ("\x1b[?1049h", ""), ("\x1b[2J", "")):
            with self.subTest(old=old):
                self.variant(lambda text: (text.replace(old, new),))
                with self.assertRaises(AssertionError):
                    ssh_transitions(self.capture)

    def test_accepted_references_are_immutable(self):
        approved = json.loads((HERE / "milestone6-followup.json").read_bytes())["recordings"]
        original = deepcopy(approved)
        self.assertEqual(verify_recordings(approved), {
            "committed": {"original": 99, "reconnected": 107},
            "reserved": {"original": 95, "reconnected": 102},
        })
        self.assertEqual(approved, original)
        approved["reserved"]["cells"]["curator"]["frames"]["lookupPin"] += 1
        with self.assertRaises(AssertionError):
            verify_recordings(approved)
