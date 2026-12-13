"""Local downloader fixture. The sealed guest has no route to real peers."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import time

state = Path("/run/astra-perf-provider")
assert not Path("/etc/hoardarr/instance.json").exists()
assert state.is_dir() and not state.is_symlink()


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path != "/downloads":
            return self.send_error(404)
        try:
            data = json.loads((state / "state").read_text())
        except FileNotFoundError:
            data = {}
        time.sleep(min(data.get("delay", 0), 35))
        progress = [data.get("progress", 75), 7, 45, 100, 36, 12]
        rows = [
            dict(
                id=f"{i:x}" * 40,
                name=f"North Quay {i}",
                progress=n,
                peers=4,
                status="seeding" if n == 100 else "downloading",
                speed=0 if n == 100 else 310000,
                totalBytes=10**9,
                downloadedBytes=n * 10**7,
                uploaded=1000,
            )
            for i, n in enumerate(progress, 1)
        ]
        if data.get("empty"):
            rows = []
        body = json.dumps(
            dict(
                telemetrySession="40000000-0000-4000-8000-000000000001",
                downloads=[r for r in rows if r["progress"] != 100],
                seeds=[r for r in rows if r["progress"] == 100],
            )
        ).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except BrokenPipeError:
            pass


ThreadingHTTPServer(("127.0.0.1", 9161), Provider).serve_forever()
