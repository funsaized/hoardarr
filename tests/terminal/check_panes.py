"""Audit the two tmux panes independently. Exclude the status line and the separator."""
import re

from take import Rect


def panes(screen):
    middle = screen.w//2
    return (screen.text(Rect(0,screen.h-1,0,middle)), screen.text(Rect(0,screen.h-1,middle+1,screen.w)))


def both_state(left, right, state):
    suffix = "" if state == "Current" else r" (?:\d\d:\d\d:\d\dZ|\d{4}-\d{2}-\d{2})"
    return all(text and re.search(r"\b"+state+suffix, text.partition("\n")[0])
               for text in (left,right))


def two_titles(left, right, number):
    return (both_state(left,right,"Current") and
            all(f"Winter · Cut {number}" in text for text in (left,right)))


def restored(text):
    # A match inside the echoed grep command proves nothing about tty state.
    lines = [line.strip() for line in text.splitlines()]
    return any(lines[i:i+2] == ["icanon","echo"] for i in range(len(lines)-1))


def marked(left, right):
    return "›✓ Archive 12 · Cut 1" in left and "›✓ Archive 5 · Cut 1" in right


def drafts(left, right, period):
    return "Keep this for Friday"+period+"▌" in left and "Check the other film▌?" in right


class Duet:
    """Wait for the second visible confirmation even if one PTY paints several copies first."""
    def __init__(self):
        self.events = {}
        self.tests = [
            ("openings", lambda a,b: all("██   ██  ██▀" in x and x.count("█")>80 for x in (a,b))),
            ("lists", lambda a,b: both_state(a,b,"Current") and "5000 titles" in a and "5000 titles" in b),
            ("search and browse", lambda a,b: "› Archive 1▌" in a and "▌3 Library" in b),
            ("transfer", lambda a,b: "E01 84%" in a and "E01 84%" in b),
            ("editing", lambda a,b: "Keep this▌" in a and "Check the▌" in b),
            ("batch", lambda a,b: both_state(a,b,"Current") and marked(a,b) and drafts(a,b,"")),
            ("blocked", lambda a,b: "E01 94%" in a and "84%" in b and "94%" not in b),
            ("resumed", lambda a,b: "E01 96%" in a and "E01 96%" in b),
            *[(state, lambda a,b,s=state: both_state(a,b,s) and marked(a,b) and drafts(a,b,"."))
              for state in ("Reconnecting","Historical","Current")],
            ("split", lambda a,b: self.width==97 and marked(a,b) and "Friday evening▌." in a and
             "Saved " in a and "97%  Saved " in b),
            ("stale", lambda a,b: both_state(a,b,"Stale") and "Friday evening▌." in a and marked(a,b)),
            ("restored", lambda a,b: both_state(a,b,"Current") and "Friday evening▌." in a and marked(a,b)),
            ("detached", lambda a,b: "bash-" in a and "›✓ Archive 5 · Cut 1" in b),
            ("reopened", lambda a,b: both_state(a,b,"Current") and "Friday evening▌." in a and marked(a,b)),
            ("single", lambda a,b: two_titles(a,b,2)),
            ("reconciled", lambda a,b: two_titles(a,b,3)),
            ("tty modes", lambda a,b: restored(a) and restored(b)),
        ]

    def observe(self, screen, ordinal, seconds):
        if not self.tests or screen.w not in (165,173,97):
            return
        self.width = screen.w
        left,right = panes(screen)
        while self.tests and self.tests[0][1](left,right):
            name,_ = self.tests.pop(0)
            self.events[name] = dict(frame=ordinal,seconds=round(seconds,3))

    def finish(self):
        if self.tests:
            raise ValueError("Missing independent pane evidence for "+self.tests[0][0])
        return self.events
