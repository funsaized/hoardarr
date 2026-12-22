"""Local PTY probes. Measures from write through matching a complete terminal cell string."""
from take import Take, clock, ESC, ROOT
import math
import os
import secrets
import signal
import hashlib
import sys


def summary(label, values):
    values.sort()
    print(label,len(values),"p50 p95 p99 max (ms)", *[round(1000*values[math.ceil(len(values)*p)-1],2) for p in (.5,.95,.99,1)])


def probe(p, w=80, h=24):
    print(f"Local {w}x{h}")
    p.resize(w,h)
    launches=[]
    edits=[]
    for n in range(30):
        name="probe-"+secrets.token_hex(5)
        start=clock()
        os.write(p.fd,("terminal/hoardarr --session "+name+" --delay 2500\r").encode())
        p.wait("Demo")
        os.write(p.fd,b"a")
        p.wait("› a▌")
        launches.append(clock()-start)
        if (w,h)!=(80,24):
            os.write(p.fd,b"\x04")
        elif n==0:
            p.key(ESC+"[20",.01)
            p.key("0~?q\r\n/:"+ESC+"[20",.03)
            p.key("1~")
            p.wait("Pasted 2 lines")
            p.key("\x1f")
            p.wait("› a▌")
            p.key("\x1a")
            p.wait("Stopped")
            p.shell()
            p.key("fg\r")
            p.wait("› a▌")
            p.resize(31,7)
            p.wait("Enlarge for actions")
            p.resize(80,24)
            p.wait("› a▌")
            os.kill(os.tcgetpgrp(p.fd),signal.SIGTERM)
        elif n==1:
            pid=os.tcgetpgrp(p.fd)
            child=int(open(f"/proc/{pid}/task/{pid}/children").read().strip())
            os.kill(child,signal.SIGKILL)
        else:
            if n==2:
                p.wait("The Snow Line")
                begin=p.bytes
                for j in range(1000):
                    t=clock()
                    os.write(p.fd,b"b" if j%2==0 else b"\x7f")
                    p.wait("› ab▌" if j%2==0 else "› a▌")
                    edits.append(clock()-t)
                print("PTY bytes per edit",(p.bytes-begin)/1000)
            os.write(p.fd,b"\x04")
        p.shell()
    summary("launch through first echoed key",launches)
    if edits:
        summary("edit",edits)


if __name__=="__main__":
    print("launcher SHA256",hashlib.sha256((ROOT/"terminal/hoardarr").read_bytes()).hexdigest())
    p=Take()
    try:
        probe(p)
        probe(p,48,14)
        probe(p,120,36)
    finally:
        p.close()
