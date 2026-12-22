"""Offline PTY and socket fixture. Only this driver changes the seed overlay."""
import json
import subprocess
import tempfile
from pathlib import Path

from take import ROOT, Take, ESC, clock, DOWN

if not __debug__:
    raise RuntimeError("The terminal fixture requires Python assertions")


class Library:
    def __init__(self, size, reader="session", notices=None, data_dir="/tmp", *, prefix="tmp"):
        self.reader = reader
        self.notices = reader == "paged" if notices is None else notices
        self.temp = tempfile.TemporaryDirectory(dir=data_dir,prefix=prefix)
        self.root = Path(self.temp.name)
        # Always keep the socket and its flock local, even for a 9p catalog.
        self.runtime = tempfile.TemporaryDirectory(dir="/tmp") if data_dir != "/tmp" else self.temp
        self.socket = str(Path(self.runtime.name) / "read.sock")
        self.deno = ["deno", "run", "--cached-only", "-A"]
        self.server = None
        self.overlay = {}
        self.percent = 75
        subprocess.run(self.deno + ["tests/terminal/fixture.ts", self.temp.name, str(size)],
                       cwd=ROOT, check=True)

    def start(self):
        before = clock()
        mode = "notice" if self.notices else "poll"
        args = ["tests/terminal/server.ts", self.temp.name, self.reader, mode, self.runtime.name]
        self.server = subprocess.Popen(self.deno + args,
                                       cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        assert self.server.stdout.readline().startswith(b"Ready")
        if self.percent != 75:
            self.sample(self.percent)
        return before

    def stop(self):
        if self.server:
            self.server.terminate()
            self.server.wait(3)
            self.server.stdin.close()
            if self.server.stdout:
                self.server.stdout.close()
            self.server = None

    def update(self, *, notify=True, **changes):
        if "burst" in changes:
            self.overlay.pop("single", None)
        self.overlay.update(changes)
        tmp = self.root / "new"
        tmp.write_text(json.dumps(self.overlay))
        tmp.replace(self.root / "overlay")
        committed = clock()
        if self.server and self.notices and notify:
            self.server.stdin.write(b"changed\n")
            self.server.stdin.flush()
        return committed

    def sample(self, percent):
        self.percent = percent
        self.server.stdin.write(f"{percent}\n".encode())
        self.server.stdin.flush()

    def launch(self, name="", flags="--motion Skip"):
        return "terminal/hoardarr --socket " + self.socket + (" --session "+name if name else "") + " "+flags

    def close(self):
        self.stop()
        if self.runtime is not self.temp:
            self.runtime.cleanup()
        self.temp.cleanup()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


if __name__ == "__main__":
    with Library(5000) as lib:
        lib.start()
        a,b=Take(),Take()
        try:
            for p in (a,b):
                p.key(lib.launch()+"\r",.05)
                p.wait("Current")
                p.wait("Archive 2")
            print(a.vt.text())
            a.key("/Archive 1")
            a.wait("matches")
            a.key("\r")
            a.wait("EXPLORE")
            b.key("3b")
            b.wait("LIBRARY")
            b.key(DOWN+" ")
            b.key("aDraft text")
            b.wait("Draft text")
            lib.sample(81)
            for p in (a,b):p.wait("81%")
            lib.update(burst=1)
            for p in (a,b):p.wait("Cut 1")
            print(a.vt.text(),b.vt.text(),sep="\n")
            lib.stop()
            for p in (a,b):p.wait("Reconnecting")
            lib.start()
            for p in (a,b):p.wait("Current")
            b.wait("Draft text")
            print(b.vt.text())
        finally:
            for p in (a,b):
                p.key("\x04")
                p.shell()
                p.close()
