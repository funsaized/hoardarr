"""Check what the dashboard receives when Pi batches several text deltas."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest


spec = importlib.util.spec_from_file_location(
    "resolver", Path(__file__).resolve().parents[1] / "deploy/devvm/pi/resolve.py"
)
resolver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resolver)


class PiStreamTest(unittest.TestCase):
    def test_interrupted_or_oversize_curator_reply_never_finishes(self):
        for delta, message in [
            ('{"kind":"request","title":"Radio Salt"}', 'response unavailable'),
            ('{"kind":"brief","settings":{"acquisition":"automatic"}}', 'response unavailable'),
            ('{"kind":"answer","text":"still typing', 'response unavailable'),
            ('x' * 16001, 'reply size'),
        ]:
            with self.subTest(message=message):
                event = {"type": "message_update",
                         "assistantMessageEvent": {"type": "text_delta", "delta": delta}}
                cmd = [sys.executable, "-c", "import sys; input(); print(sys.argv[1])", json.dumps(event)]
                output = io.StringIO()
                with tempfile.TemporaryDirectory() as cwd, contextlib.redirect_stdout(output):
                    with self.assertRaisesRegex(ValueError, message):
                        resolver.stream_decision(cmd, cwd, {}, "fixture")
                if "still typing" not in delta:
                    self.assertEqual(output.getvalue(), "")

    def test_flushes_visible_answer_and_keeps_request_decisions_private(self):
        for kind in ("answer", "question", "request"):
            with self.subTest(kind=kind):
                parts = ['{"kind":"' + kind + '","text":"First', ' and last words."}']
                events = [
                    {"type": "message_update", "assistantMessageEvent": {"type": "text_delta", "delta": part}}
                    for part in parts
                ]
                text = "".join(parts)
                events.append({"type": "message_end", "message": {
                    "role": "assistant", "content": [{"type": "text", "text": text}]
                }})
                events.append({"type": "agent_end"})
                cmd = [sys.executable, "-c", "import json,sys; assert json.loads(input())=={'type':'prompt','message':'fixture'}; print(sys.argv[1])",
                       "\n".join(map(json.dumps, events))]
                stdout = io.StringIO()
                with tempfile.TemporaryDirectory() as cwd, contextlib.redirect_stdout(stdout):
                    self.assertEqual(resolver.stream_decision(cmd, cwd, {}, "fixture"), text)
                previews = [json.loads(line)["preview"] for line in stdout.getvalue().splitlines()]
                self.assertEqual(previews, [] if kind == "request" else ["First", "First and last words."])


if __name__ == "__main__":
    unittest.main()
