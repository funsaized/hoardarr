"""A single shell crosses a lost receipt on the installed owner command path.

Run in a new offline demo per take. Delay forwarding the command, never its
validation. Compare the restarted terminal with independent Swamp and file reads.
"""
from pathlib import Path
import json
import sys
import os
import subprocess as sp
from installed import (Owner, cmd, connect, deliver, page, query, read, root, running, seed,
                       DOWN, END, ESC, RIGHT, cli, repo)
from episode_take import ssh
from fast_owner import delayed


def take(p, folder, mode):
    ssh(p, folder, "a Ask about Radio Salt", mode, 160 if mode == "still" else 80)
    p.hold(.45)
    p.see(":", "Actions")
    if mode == "still":
        p.key("settings",.5)
        p.see("\r", "Contrast · light")
        p.select("Contrast · light", "Contrast  light")
        p.see("1", "Tonight")
    else:
        p.see(ESC, "Tonight")
    p.key("/radio salt", .75)
    p.see("\r", "EXPLORE")
    p.cell("Radio Salt")
    p.see("r", "Dated shortlist")
    p.see("/", "Search now")
    p.commit()
    p.select("Compare releases", "2 of 3 sources")
    p.cell("SOUTH")
    p.see(DOWN, "B saves")
    p.see("i", "SOUTH")
    p.hold(.6)
    p.see(ESC, "2 of 3")
    p.see("\r", "Use SOUTH")
    p.see(END, "Enter Confirm")
    p.see(RIGHT, "Use SOUTH once ]")
    # These must be actual OpenSSH WINDOW_CHANGE messages reaching forkpty.
    for width,height in [(60,18),(120,36),(80,24)]:
        p.resize(width,height)
        p.hold(.75)
        p.cell("[ Back ]")
    sizes = (folder / "peer.log").read_text().splitlines()
    assert sizes == ["resize 60x18","resize 120x36","resize 80x24"], sizes
    p.see(END, "Enter Confirm")
    p.see(RIGHT, "Use SOUTH once ]")
    with delayed() as (gate, upstream):
        p.see("\r","reply unconfirmed")
        client,_=gate.accept()
        with client:
            client.settimeout(30)
            raw=client.makefile("rb").readline(32769)
            frame=json.loads(raw)
            assert frame["op"]=="release.pin" and frame["input"]["target"]=="m-3"
            assert frame["input"]["mode"]=="choose"
            assert json.loads(Path("pending-tour").read_text())["frame"]==frame
            with connect(str(upstream)) as remote:
                remote.sendall(raw)
                result=json.loads(remote.makefile("rb").readline(65536))
            assert result["state"]=="complete",result
            assert "Recorded" not in p.vt.text()
            (folder/"disconnect").touch()
            p.shell()
    print(json.dumps(dict(resizes=sizes,mode=mode,key=frame["key"],effect=result)),flush=True)
    return frame,result


def reopen(p, folder, mode, frame, result):
    ssh(p,folder,"Current",mode,160 if mode=="still" else 80)
    p.cell("Recorded",90)
    p.cell(frame["key"])
    p.hold(.75)
    fields={k:frame[k] for k in ("key","revision","installation","generation")}
    assert cmd(frame["op"],frame["input"],**fields)==result
    pin,=query('name=="release-choice-m-3"')
    assert pin["candidate"]["name"].endswith("-SOUTH.mkv")
    assert pin["candidate"]["infoHash"]==frame["input"]["infoHash"]
    actual=deliver(pin)
    p.select("Check transfer","All receipts and files")
    p.select("New · Receipt","File receipt")
    p.cell("receipt:m-3@"+actual["verifiedAt"])
    p.cell("63 bytes")
    p.cell(actual["files"][0]["sha256"][:20])
    p.hold(1.5)
    p.leave()
    p.key("stty -a | grep -oE ' (icanon|echo) '\r")
    p.shell()
    effects=query('modelName=="requests" && specName=="ownerCommand" && attributes.op=="release.pin"')
    assert len(effects)==1 and effects[0]["key"]==frame["key"]
    assert [x["key"] for x in read("owner.read",view="today")["arrivals"]]==["m-3"]
    assert not query('modelName=="requests" && specName in ["request","arrivalMark","message"]')
    adds=[r["key"] for row in query('name=="operation-add" && version>=0')
          for r in row["results"] if r["outcome"]=="added"]
    assert adds==["m-3"],adds
    versions=query('name=="release-choice-m-3" && version>=0')
    assert len(versions)==2 and {r["mode"] for r in versions}=={"choose","automatic"}
    assert all(r["key"]==frame["key"] and r["actor"]=="terminal-owner" and
               r["candidate"]["infoHash"]==frame["input"]["infoHash"] for r in versions)
    print(json.dumps(dict(receipt=actual,commands=len(effects),unread=1,adds=adds)),flush=True)


def run(reader,mode):
    # Demo normally includes a regional title in every media run. Use the
    # same no-program starting condition as a fresh non-demo installation.
    config=repo/"hoardarr.yaml"
    text=config.read_text()
    before="interests:\n  movies: true\n"
    assert "profile: demo\n" in text and text.count(before)==1
    config.write_text(text.replace(before,"interests:\n  movies: false\n"))
    sp.run([cli,"apply","--dir",repo,"--no-pull","--json"],cwd=repo,check=True)
    seed()
    p=None
    try:
        with running(reader):
            page()
            p=Owner("tour.cast","Tonight to file receipt · disconnected after the confirmed choice")
            frame,result=take(p,root/"begin",mode)
        with running(reader):
            reopen(p,root/"resume",mode,frame,result)
    finally:
        if p is not None:
            print(p.vt.text(),flush=True)
            if p.prompt in p.vt.text():
                p.close()
            else:
                # Do not send "exit" or Enter to an interrupted review.
                p.log.close()
                os.close(p.fd)
                os.waitpid(p.pid,0)
        for part in ("begin","resume"):
            if (root/part/"peer.log").exists():
                print("peer",part,(root/part/"peer.log").read_text()[:650],flush=True)


if __name__=="__main__":
    run(sys.argv[1],sys.argv[2])
