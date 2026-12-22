"""Verify the offline Compose service from a real terminal and a second command client."""
import json
from pathlib import Path
import subprocess as sp
from take import ROOT, Take


def client(base,kw,path,name):
    assert path.parent.is_dir() and not path.exists() and name.isalnum()
    app=kw["cwd"]
    old=json.loads((app/"reports/messages.get").read_text())
    cli=["exec","-T","hoardarr","python3","-"]
    source=(ROOT/"tests/terminal/installed.py").read_text()
    wire="def connect("+source.split("def connect(")[1].split("def write(")[0]
    script="""from pathlib import Path
import socket,json,os,time,stat,uuid
assert socket.if_nameindex()==[(1,"lo")] and os.getuid()==1000
for _ in range(120):
    paths=list(Path("/tmp").glob("hoardarr-*/command.sock"))
    if paths:break
    time.sleep(1)
sock,=paths
os.chdir(sock.parent)
for file in (sock,sock.parent/"read.sock",sock.parent/"chat.sock"):
    st=file.lstat()
    assert stat.S_ISSOCK(st.st_mode) and st.st_uid==1000 and st.st_mode&0o077==0
# The command broker and Swamp start independently. Reject unexpected
# listeners immediately, even while waiting for the other service.
expected=["0100007F:2382","0100007F:23C9"]
start=time.monotonic()
while True:
    ports=sorted(line.split()[1] for line in Path("/proc/net/tcp").read_text().splitlines()[1:] if line.split()[3]=="0A")
    tcp6=Path("/proc/net/tcp6")
    if tcp6.exists():
        ports.extend(line.split()[1] for line in tcp6.read_text().splitlines()[1:] if line.split()[3]=="0A")
    assert len(ports)==len(set(ports)) and set(ports)<=set(expected),ports
    if ports==expected:break
    if time.monotonic()-start>=120:raise TimeoutError(ports)
    time.sleep(.1)
print("Loopback readiness after socket checks (s)",round(time.monotonic()-start,3),flush=True)
print("One private command host and only expected Swamp and Torlink loopback sockets",ports,flush=True)
"""+wire+"""
cap=cmd("capabilities")
assert cap["reader"]=="companion" and not cap["model"] and not cap["automatic"]
assert cap["profile"]=="compose-vpn-local" and "operations.run" in cap["effects"]
assert "error" in cmd("history.get")
assert "error" in cmd("work.reply")
before=cmd("messages.get",dict(id=OLD))
assert before["state"]=="question" and before["text"]=="Which year?",list(before)
first,stamp=page()
assert {r["key"] for r in first["items"]}=={"m-99123001","m-99123002"}
print("Installed",first["total"],"stable titles and one retained question",flush=True)
row=cmd("owner.read",dict(view="library",filter="all",item="m-99123001"))
assert "control" not in row and row["detail"]["transfer"]["state"]=="paused",list(row)
print("Unprotected link held",flush=True)
args=dict(text="Fresh synthetic question "+NAME,subject="m-99123001")
answer=cmd("messages.put",args,**stamp)
assert answer.get("state")=="complete",answer
assert answer==cmd("messages.put",args,**stamp)==cmd("operations.status",{"key":stamp["key"]})
assert "key conflict"==cmd("messages.put",dict(text="changed"),**stamp)["result"]["error"]
print(json.dumps(dict(key=stamp["key"],state=answer["state"],id=answer["result"].get("id"))),flush=True)
"""
    sp.run([*base,*cli],check=True,**kw,input=("OLD="+repr(old["id"])+"\nNAME="+repr(name)+"\n"+script).encode())
    # Absolute Compose input path, fixed QA project name and private Podman API.
    shell=[*base,"exec","hoardarr","env","PS1=guest $ ","HISTFILE=/dev/null","LANG=C.UTF-8","TERM=xterm-256color",
           "bash","--noprofile","--norc","-i"]
    p=Take(path,"Installed Compose · Tonight and reconnect",shell=(shell,dict(kw["env"],TERM="xterm-256color")))
    try:
        for i in range(2):
            p.key("hoardarr-terminal --session "+name+(" --motion Skip" if i else "")+"\r",.06)
            p.wait("Current",15)
            if not i:
                p.wait("a Ask about Synthetic Delta",15)
                p.key("3")
            p.wait("Synthetic Delta",15)
            p.wait("▌3 Library",10)
            print("Library",p.bytes,flush=True)
            p.key("q")
            p.shell()
    finally:
        p.close()
