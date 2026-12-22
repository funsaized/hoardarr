"""Time reattachment and lost notifications. All writes go through the fixture driver."""
import argparse
import collections
import json
import os
import sys
import time

from benchmark import paint, quantiles
from shared import Library, Take, DOWN, ESC, clock
from faults import dial, wire, get, request
from parallel import reconnect


def check(lib, token="Winter"):
    with dial(lib) as peer,peer.makefile("rb") as stream:
        peer.settimeout(60)
        peer.sendall(wire(op="subscribe")+request(token))
        assert get(stream)["kind"]=="ready"
        page=get(stream)
        assert page["kind"]=="page" and page["freshness"]=="current"
        return page


def measured(lib, count=100, missed=True, failures=False):
    times=collections.defaultdict(list)
    p=Take()
    evidence=[]
    case="initial"
    def send(keys):
        os.write(p.fd,keys.encode())
    def wait_for(*terms):
        end=clock()+60
        while True:
            text=p.vt.text()
            if all(term in text for term in terms):
                return clock()
            assert clock()<end and p.pump(.1), "No matching current recovery frame"
    def end(label,t):
        times[label].append((clock()-t)*1000)
    def open_saved(t, label):
        send(lib.launch("parked")+"\r")
        wait_for("Current","›✓ Archive 36","1 marked")
        end(label+"_selected", t)
        send("a")
        wait_for("Current","Return later▌.","›✓ Archive 36")
        end(label, t)
    def detach():
        send("\x04")
        p.shell()
    try:
        lib.start()
        send(lib.launch("parked")+"\r")
        wait_for("Archive 2","Current")
        sock=reconnect(lib)
        if missed:
            for i in range(count):
                case="missed_single"
                previous=check(lib)
                start,write,ack,visible=paint(lib,p,"single",1001+i,notify=False)
                times[case].append(1000*(visible-write))
                page=check(lib)
                assert page["revision"]!=previous["revision"]
                assert page["items"][0]["key"]=="m-1"
                assert f"Winter · Cut {1001+i}" in page["items"][0]["title"]
                evidence.append([round(1000*(v-start),3) for v in (write,ack,visible)])
        if failures:
            for i in range(count):
                case="offline"
                began=lib.update(offline=True)
                wait_for("Stale","Archive 2")
                end("stale",began)
                with dial(lib) as s,s.makefile("rb") as stream:
                    s.sendall(wire(op="subscribe")+request("Winter"))
                    assert get(stream)["kind"]=="ready" and get(stream)["kind"]=="unavailable"
                case="restored"
                t=lib.update(offline=False)
                wait_for("Current","Archive 2")
                assert check(lib)["items"][0]["key"]=="m-1"
                end(case,t)
        case="park"
        send("3b")
        wait_for("LIBRARY","Archive 2")
        send(DOWN*35+" ")
        wait_for("›✓ Archive 36","1 marked")
        send("aReturn later."+ESC+"[D")
        wait_for("Return later▌.")
        detach()
        for i in range(count):
            case="warm"
            open_saved(clock(),case)
            detach()
        # Reattachment with an absent client, followed by an already connected
        # client losing its service. Include all startup, retry and resync work.
        for i in range(count):
            case="restart"
            lib.stop()
            t=lib.start()
            open_saved(t,case)
            case="reconnect"
            lib.stop()
            wait_for("Reconnecting","Return later▌.","›✓ Archive 36")
            t=lib.start()
            wait_for("Current","Return later▌.","›✓ Archive 36")
            end(case,t)
            assert check(lib, "Archive 36")["items"][0]["key"]=="m-36"
            detach()
            if (i+1)%10 == 0:
                print("reattach",i+1,file=sys.stderr,flush=True)
        assert all(len(series)==count for series in times.values())
        return dict(reader=lib.reader, ms={k:quantiles(v) for k,v in times.items()},
                    socket_ms=sock, read_after_write=len(evidence),
                    missed_write_ack_paint_ms=evidence, bytes=p.bytes,
                    missed_inputs=count-len(times["warm"]),timeouts=0)
    except BaseException:
        print(json.dumps(dict(failed=case,elapsed="Infinity",
                              completed={k:quantiles(v) for k,v in times.items() if v})),
              file=sys.stderr,flush=True)
        raise
    finally:
        if "demo $" not in p.vt.text():
            send("\x04")
            p.shell()
        p.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("size",type=int,choices=(500,5000))
    parser.add_argument("--count",type=int,default=100)
    parser.add_argument("--faults",action="store_true")
    parser.add_argument("--frozen-hint",action="store_true")
    options=parser.parse_args()
    with Library(options.size,notices=True) as lib:
        lib.update(comparable=True)
        if options.frozen_hint:
            lib.update(loseHint=True)
        print(json.dumps(dict(size=options.size,frozen_hint=options.frozen_hint,
                              **measured(lib,options.count,failures=options.faults))),flush=True)
