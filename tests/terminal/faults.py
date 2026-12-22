"""Socket contract and PTY fault tests against disposable fixtures."""
import json
import os
import socket
import time
import uuid
from shared import Library, Take, ESC, DOWN, clock

def dial(lib):
    s=socket.socket(socket.AF_UNIX)
    s.settimeout(5)
    s.connect(lib.socket)
    return s

def wire(**data):
    return (json.dumps({"v":2,**data})+"\n").encode()

def request(q="", **options):
    return wire(op="read",queryId=str(uuid.uuid4()),consistency="strict",
                query=dict(view="library",q=q,sort="title",limit=30,offset=0) | options)

def get(f):
    while True:
        packet=json.loads(f.readline())
        if packet["kind"] not in ("catalog","heartbeat"):return packet

def contract(lib):
    assert os.stat(lib.socket).st_mode&0o777==0o600
    for invalid in [wire(v=1,op="subscribe"),wire(op="subscribe",role="owner"),
                    wire(op="messages.put"),request(),b"x"*32768,b"\xff\n"]:
        with dial(lib) as s:
            s.sendall(invalid)
            assert not s.recv(1)
    with dial(lib) as s,s.makefile("rb") as f:
        s.sendall(wire(op="subscribe"))
        assert get(f)["kind"] == "ready"
        s.sendall(wire(op="catalogChanged"))
        assert not f.readline()
    with dial(lib) as s,s.makefile("rb") as f:
        for byte in wire(op="subscribe"):s.sendall(bytes([byte]))
        first=get(f)
        assert first["kind"]=="ready"
        old=request("Winter")
        s.sendall(old+wire(op="cancel",queryId=json.loads(old)["queryId"])+request("Archive"))
        page=get(f)
        assert page["kind"]=="page" and page["freshness"]=="current"
        assert page["total"]==4879 and len(page["items"])==len(page["next"])==30
        assert "manifest" not in str(page) and "https" not in str(page)
        chosen=page["items"][2]
        assert chosen["title"]=="Archive 4"
        s.sendall(wire(op="cancel",queryId=page["queryId"])+request("Winter",anchor=chosen["id"]))
        page=get(f)
        assert page["pin"]==chosen and page["total"]==1
        lib.update(single=3)
        delta=get(f)
        assert delta["kind"]=="delta" and delta["base"]==page["revision"]
        assert len(delta["items"])==1 and "Cut 3" in delta["items"][0]["title"]
        # Stop acknowledging. The peer must be disconnected at a bounded depth.
        for i in range(520):lib.sample(i%100)
        frames=0
        while f.readline():frames+=1
        assert frames<=64
    time.sleep(.3)
    with dial(lib) as s,s.makefile("rb") as f:
        s.sendall(wire(op="subscribe",resume=dict(boot=first["boot"],seq=first["throughSeq"])))
        assert get(f)["reset"]
    print("Version, roles, framing, cancellation, pin, delta, backpressure and expired cursor passed")

def stress(lib):
    p=Take()
    try:
        p.key(lib.launch("stress")+"\r",.08)
        p.wait("Current")
        p.key("3b")
        p.wait("LIBRARY")
        p.key(DOWN+" ")
        p.wait("›✓ Archive 2")
        p.key("s")
        p.wait("›✓ Archive 2")
        p.key("s")
        p.wait("›✓ Archive 2")
        p.key(ESC+"[F")
        p.wait("5001 / 5001")
        p.key(ESC+"[H")
        p.wait("1 / 5001")
        p.key("/")
        for n in range(30):
            p.key("\x15Archive "+str(n),.01)
        p.wait("m-29")
        p.key("\r")
        p.wait("EXPLORE · Archive 29")
        p.key("a")
        draft="abcdefghijklmnopqrstuvwxyz"*2
        for i,c in enumerate(draft):
            if i==1:lib.update(burst=4)
            if i%3==0:lib.sample(i+10)
            p.resize(*[(48,14),(120,36),(80,24)][i%3])
            p.key(c,.05)
        p.resize(80,24)
        p.wait(draft+"▌")
        p.wait("Archive 29 · Cut 4")
        p.key("\r")
        p.wait("Read-only")
        p.key(ESC)
        p.key("q")
        p.shell()
        p.key(lib.launch("stress")+"\r",.1)
        p.wait("Archive 29 · Cut 4")
        p.key("a")
        p.wait(draft+"▌")
        # The shared renderer must release the tty on Ctrl-Z and resume
        # the same editor after the supervisor restores raw mode.
        p.key("\x1a")
        p.wait("Stopped")
        p.shell()
        p.key("fg\r")
        p.wait(draft+"▌")
        p.key(ESC+"[20", .01)
        p.key("0~白", .01)
        p.key("夜"+ESC+"[201~")
        draft += "白夜"
        p.wait(draft+"▌")
        # Lose the source, but keep the worker and PTY. Strict must fail closed.
        lib.update(offline=True)
        p.wait("Stale")
        p.wait("Archive 29 · Cut 4")
        with dial(lib) as s,s.makefile("rb") as f:
            s.sendall(wire(op="subscribe")+request())
            assert get(f)["kind"]=="ready"
            assert get(f)["kind"]=="unavailable"
        p.hold(21)
        assert "Stale" in p.vt.text() and draft in p.vt.text()
        t=lib.update(offline=False)
        p.wait("Current",3)
        print("Source restored to current, ms",round((clock()-t)*1000))
        lib.stop()
        p.wait("Reconnecting")
        p.wait(draft)
        lib.start()
        p.wait("Current")
        p.wait(draft)
        print("Sort, paging, rapid Find, 52 resizes, draft, source expiry and service recovery passed")
    finally:
        p.key("\x04")
        p.shell()
        p.close()

def missing(size, reader):
    """A local label may survive deletion. A verification status must not."""
    with Library(size, reader, notices=True) as lib:
        lib.update(comparable=reader=="session")
        lib.start()
        p = Take()
        try:
            p.key(lib.launch("absent")+"\r",.05)
            p.wait("Current")
            p.key("3b",.08)
            p.wait("LIBRARY")
            p.key(DOWN+" "+DOWN+" "+ESC+"[A",.08)
            p.wait("›✓ Archive 2")
            p.key("\r",.08)
            p.wait("Catalog · m-2 ")
            p.wait("Current · read only")
            lib.update(removeMovie=2)
            p.wait(f"{size-1} titles")
            p.wait("Saved selection · Archive 2")
            assert "Catalog · m-2 " not in p.vt.text()
            assert "Current · read only" not in p.vt.text()
            with dial(lib) as sock, sock.makefile("rb") as stream:
                sock.sendall(wire(op="subscribe")+request("Archive 2"))
                assert get(stream)["kind"]=="ready"
                page = get(stream)
                assert page["freshness"] == "current" and page["titles"] == size-1
                assert all(item.get("key") != "m-2" for item in page["items"])
            p.key(ESC,.1)
            p.wait("Not in this reading")
            p.resize(36,10)
            p.wait("Not in this reading")
            assert "Verified" not in p.vt.text()
            p.resize(80,24)
            p.wait("Not in this reading")
            lib.update(removeMovie=0, burst=9)
            p.wait("›✓ Archive 2 · Cut 9")
            p.wait("✓ Archive 3 · Cut 9")
            p.key("\r",.08)
            p.wait("Catalog · m-2 ")
            p.wait("Current · read only")
            print(f"{reader} {size}: open detail lost its authority on removal and recovered by identity")
        finally:
            p.key("\x04",.08)
            p.shell()
            p.close()


if __name__ == "__main__":
    for reader in ("session","paged"):
        for size in (500,5000):
            missing(size, reader)
    with Library(5000) as lib:
        lib.start()
        contract(lib)
        stress(lib)

    # No checkpoint and no healthy source. Never turn a failure into a zero count.
    with Library(500) as lib:
        lib.update(offline=True)
        lib.start()
        p = Take()
        try:
            p.key(lib.launch("fresh", "--ascii --color mono --motion Still")+"\r", .1)
            p.wait("Unavailable")
            p.wait("no reading yet")
            assert "0 titles" not in p.vt.text() and "No matches" not in p.vt.text()
            lib.update(offline=False)
            p.wait("Current", 4)
            p.wait("Archive 2")
            print("An unavailable first reading recovers with ASCII and motion reduced")
        finally:
            p.key("\x04")
            p.shell()
            p.close()
