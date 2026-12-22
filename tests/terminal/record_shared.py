"""Unedited tmux PTY output. Use a new filename for every take."""
from concurrent.futures import ThreadPoolExecutor
import contextlib
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from shared import Library, Take, clock, ROOT

def query_child(lib):
    """Find the single Swamp child of this fixture service, including through a rotation."""
    assert lib.reader in ("session", "companion")
    task = Path(f"/proc/{lib.server.pid}/task")
    deadline = clock()+3
    while True:
        try:
            children = [int(pid) for file in task.glob("*/children")
                        for pid in file.read_text().split()
                        if Path(f"/proc/{pid}/exe").resolve(strict=True)==Path(lib.session_path).resolve(strict=True)]
            if len(children) == 1:
                return children[0]
        except (FileNotFoundError, ProcessLookupError):
            pass
        assert clock()<deadline, "No query child of the private service"
        time.sleep(.01)


@contextlib.contextmanager
def stalled_source(lib):
    # Only a Swamp child of this service, opened by PID handle. Do not
    # touch a repository, auth, mount, another service or its children.
    pid = query_child(lib)
    handle = os.pidfd_open(pid)
    try:
        assert Path(f"/proc/{pid}/exe").resolve(strict=True)==Path(lib.session_path).resolve(strict=True)
        assert int(Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[1]) == lib.server.pid
        signal.pidfd_send_signal(handle,signal.SIGSTOP)
        try:
            yield
        finally:
            signal.pidfd_send_signal(handle,signal.SIGCONT)
    finally:
        os.close(handle)


def record(lib,p,extended=False,repair=False,duet=False,*,durable=False):
    witness = {}
    mux=["tmux","-S",str(lib.root/"mux"),"-f","/dev/null"]
    shell="exec /bin/bash --norc --noprofile -i"
    def run(*args):
        return subprocess.check_output(mux+list(args),text=True,cwd=ROOT,
                                       env={"PATH":os.environ["PATH"],"HOME":str(lib.root),"LANG":"C.UTF-8"}).strip()
    def pump_while(task):
        while not task.done():
            assert p.pump(.025)
        return task.result()
    def change(**options):
        with ThreadPoolExecutor(1) as pool:
            return pump_while(pool.submit(lib.update, **options))
    def caption(label):
        run("set","status-format[0]","  HOARDARR   /   5,000 titles    •    "+label)
        p.hold(.15)
    def key(pane,keys,delay=.2):
        run("send-keys","-t",str(pane),*keys)
        p.hold(delay)
    def check(n,text,timeout=4):
        end=clock()+timeout
        while text not in run("capture-pane","-p","-t",str(n)):
            if clock()>end:raise AssertionError(text+"\n"+p.vt.text())
            p.hold(.05)
    p.resize(165,28)
    p.key(" ".join(mux)+" new-session -s demo '"+shell+"'\r",.45)
    run("set","destroy-unattached","on")
    run("split-window","-h","-c",str(ROOT),shell)
    run("set","status-style","fg=colour231,bg=colour61,bold")
    run("set","pane-border-style","fg=colour61")
    run("set","pane-active-border-style","fg=colour117")
    caption("One offline service    /    Two independent terminals")
    for i in (0,1):
        key(i,[lib.launch(["left","right"][i],"--mouse"),"Enter"],.35)
    p.hold(2.05)
    for i in (0,1):check(i,"Current")
    caption("Left searches    /    Right browses the shelf")
    key(1,["3"],.6)
    for i,c in enumerate("/Archive 1"):
        key(0,[c],.13)
        if i in [1,3,5,7]:key(1,["Right"],.1)
        if i in [2,6]:lib.sample(76+i)
    key(0,["Enter"],.65)
    key(0,["Down","Down","Space"])
    key(1,["b","Space"],.6)
    check(0,"Archive 12")
    check(1,"Archive 5")
    caption("Transfer sample    /    North Quay reaches 84%")
    lib.sample(84)
    for i in (0,1):check(i,"84%")
    p.hold(1.0)
    caption("250 catalog changes during two local drafts" if duet else
            "250 catalog changes during a local draft")
    key(0,["a"])
    if duet:
        key(1,["a"])
    with ThreadPoolExecutor(1) as pool:
        for i,c in enumerate("Keep this for Friday"):
            if i==3:writer=pool.submit(lib.update,burst=1)
            if duet:
                run("send-keys","-t","0","-l",c,";","send-keys","-t","1","-l","Check the other film"[i])
                p.hold(.11)
            else:
                key(0,[c],.09)
        pump_while(writer)
    check(0,"Keep this for Friday")
    if duet:
        key(1,["?","Left"])
        check(1,"Check the other film▌?")
    for i in (0,1):check(i,"Cut 1")
    p.resize(173,30)
    p.hold(1.1)
    caption("Right reader stopped    /    Left keeps receiving samples")
    pid=int(run("display-message","-p","-t","1","#{pane_pid}"))
    def child(pid):
        return int(Path(f"/proc/{pid}/task/{pid}/children").read_text().strip())
    renderer=child(child(pid))
    if durable:
        baseline = lib.reads()
    os.kill(renderer,signal.SIGSTOP)
    try:
        for i in range(70):
            lib.sample(85+i//6)
            p.hold(.037)
        check(0,"96%")
        if durable:
            stopped = lib.reads()
            stalled = stopped-baseline
            assert stalled["overflow"] == 1 and stalled["subscribe"] == 0
            witness["stalled"] = stalled
    finally:
        os.kill(renderer,signal.SIGCONT)
    caption("Right reader resumes after overflowing its 64-notice allowance")
    check(1,"96%")
    if durable:
        restored = lib.reads()-stopped
        assert restored["subscribe"] == 1
        witness["resumed"] = restored
    p.hold(1.2)
    caption("Service stopped    /    Both sessions keep their dated rows")
    lib.stop()
    for i in (0,1):check(i,"Reconnecting")
    key(0,["."],1.35)
    caption("Restart    /    Hold the query child to show the dated checkpoint" if durable else
            "Restart    /    Historical checkpoint while the source is slow")
    if not durable:
        lib.update(delay=1150)
    lib.start()
    with stalled_source(lib) if durable else contextlib.nullcontext():
        for i in (0,1):check(i,"Historical")
        if durable:p.hold(1.2)
    for i in (0,1):check(i,"Current")
    lib.sample(97)
    check(0,"Keep this for Friday.")
    check(0,"Archive 12 · Cut 1")
    check(1,"Archive 5 · Cut 1")
    if duet:check(1,"Check the other film▌?")
    caption("Current    /    Same two selections, marks and drafts" if duet else
            "Current    /    Same two selections, marks and draft")
    p.hold(1.6)
    key(0,["Escape"],.5)
    if duet:key(1,["Escape"],.4)
    key(1,["Enter"],1.3)
    key(1,["Escape"],.45)
    if extended:
        caption("Second look    /    Compare the two marked titles")
        key(1,["Down","Space","c"],1.7)
        check(1,"COMPARE MARKS")
        key(1,["Escape","Space","Up"],.55)
        caption("Change sort order    /    Keep the same selection")
        key(1,["s"],.9)
        key(1,["s"],1.1)
        check(1,"›✓ Archive 5 · Cut 1")
        key(1,["s"],.7)
        key(0,["a","Left"],.5)
        check(0,"Friday▌.")
        caption("Small split    /    Continue editing")
        p.resize(97,15)
        p.hold(.6)
        for char in " evening":
            key(0,[char],.13)
        check(0,"Friday evening▌.")
        if durable:
            check(1,"97%  Saved ")
            p.hold(.8)
        key(1,["b"],1.3)
        p.resize(173,30)
        p.hold(.7)
        key(1,["b"],.5)
        if durable:
            with stalled_source(lib):
                caption("Catalog source paused    /    The last check expires after 20 seconds")
                for seconds in (5,10,15):
                    p.hold(4.85)
                    caption(f"Still waiting for Swamp    /    {seconds}s    /    Drafts stay local")
                for i in (0,1):check(i,"Stale",9)
                caption("Source unavailable    /    Last known rows stay visible")
                p.hold(1.5)
        else:
            caption("Source offline    /    Last known rows stay visible")
            lib.update(offline=True,delay=0)
            for i in (0,1):check(i,"Stale")
            p.hold(1.5)
            lib.update(offline=False)
        for i in (0,1):check(i,"Current")
        caption("Reopen the left terminal    /    Restore the cursor inside the draft")
        key(0,["Escape","q"],.8)
        key(0,[lib.launch("left","--mouse"),"Enter"],.7)
        check(0,"Current")
        key(0,["a"],1.5)
        check(0,"Friday evening▌.")
        check(0,"›✓ Archive 12 · Cut 1")
        key(0,["Escape"],.5)
        caption("Right jumps to the last page and back    /    Left keeps browsing")
        key(1,["End"],1.2)
        check(1,"5001 / 5001")
        key(0,["Down","Down"],.5)
        key(1,["Home"],1)
        check(1,"1 / 5001")
        if repair:
            for i in (0,1):
                key(i,["1"],.35)
                check(i,"Winter · Cut 1")
            caption("One title changes    /    Both sessions follow the same record")
            change(single=2)
            for i in (0,1):
                check(i,"Winter · Cut 2")
                check(i,"Current")
            p.hold(1.1)
            if durable:
                caption("Notification withheld    /    Swamp must find the changed record")
                before = lib.reads()
                change(single=3,notify=False)
            else:
                caption("Notification withheld    /    The change hint stays fixed")
                before = (lib.root/"reads").read_text().splitlines()
                lib.update(single=3, notify=False, loseHint=True)
            for i in (0,1):
                check(i,"Winter · Cut 3")
                check(i,"Current")
            if durable:
                after = lib.reads()-before
                assert after["inventory"]>=1 and after["target"]==1 and not after["notice"]
                witness["repair"] = after
            else:
                after = (lib.root/"reads").read_text().splitlines()[len(before):]
                assert "inventory" in after and after.count("target 1")==2 and "full" not in after
            caption("Fresh inventory    /    Both readers recover the missed change")
            p.hold(1.65)
    caption("Detach    /    Restore both shells")
    for i in (0,1):
        key(i,["q"],.35)
        key(i,["stty -a | grep -o ' icanon\\| echo '","Enter"],.4)
    p.hold(.8)
    for i in (1,0): key(i,["exit","Enter"],.35)
    p.shell()
    return witness

if __name__=="__main__":
    duet = "--duet" in sys.argv[2:]
    repair = duet or "--repair" in sys.argv[2:]
    with Library(5000, notices=repair) as lib:
        if repair:
            lib.update(comparable=True)
        lib.start()
        p=Take(sys.argv[1], "Hoardarr Demo · Shared library")
        try:
            record(lib,p,repair or "--extended" in sys.argv[2:],repair,duet)
        finally:
            p.close()
        print(p.bytes,"bytes, restored")
