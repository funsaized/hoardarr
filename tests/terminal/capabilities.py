"""Exercise optional display modes with real PTY input and inspect raw output."""
from take import Take, ESC
import os
import secrets
import signal


class Capture(Take):
    def __init__(self):
        self.output = ""
        super().__init__()

    def record(self, kind, value):
        if kind == "o":
            self.output += value

    def launch(self, flags, env=""):
        self.output = ""
        self.key(env + "terminal/hoardarr --session caps-" + secrets.token_hex(4)
                 + " --motion Skip --delay 1 " + flags + "\r", .15)
        self.wait("a Ask about The Snow Line")


def check(p):
    p.resize(120, 36)
    p.launch("--mouse", "TERM=xterm-kitty COLORTERM=24bit ")
    assert ESC+"[?2026h" in p.output and "38;2;" in p.output
    assert ESC+"[?1006h"+ESC+"[?1000h" in p.output
    p.key(ESC+"[<0;6;5M")  # Explore
    p.wait("Ask about Radio Salt")
    p.key("b")
    p.wait("FILMSTRIP")
    p.key(ESC+"[<0;50;",.01)
    p.key("21M"+ESC+"[<0;50;21m")
    p.wait("Ask about Halogen Moon")
    p.key(ESC+"[<64;50;21M")
    p.wait("Ask about August in Reverse")
    p.key("\r")
    p.wait("Detail / Explore")
    p.key(ESC+"[<0;6;4M")
    p.wait("Detail / Explore")
    p.key(ESC)
    p.wait("Ask about August in Reverse")
    p.key("\x1a")
    p.wait("Stopped")
    p.shell()
    assert ESC+"[?1000l"+ESC+"[?1006l" in p.output
    assert p.output.rfind(ESC+"[?2026l") > p.output.rfind(ESC+"[?2026h")
    p.output = ""
    p.key("fg\r")
    p.wait("Ask about August in Reverse")
    # fg continues the whole process group together. No part of the first
    # redraw may land in the user's shell before the alternate screen opens.
    before, enter, after = p.output.partition(ESC + "[?1049h")
    assert enter and ESC+"[2J" not in before and ESC+"[?2026h" not in before
    assert ESC+"[?1000h" in after
    group = os.tcgetpgrp(p.fd)
    with open(f"/proc/{group}/task/{group}/children") as children:
        child = int(children.read().strip())
    os.kill(child, signal.SIGKILL)
    p.shell()
    assert ESC+"[?1000l"+ESC+"[?1006l" in p.output
    assert p.output.rfind(ESC+"[?2026l") > p.output.rfind(ESC+"[?2026h")
    for flags, env in [("--sync --ssh", ""), ("--no-sync", "TERM=xterm-kitty "),
                       ("--sync", "TERM=tmux-256color "), ("", "NO_COLOR=1 ")]:
        p.launch(flags, env)
        p.key(ESC+"[<0;6;5M")
        p.wait("a Ask about The Snow Line")
        p.key("q")
        p.shell()
        assert ESC+"[?2026" not in p.output and ESC+"[?1000" not in p.output
        if "NO_COLOR" in env:
            assert "38;2;" not in p.output and "38;5;" not in p.output


if __name__ == "__main__":
    p = Capture()
    try:
        check(p)
        print("PTY modes, mouse, suspend/resume, crash recovery and fallbacks passed")
    finally:
        p.close()
