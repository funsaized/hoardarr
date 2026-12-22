#!/usr/bin/env python3
"""Drive a shell PTY, assert observed libvterm cells and optionally save a raw asciicast v3."""
import codecs
import ctypes as c
import fcntl
import json
import os
import pty
import secrets
import select
import signal
import struct
import sys
import termios
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
clock = time.monotonic
ESC = "\x1b"
DOWN, RIGHT = ESC + "[B", ESC + "[C"


class Rect(c.Structure):
    _fields_ = [(k, c.c_int) for k in ("top", "bottom", "left", "right")]


class Terminal:
    def __init__(self, w=80, h=24):
        self.lib = v = c.CDLL("libvterm.so")
        v.vterm_new.restype = v.vterm_obtain_screen.restype = c.c_void_p
        self.vt = c.c_void_p(v.vterm_new(h, w))
        v.vterm_set_utf8(self.vt, 1)
        self.screen = c.c_void_p(v.vterm_obtain_screen(self.vt))
        v.vterm_screen_enable_altscreen(self.screen, 1)
        v.vterm_screen_reset(self.screen, 1)
        self.w, self.h = w, h

    def resize(self, w, h):
        self.lib.vterm_set_size(self.vt, h, w)
        self.w, self.h = w, h

    def feed(self, data):
        self.lib.vterm_input_write(self.vt, data, len(data))

    def text(self, rect=None):
        buf = c.create_string_buffer(65536)
        n = self.lib.vterm_screen_get_text(self.screen, buf, len(buf), rect if rect is not None else Rect(0, self.h, 0, self.w))
        return buf.raw[:n].decode()

    def __del__(self):
        self.lib.vterm_free(self.vt)


class Take:
    def __init__(self, file=None, title="Hoardarr Demo · Friday", *, shell=None):
        self.vt = Terminal()
        self.decode = codecs.getincrementaldecoder("utf8")()
        self.log = open(file, "x") if file else None
        if self.log:
            print(json.dumps({"version":3,"term":{"cols":80,"rows":24,"type":"xterm-256color"},"title":title}), file=self.log)
        self.time = clock()
        self.bytes = 0
        self.entries = 0
        self._tail = b""
        self._prompt_seen = False
        self.pid, self.fd = pty.fork()
        if not self.pid:
            os.chdir(ROOT)
            if shell is not None:
                argv,env=shell
                os.execvpe(argv[0],argv,env)
            os.execve("/bin/bash", ["bash","--norc","--noprofile","-i"], {
                "TERM":"xterm-256color", "LANG":"C.UTF-8","PATH":os.environ["PATH"],
                "PS1":"demo $ ", "HISTFILE":"/dev/null", "HOME":"/nonexistent"
            })
        self.resize(80,24,False)
        self.prompt="demo $" if shell is None else "guest $"
        self.wait(self.prompt,4 if shell is None else 30)
        self.foreground = os.tcgetpgrp(self.fd)
        self.tty = termios.tcgetattr(self.fd)

    def record(self, kind, value):
        if value and self.log:
            now = clock()
            print(json.dumps([round(now-self.time,6),kind,value],ensure_ascii=False), file=self.log,flush=True)
            self.time = now

    def resize(self, w, h, mark=True):
        if mark:
            self.record("r",f"{w}x{h}")
        self.vt.resize(w,h)
        fcntl.ioctl(self.fd,termios.TIOCSWINSZ,struct.pack("HHHH",h,w,0,0))

    def pump(self, duration):
        if select.select([self.fd],[],[],max(0,duration))[0]:
            try:
                raw=os.read(self.fd,65536)
                self.last_output=clock()
            except OSError:
                return False
            self.bytes+=len(raw)
            marker = b"\x1b[?1049h"
            data = self._tail + raw
            self.entries += data.count(marker)
            # Leaving the alternate screen can expose the command line from
            # before launch, while the launcher is still restoring the tty.
            start = data.rfind(marker)
            if start >= 0:
                self._prompt_seen = False
            if self.prompt.encode() in data[max(0, start):]:
                self._prompt_seen = True
            self._tail = data[1-len(marker):]
            self.record("o",self.decode.decode(raw))
            self.vt.feed(raw)
            return bool(raw)
        return True

    def wait(self, text, timeout=4):
        end=clock()+timeout
        while text not in self.vt.text():
            if clock()>end or not self.pump(end-clock()):
                raise AssertionError(f"Expected {text!r}\n{self.vt.text()}")

    def hold(self, duration):
        end=clock()+duration
        while clock()<end and self.pump(end-clock()):
            pass

    def key(self, k, delay=.23):
        os.write(self.fd,k.encode())
        self.hold(delay)

    def action(self, q):
        self.key(":")
        self.key(q)
        self.key("\r",.55)

    def shell(self):
        deadline = clock()+4
        while not (self._prompt_seen and self.prompt in self.vt.text()
                   and os.tcgetpgrp(self.fd) == self.foreground):
            if clock() > deadline or not self.pump(.05):
                raise AssertionError(f"Shell did not reclaim the terminal\n{self.vt.text()}")
        self.hold(.12)
        assert os.tcgetpgrp(self.fd) == self.foreground
        current = termios.tcgetattr(self.fd)
        assert self.tty == current, (self.tty,current)

    def close(self):
        try:
            # A failed assertion can leave a confirmation dialog in the
            # foreground. Never type the shell exit command into that dialog.
            if os.tcgetpgrp(self.fd) == self.foreground:
                self.key("exit\r",.18)
        finally:
            if self.log:
                self.log.close()
            os.close(self.fd)
            # A second PTY can keep the first master open. Bound teardown
            # even then, signalling only this unreaped forkpty child.
            for delay, sig in ((1, signal.SIGHUP), (3, signal.SIGKILL)):
                until = clock() + delay
                while clock() < until:
                    if os.waitpid(self.pid, os.WNOHANG)[0]:
                        break
                    time.sleep(.01)
                else:
                    os.kill(self.pid, sig)
                    continue
                break
            else:
                os.waitpid(self.pid, 0)
                raise RuntimeError("The disposable test shell did not exit after hangup")


def friday(p, still):
    name="take-"+secrets.token_hex(4)
    launch="terminal/hoardarr --session "+name+(" --motion Still" if still else " --color true --sync --mouse")
    p.key(launch+(" --delay 2300" if still else "")+"\r",.1)
    p.wait("Demo")
    p.wait("a Ask about The Snow Line")
    p.hold(.65)
    p.resize(120,36)
    p.wait("FRIDAY PICK")
    p.hold(1.2)
    p.key("\r", 1.4)
    p.wait("Detail / Tonight")
    p.wait("2.1 GiB simulated")
    p.key(ESC)
    p.key("3", .8)
    p.wait("FILMSTRIP")
    p.key(RIGHT, .5)
    p.wait("Ask about North Quay")
    p.resize(80,24)
    p.wait("Ask about North Quay")
    p.key("1")
    p.key("/")
    p.key("salt", .8)
    p.wait("1 local match")
    p.key("\t", .5)
    p.wait("Radio Salt")
    p.key("\r", .6)
    p.wait("› Radio Salt▌")
    p.key(ESC)
    p.key(":", .7)
    p.wait("See sources and selection reasons")
    p.key(ESC)
    p.key("i",1.2)
    p.wait("Picked 10:03")
    p.key(ESC)
    p.key("+",.6)
    p.key("a")
    p.key("something weirder, under 90 minutes",.6)
    p.key("\r")
    p.wait("Radio Salt")
    p.hold(.55)
    p.resize(120,36)
    p.wait("Fantasy is its second genre.")
    p.key("b", .9)
    p.wait("FILMSTRIP")
    # Select the lower-left poster via SGR, then repeat by keyboard in Still.
    p.key(DOWN if still else ESC+"[<0;25;22M"+ESC+"[<0;25;22m", .7)
    p.wait("Ask about August in Reverse")
    p.key(ESC + "[A", .5)
    p.wait("Ask about Radio Salt")
    p.key(RIGHT, .6)
    p.key(ESC + "[D", .5)
    p.key("b")
    p.key(" ")
    p.key(DOWN)
    p.key(" ")
    p.key("c",.6)
    p.wait("COMPARE MARKS")
    p.key("a")
    p.key("get these, and bring me one surprise like this every Friday",1.1)
    p.wait("2 marked (Radio Salt, The Visitor)")
    p.key("\r")
    p.wait("3 choices ready")
    p.hold(.8)
    p.key("\r")
    p.key(" ")
    p.wait("[x] Hold")
    p.key("\r",.55)
    p.key(RIGHT)
    p.key("\r",.65)
    p.wait("Radio Salt accepted")
    p.key("5")
    p.wait("Friday rule")
    p.key(DOWN)
    p.key("\r")
    p.wait("Suggest by default")
    p.key(DOWN)
    p.key("\r",.75)
    p.wait("Authorize Fridays")
    p.key(RIGHT)
    p.key("\r",.5)
    p.key("4")
    p.resize(80,24)
    p.wait("a Ask about Radio Salt")
    p.action("drop")
    p.action("retained")
    if not still:
        p.action("inject")
    p.key("r",.55)
    p.key(DOWN,.7)
    p.wait("0.6 GiB smaller")
    p.key(DOWN)
    p.key("\r",.6)
    p.wait("Rejected")
    p.key(ESC+"[A")
    p.action("stale")
    p.key("\r",.8)
    p.wait("review again")
    p.key("\r",.6)
    p.key(RIGHT)
    p.key("\r",.8)
    p.wait("Response lost")
    p.key("q")
    p.shell()
    p.key(launch+" --resume\r",.6)
    p.wait("Response lost")
    p.key("\r",.7)
    p.wait("locked once")
    p.resize(48,14)
    p.wait("64% receiving")
    p.hold(.9)
    p.resize(80,24)
    p.wait("99% receiving")
    p.wait("100% · Seeding")
    p.wait("Ready to copy")
    if still:
        p.wait("Published · checking")
        p.wait("verified · v Receipt")
    else:
        p.wait("Checking destination")
        p.wait("Copy failed")
        p.hold(.6)
        p.action("retry")
        p.key(RIGHT)
        p.key("\r",.8)
    p.key("v",1.3)
    p.wait("Manifest SHA-256")
    p.wait("real test bytes")
    p.key(ESC)
    p.key("q")
    p.shell()
    p.key(launch+"\r",.6)
    p.key("5")
    p.key("\r")
    p.wait("M. Ives")
    p.hold(.55)
    p.key("\r")
    p.key(RIGHT)
    p.key("\r",.5)
    p.wait("1978 accepted")
    p.key("4")
    p.key("v",1)
    p.wait("Manifest SHA-256")
    p.key(ESC)
    p.key("q")
    p.shell()


def replay(path):
    if os.isatty(1):
        w,h=os.get_terminal_size(1)
        with open(path) as stream:
            initial = json.loads(next(stream))["term"]
            cols, rows = initial["cols"], initial["rows"]
            for _, kind, value in map(json.loads, stream):
                if kind == "r":
                    x, y = map(int, value.split("x"))
                    cols, rows = max(cols, x), max(rows, y)
        if w < cols or h < rows:
            sys.exit(f"Use at least {cols} columns and {rows} rows to replay the largest frame.")
    with open(path) as stream:
        header=json.loads(next(stream))
        assert header["version"]==3
        for line in stream:
            delay,kind,body=json.loads(line)
            time.sleep(delay)
            if kind=="o":
                os.write(1,body.encode())



if __name__=="__main__":
    if sys.argv[1:2]==["play"]:
        try:
            replay(sys.argv[2])
        except KeyboardInterrupt:
            os.write(1, b"\033[?2026l\033[?1000l\033[?1006l\033[0m\033[?2004l\033[?7h\033[?25h\033[?1049l")
    else:
        p=Take(sys.argv[1] if len(sys.argv)>1 else None)
        try:
            friday(p,False)
            friday(p,True)
        finally:
            p.close()
        print("Shell restored ·",p.bytes,"PTY bytes")
