"""Independent libvterm review of raw asciicasts and the separate delivery oracle."""
from bisect import bisect_left
import hashlib
import json
import re
import sys
from pathlib import Path
from check_library import verify


def ssh_transitions(path):
    """Bind each cut to the remote close, local prompt and next SSH connection.

    OpenSSH can close without attempting one last send. Its optional diagnostic
    and the close line can also be clipped when the app has disabled wrapping.
    Check the raw stream across PTY writes and fence subsequent cell checks at
    the new client's first full screen clear.
    """
    output, ends, frames = [], [], []
    with path.open() as stream:
        next(stream)
        for i, line in enumerate(stream, 1):
            _, kind, text = json.loads(line)
            if kind == "o":
                output.append(text)
                ends.append((ends[-1] if ends else 0) + len(text))
                frames.append(i)
    raw = "".join(output)
    close = "Connection to fixture.invalid closed by remote host."
    prefix = re.search(r"demo \$ (/tmp/terminal-qa-[a-z0-9_]+)/first/connect\r\n", raw)
    assert prefix and raw.count(close) == 3, "Missing initial SSH session or remote close"
    shell = "\x1b[?2004hdemo $ "
    enter = "\r\n\x1b[?2004l\r\x1b[?1049h"
    clear = "clear\r\n\x1b[?2004l\r\x1b[H\x1b[2J\x1b[3J" + shell
    diagnostic = "client_loop: send disconnect: Broken pipe\r\n"
    cuts, earliest = {}, {}
    position = prefix.end()
    for label, folder, next_cell in (("before", "before", "again"),
                                     ("cutGet", "second", "lookup"),
                                     ("cut", "after", "lookupPin")):
        at = raw.find(close + "\r\n", position)
        assert at >= position, "Missing remote close at " + label
        at += len(close) + 2
        if raw.startswith(diagnostic, at):
            at += len(diagnostic)
        cuts[label] = frames[bisect_left(ends, at - 2)]
        command = shell + (clear if folder == "after" else "")
        command += prefix[1] + "/" + folder + "/connect" + enter
        assert raw.startswith(command, at), "Missing shell or reconnect at " + label
        position = at + len(command)
        fresh = re.match(r"(?:\x1b\[[?0-9;]*[A-Za-z])*?\x1b\[2J", raw[position:])
        assert fresh, "Missing initial screen clear at " + label
        position += fresh.end()
        earliest[next_cell] = frames[bisect_left(ends, position)]
    return cuts, earliest


def check(folder, evidence, *, inline=False):
    raw = b"Hoardarr fixture: harmless text, not an actual media download.\n"
    sha = hashlib.sha256(raw).hexdigest()
    aggregate = hashlib.sha256((sha+"  Radio Salt (1986).mkv\n").encode()).hexdigest()
    assert (evidence["sha256"],evidence["manifest"],evidence["bytes"]) == (sha,aggregate,len(raw))
    assert evidence["automatic"] == 0 and evidence["target"] == "m-4002"
    assert all(evidence[k] == 1 for k in ("adds","receipts","attempts","targets"))
    cuts, earliest = ssh_transitions(folder/"curator.cast")
    result = {
        "owner":verify(folder/"owner.cast",[
            ("prior","held r1","Pause Fridays"),
            ("back","[ Back ]"),
            ("commit","accepted","Pause Fridays"),
        ]),
        "curator":verify(folder/"curator.cast",[
            ("taste","Taste r0","+ The Snow Line","Amber","Radio Salt"),
            ("voted","accepted","+ The Snow Line"),
            ("draft","› Draft + : / salt▌","Radio Salt (1986)  /  Like The Snow Line"),
            ("late","A Better Salt","›✓ Radio Salt","Draft + : / salt","5000 titles","86%"),
            ("hidden","Show marks","Clear hidden","1 marked · 1 hidden"),
            ("backToMark","›✓ Radio Salt","0 hidden"),
            ("resume","Radio Salt (1986)  /  Like The Snow Line","› Draft + : / salt▌"),
            ("refine","This search only","89 min max","second genre"),
            ("both","2 marked","Radio Salt","The Visitor","get these"),
            ("choices","Saved for review","Radio Salt","The Visitor","unresolved","Friday","89 min max"),
            ("hold","[x] Hold for my choice","[ Get once"),
            ("again","Saved for review","Get once","The Visitor"),
            ("lost","Saving","reply unconfirmed"),
            ("lookup","accepted",evidence["key"],evidence["request"]),
            ("separate","Save Friday suggestion","The Visitor","unresolved"),
            ("suggest","accepted","Save Friday suggestion"),
            ("legacy","Review source 1","Digital US"),
            ("feed","Review source 2","pier"),
            ("review","Authorize Fridays","storage quota unproven","2026-12-25"),
            ("grant","accepted","Authorize Fridays · held"),
            ("stale","rejected","review again", *(
                ("Was · Friday · held r1", "Now · Friday · paused r2")
                if inline or evidence.get("inlineChanges") else ())),
            ("pause","paused r2","Suggestions only"),
            ("week","19 current","15 in both","20/20","scan closed","Friday 1 shared","named 2","19:00 EST"),
            ("monday","Keep for Monday","accepted"),
            ("hunt","Coast timed out","B saves"),
            ("pin","[ Use SOUTH once ]"),
            ("add","SOUTH locked"),
            ("newConnection","after/connect"),
            ("lookupPin","SOUTH locked"),
            ("restore"," icanon"," echo"),
        ], earliest=earliest)
    }
    frames = result["curator"]["frames"]
    for prior, cut, following in (("hold", "before", "again"), ("lost", "cutGet", "lookup"),
                                  ("add", "cut", "newConnection")):
        assert frames[prior] < cuts[cut] < frames[following], "Out-of-order SSH cut " + cut
    frames.update(cuts)
    return result


if __name__ == "__main__":
    root=Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).with_name("milestone6")
    print(json.dumps(check(root,json.loads((root/"oracle.json").read_text()),
                           inline="--inline" in sys.argv[2:]),indent=2))
