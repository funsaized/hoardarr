#!/usr/bin/python3
"""Run a bounded public-source browser batch through the appliance research socket."""
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

SOCKET = "/run/hoardarr/research-browser.sock"
MAX_FRAME = 32768
BODY = "document.body.innerText.slice(0, 10000)"
HOSTS = {"itunes.apple.com", "tv.apple.com"}


def validated(raw):
    commands = json.loads(raw)
    if not isinstance(commands, list) or not 1 <= len(commands) <= 10:
        raise ValueError("browser batch limit")
    pages = 0
    for command in commands:
        if command == ["get", "url"] or command == ["get", "title"] or command == ["eval", BODY]:
            continue
        if not isinstance(command, list) or len(command) != 2 or command[0] != "open":
            raise ValueError("unsupported browser command")
        if not isinstance(command[1], str) or not re.fullmatch(r"https://[A-Za-z0-9./?&=%_+:-]{1,1200}", command[1]):
            raise ValueError("invalid source URL")
        url = urlsplit(command[1])
        if url.hostname not in HOSTS or url.netloc != url.hostname or url.path in {"", "/"}:
            raise ValueError("source outside browser research")
        pages += 1
    if not 1 <= pages <= 2:
        raise ValueError("browser page limit")
    return commands


def serve():
    raw = sys.stdin.buffer.read(MAX_FRAME)
    commands = validated(raw)
    with tempfile.TemporaryDirectory(prefix="research-") as home:
        env = {
            "HOME": home, "XDG_CONFIG_HOME": home, "XDG_CACHE_HOME": home, "TMPDIR": home,
            "PATH": "/usr/local/bin:/usr/bin:/bin",
            "AGENT_BROWSER_SESSION": "research",
            "AGENT_BROWSER_ALLOWED_DOMAINS": ",".join(sorted(HOSTS)),
            "AGENT_BROWSER_EXECUTABLE_PATH": "/opt/google/chrome/chrome",
            "AGENT_BROWSER_DEFAULT_TIMEOUT": "3500",
            "AGENT_BROWSER_AUTOSAVE_INTERVAL_MS": "0",
        }
        result = subprocess.run(
            ["/usr/local/bin/agent-browser", "batch", "--json"],
            input=json.dumps(commands).encode(), capture_output=True, env=env, timeout=17,
            check=False,
        )
        if len(result.stdout) >= MAX_FRAME * 2:
            raise ValueError("browser response exceeds budget")
        sys.stdout.buffer.write(result.stdout)


def invoke():
    # The upstream behavior calls close on timeout. Each socket activation owns a fresh cgroup.
    if sys.argv[1:] == ["close"]:
        return
    if sys.argv[1:] not in (["batch", "--json"], ["batch", "--json", "--bail"]):
        raise ValueError("unsupported browser client")
    raw = sys.stdin.buffer.read(MAX_FRAME)
    validated(raw)
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(20)
        conn.connect(SOCKET)
        conn.sendall(raw)
        conn.shutdown(socket.SHUT_WR)
        data = conn.makefile("rb").read(MAX_FRAME * 2)
        if not data or len(data) >= MAX_FRAME * 2:
            raise ValueError("browser response absent or oversized")
        sys.stdout.buffer.write(data)


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["serve"]:
            serve()
        else:
            invoke()
    except (OSError, ValueError, subprocess.SubprocessError):
        sys.exit("The public-source browser did not complete its bounded batch.")
