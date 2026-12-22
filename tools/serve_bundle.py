"""Serve one checked public archive on loopback during a DevVM build."""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import os
from pathlib import Path
import re
import shutil
import stat


def server(path, expected, port=18765):
    if path.name != "runtime.tar.gz" or path != path.resolve() or not re.fullmatch("[a-f0-9]{64}", expected):
        raise ValueError("Expected the canonical runtime.tar.gz and its SHA-256")
    with path.open("rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or hashlib.file_digest(source, "sha256").hexdigest() != expected:
            raise ValueError("Wrong runtime archive")

    class PublicBundle(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/runtime.tar.gz":
                self.send_error(404)
                return
            with path.open("rb") as stream:
                current = os.fstat(stream.fileno())
                if any(getattr(current, key) != getattr(info, key) for key in
                       ("st_dev", "st_ino", "st_mtime_ns", "st_ctime_ns", "st_size")):
                    self.send_error(409)
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(info.st_size))
                self.send_header("Content-Type", "application/gzip")
                self.end_headers()
                shutil.copyfileobj(stream, self.wfile)

        def log_message(self, *unused):
            pass

    return HTTPServer(("127.0.0.1", port), PublicBundle)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sha256")
    args = parser.parse_args()
    with server(Path(__file__).resolve().with_name("runtime.tar.gz"),args.sha256) as httpd:
        print("Serving /runtime.tar.gz on 127.0.0.1 port 18765. Press Ctrl-C after the build.", flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
