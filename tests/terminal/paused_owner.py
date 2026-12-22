"""Test the installed terminal's Resume review against a paused simulation.

A test peer supplies the protected observation and reply. The enrolled command
host is deliberately unavailable. Only the offline pipeline fixture in pause.py
can control this generated item. Never import or run on an enrolled installation.
"""
import hashlib
import sys
from pause import digest, run, session, state
from installed import (Owner, cmd, packet, query, read, running, page, root, repo,
                       DOWN, END, RIGHT, ESC, sp, json)
from durable import deno, HERE
from fast_owner import delayed


def compose(**inputs):
    raw=sp.check_output([*deno,HERE/"resume_projection.ts"],input=packet(inputs))
    return json.loads(raw)


def trial(reader):
    assert json.loads(state.read_text())["controls"]==2
    control=hashlib.sha256(packet(["transfer-session",session]).rstrip()).hexdigest()
    args=dict(target="m-3",revision=digest,control=control)
    run("pipeline","resolveAttention",dict(action="pause",**args))
    assert json.loads(state.read_text())["status"]=="paused"
    run("pipeline","sampleTransfers",{})
    for path in (repo/"payload/downloads",repo/"payload/library"):
        path.mkdir(parents=True,exist_ok=True)
    with running(reader):
        _,stamp=page()
        snapshot=read("owner.read",view="library",filter="all",item="m-3")
        assert not snapshot.get("control")
        assert cmd("operations.resolve",dict(action="resume",**args),**stamp)["state"]=="rejected"
        assert json.loads(state.read_text())["controls"]==3
        presentation=compose(snapshot=snapshot,session=session)
        assert presentation["control"]==control
        p=Owner("paused.cast","Offline simulation · Resume one paused transfer")
        try:
            p.launch("paused")
            p.see("Y","Library shelves")
            p.select("All titles","Paper Machines")
            with delayed() as (gate,_):
                for _ in range(8):
                    if any("Paper Machines" in l and l.strip().startswith("›") for l in p.vt.text().splitlines()):
                        break
                    p.key(DOWN,.2)
                p.key("\r",.2)
                peer,_=gate.accept()
                with peer:
                    request=json.loads(peer.makefile("rb").readline(32769))
                    assert request["op"]=="owner.read" and request["input"]["item"]=="m-3",request
                    peer.sendall(packet(presentation))
                p.cell("Resume")
                p.select("Resume","Resume this exact download")
                p.see(ESC,"Compare releases")
                assert json.loads(state.read_text())["controls"]==3
                p.select("Resume","Resume this exact download")
                p.key(END,.1)
                p.see(RIGHT," Back ")
                p.see("\r","reply unconfirmed")
                peer,_=gate.accept()
                with peer:
                    frame=json.loads(peer.makefile("rb").readline(32769))
                    assert frame==json.loads((root/"pending-paused").read_text())["frame"]
                    typed=compose(frame=frame,expected=control)
                    assert typed==dict(action="resume",**args)
                    run("pipeline","resolveAttention",typed)
                    data=json.loads(state.read_text())
                    assert data["controls"]==4 and data["status"]=="downloading"
                    peer.sendall(packet(dict(key=frame["key"],state="complete",op=frame["op"],
                        result=dict(status="succeeded",note="Synthetic downloader"))))
                p.cell("Recorded")
                p.cell(frame["key"])
            p.leave()
        finally:
            if p.prompt not in p.vt.text():print(p.vt.text(),flush=True)
            p.close()
    row,=query('specName=="operatorDecision"')
    assert row["action"]=="resume" and row["control"]==control and row["revision"]==digest
    print(json.dumps(dict(controls=data["controls"],resume=frame["key"],target=row["target"],
                          provider="test double",observation="synthetic",back=0,confirmed=1)))


if __name__=="__main__":
    trial(sys.argv[1])
