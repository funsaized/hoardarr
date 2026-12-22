"""Default sockets, v1 clients and authenticated peers on the same offline installation."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
import hashlib
import json
import os
from pathlib import Path
import shlex
import socket
import stat
import subprocess as sp
import sys
import time
import uuid

from installed import (cmd, connect, page, packet, program, query, report, repo, root)
from matrix import adapter, owner
from take import Take


def census():
    return query('modelName=="requests" && specName in ["message","ownerCommand"]')


def no_listener():
    assert {n for _,n in socket.if_nameindex()} <= {"lo"}
    for table in ("tcp","tcp6"):
        p=Path("/proc/net")/table
        if p.exists():
            assert not any(row.split()[3]=="0A" for row in p.read_text().splitlines()[1:])


@contextmanager
def serve(reader, runtime, enabled):
    argv=[str(program),"--serve","--reader",reader,"--dir",str(repo)]
    process=sp.Popen(argv+(["--enable"] if enabled else []),cwd=root,stdout=sp.PIPE)
    try:
        assert process.stdout.readline().startswith(("Ready · "+str(runtime)+"/read.sock").encode())
        assert runtime.resolve()==runtime and runtime.stat().st_mode&0o777==0o700
        for name in ("command","read","chat"):
            st=(runtime/(name+".sock")).lstat()
            assert stat.S_ISSOCK(st.st_mode) and st.st_mode&0o777==0o600
            assert st.st_uid==os.getuid()
        duplicate=sp.run(argv+["--runtime",str(root)],cwd=root,capture_output=True,timeout=10)
        assert duplicate.returncode and b"already in use" in duplicate.stderr
        no_listener()
        os.chdir(runtime)
        yield
        no_listener()
    finally:
        os.chdir(root)
        if process.poll() is None:
            process.terminate()
        assert process.wait(120)==0


def observer():
    p=Take(root/"default.cast","Installed observer and Stats")
    try:
        p.key(shlex.join([str(program),"--dir",str(repo),"--observe","--motion","Skip"])+"\r")
        p.wait("Current",35)
        p.wait("Tonight")
        p.key("a")
        p.key("check only")
        p.wait("check only")
        p.key("\r")
        p.wait("Read only")
        p.key("\x04")
        p.shell()
    finally:
        p.close()


def bounded(frame):
    value=packet(frame)
    for data in (b"",value[:-1],b" "*32768+value,b"{\n"):
        with connect("command.sock") as sock:
            try:
                sock.sendall(data)
                sock.shutdown(socket.SHUT_WR)
                assert not sock.recv(1)
            except (ConnectionResetError,BrokenPipeError):
                pass
    # A slow peer cannot block independent reads. A sender gets one
    # response per connection, even if it includes another line.
    with connect("command.sock") as slow:
        slow.sendall(value[:10])
        with ThreadPoolExecutor(4) as pool:
            replies=list(pool.map(lambda _:cmd("capabilities"),range(4)))
        assert all(r["v"]==2 and "messages.put" in r["effects"] for r in replies)
        with connect("command.sock") as peer,peer.makefile("rb") as rd:
            peer.sendall(packet(dict(v=2,op="capabilities"))+value)
            assert json.loads(rd.readline())==replies[0]
            try:
                assert not rd.readline()
            except ConnectionResetError:
                pass
    assert not census()


def submit(frame):
    # Disconnect before the writer can respond. A split codepoint
    # is legal input, and no application frame is sent twice here.
    wire=packet(frame)
    cut=wire.index("白".encode())+1
    with connect("command.sock") as peer:
        peer.sendall(wire[:cut])
        time.sleep(.06)
        peer.sendall(wire[cut:])
    until=time.monotonic()+70
    while time.monotonic()<until:
        result=cmd("operations.status",dict(key=frame["key"]))
        if result["state"]=="complete":
            return result
        assert result["state"] in ("unknown","reserved")
        time.sleep(.2)
    report()
    raise AssertionError("No durable result")


def run(reader):
    assert __debug__ and not census() and root==Path.cwd()
    runtime=Path("/tmp","hoardarr-"+str(os.getuid())+"-"+hashlib.sha256(os.fsencode(repo)).hexdigest()[:12])
    assert not runtime.exists()
    with serve(reader,runtime,False):
        observer()
        assert not cmd("capabilities")["effects"]
        for range_name in ("1h","24h","7d"):
            seen=adapter("library.stats",range=range_name)
            for reading in (seen,owner("library.stats",range=range_name)):
                assert reading["range"]==range_name and reading["transfers"]==0
                assert reading["bytes"] is None and reading["partialHistory"] and "active" not in reading
        assert not census()
        print("PASS observer, no listener or effect, six v1 statistics summaries",flush=True)
    with serve(reader,runtime,True):
        _,stamp=page()
        key=stamp["key"]
        fields=dict(text="白夜 · question without a model")
        frame=dict(v=2,op="messages.put",input=fields,**stamp)
        bounded(frame)
        for field in ("installation","generation","revision"):
            reply=cmd("messages.put",fields,**(stamp|{field:str(uuid.uuid4())}))
            assert reply["state"]=="rejected"
        assert not census()
        # Several slow senders plus four identical background requests
        # cannot borrow the writer or block the authoritative key lookup.
        with ExitStack() as clients, ThreadPoolExecutor(4) as pool:
            for _ in range(4):
                half = clients.enter_context(connect("command.sock"))
                half.sendall(packet(frame)[:12])
            started = [pool.submit(cmd,"runs.history",{}) for _ in range(4)]
            saved = submit(frame)
            history = [t.result(timeout=60) for t in started]
            assert all(item == history[0] and "error" not in item for item in history)

        assert saved["key"]==key and saved["op"]=="messages.put"
        ident=saved["result"]["id"]
        assert cmd("messages.get",dict(id=ident))["actor"]=="terminal-owner"
        print("PASS bounded peers, three stale stamps, split UTF-8 and dropped reply",flush=True)
    with serve(reader,runtime,True):
        page()
        assert cmd("operations.status",dict(key=key))==saved
        assert cmd("messages.put",fields,**stamp)==saved
        changed=cmd("messages.put",dict(text="Different question"),**stamp)
        assert changed["state"]=="rejected" and changed["result"]["error"]=="key conflict"
        assert cmd("operations.status",dict(key=key))==saved
        # A progress event is private to one thread and never a saved reply.
        with connect("chat.sock") as channel:
            chat=dict(id=ident,phase="Checking",text="Local observation",done=False)
            channel.sendall(packet(chat))
            until=time.monotonic()+4
            while cmd("messages.progress",dict(id=ident))["event"]!=chat:
                assert time.monotonic()<until
            assert cmd("messages.progress",dict(id="msg-"+"f"*64))["event"] is None
        history=adapter("messages.get",id=ident)
        assert history["id"]==ident and not history.get("reply")
        rows=census()
        assert len(rows)==2
        a,=[r for r in rows if r.get("key")==key]
        b,=[r for r in rows if r.get("id")==ident]
        assert a["outcome"]["result"]["id"]==b["id"] and b["input"]["text"]==fields["text"]
        print(json.dumps(dict(command=key,message=ident,commands=1,messages=1,live_slots=1,
                              replay="unchanged",tcp_listeners=0)),flush=True)


if __name__=="__main__":
    run(sys.argv[1])
