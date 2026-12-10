#!/usr/bin/python3
"""Qualify the image-installed browser, offline, without a production profile."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import quote

pins = json.loads(Path("/opt/hoardarr/deploy/devvm/pins.json").read_text())
browser = "/usr/local/bin/hoardarr-browser"
with tempfile.TemporaryDirectory(prefix="hoardarr-browser-offline-") as home:
    env = {**os.environ, "HOME": home, "XDG_CONFIG_HOME": home, "XDG_CACHE_HOME": home}

    def call(*args):
        result = json.loads(subprocess.check_output(
            [browser, "--session", "offline-qualification", "--json", *args], env=env, timeout=15,
        ))
        if not result["success"]:
            raise RuntimeError(result["error"])
        return result["data"]

    try:
        version = subprocess.check_output([browser, "--version"], text=True).strip()
        chromium = subprocess.check_output(["/usr/local/bin/hoardarr-chromium", "--version"], text=True).strip()
        assert pins["agentBrowser"]["version"] in version
        assert pins["chromium"]["version"] in chromium
        page = "<title>Discovery fixture</title><button onclick='this.textContent=\"Selected\"'>Friday Signal (2025)</button>"
        call("open", "data:text/html," + quote(page))
        tree = call("snapshot", "-i")["snapshot"]
        button = re.search(r'button "Friday Signal \(2025\)" \[ref=(e\d+)\]', tree)
        assert button, tree
        call("click", "@" + button[1])
        assert 'button "Selected"' in call("snapshot", "-i")["snapshot"]
        print(json.dumps({"agentBrowser": version, "chromium": chromium, "selectedOfflineTitle": True}))
    finally:
        call("close")
