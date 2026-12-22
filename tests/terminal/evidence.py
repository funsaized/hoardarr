"""Replay delayed or corrupt fixture frames through the real client and verify painted cells."""
import copy
import datetime
import json
import socket
import uuid

from faults import dial, get, wire
from shared import Library, Take, ESC


def exercise(size):
    with Library(size) as lib, socket.socket(socket.AF_UNIX) as proxy:
        lib.start()
        path = str(lib.root / "relay.sock")
        proxy.bind(path)
        proxy.settimeout(5)
        proxy.listen(2)
        p = Take()
        connections = 0
        def attach():
            nonlocal connections
            client,_ = proxy.accept()
            client.settimeout(5)
            with client.makefile("rb") as stream, dial(lib) as source, source.makefile("rb") as upstream:
                first = json.loads(stream.readline())
                assert first["op"] == "subscribe"
                source.sendall(wire(**first))
                ready = get(upstream)
                assert ready["kind"] == "ready"
                client.sendall(wire(**ready))
                read = json.loads(stream.readline())
                assert read["op"] == "read"
                read["consistency"] = "strict"
                source.sendall(wire(**read))
                # Publication can race with the opening strict read. Relay
                # the event before its page, just as the real service does.
                page = json.loads(upstream.readline())
                while page["kind"] in ("catalog", "heartbeat", "live"):
                    client.sendall(wire(**page))
                    page = json.loads(upstream.readline())
                assert page["kind"] == "page" and page["freshness"] == "current"
                client.sendall(wire(**page))
            connections += 1
            p.wait("Current")
            p.wait("Archive 2")
            if connections > 1:
                p.wait("Check again▌.")
            return client, page
        def absent(term):
            p.hold(.05)
            assert term not in p.vt.text(), p.vt.text()
        def rejected(client, packet):
            client.sendall(wire(**packet))
            p.wait("Reconnecting")
            absent("Current")
            p.wait("Check again▌.")
            client.close()
        try:
            p.key(lib.launch("probe").replace(lib.socket, path)+"\r", .04)
            client, page = attach()
            p.key("aCheck again."+ESC+"[D", .04)
            p.wait("Check again▌.")
            old = copy.deepcopy(page["samples"])
            fresh = copy.deepcopy(old)
            fresh[0].update(bytes=860000000,observedAt=datetime.datetime.now(datetime.UTC)
                            .isoformat(timespec="milliseconds").replace("+00:00","Z"))
            start = page["throughSeq"]
            def event(n,kind,**data):
                return dict(boot=page["boot"],throughSeq=start+n,kind=kind,**data)
            client.sendall(wire(**event(1,"live",samples=fresh)))
            p.wait("E01 86%")
            client.sendall(wire(**event(2,"live",samples=old)))
            p.hold(.05)
            assert "E01 86%" in p.vt.text()
            client.sendall(wire(**event(3,"catalog",invalidated=True)))
            p.wait("Stale")
            client.sendall(wire(**event(3,"heartbeat")))
            absent("Current")
            rejected(client, dict(page,throughSeq=start+3))

            # A notice alone cannot renew a window, even with the same revision.
            client, page = attach()
            start = page["throughSeq"]
            client.sendall(wire(**event(1,"catalog",invalidated=True)))
            p.wait("Stale")
            client.sendall(wire(**event(2,"catalog")))
            absent("Current")
            # Send a skipped sequence. A new connection needs its own real page.
            rejected(client, event(4,"heartbeat"))

            # Even after a real sequence advance, a replay of the fenced
            # observation cannot stand in for a newly checked inventory.
            client, page = attach()
            start = page["throughSeq"]
            client.sendall(wire(**event(1,"catalog",invalidated=True)))
            p.wait("Stale")
            client.sendall(wire(**event(2,"catalog")))
            rejected(client, dict(page, throughSeq=start+2))

            # A duplicated watermark must never turn an invalidation into
            # confirmation. Pages and heartbeats cannot advance it either.
            client, page = attach()
            start = page["throughSeq"]
            client.sendall(wire(**event(1,"catalog",invalidated=True)))
            p.wait("Stale")
            rejected(client, event(1,"catalog"))
            client, page = attach()
            start = page["throughSeq"]
            rejected(client, dict(page, throughSeq=start+1))
            client, page = attach()
            start = page["throughSeq"]
            rejected(client, event(1,"heartbeat"))

            for fault in ("older", "future", "duplicate", "malformed", "wrong_boot", "duplicate_sample",
                          "old_seq", "ambiguous_date", "bad_calendar"):
                client, page = attach()
                reply = copy.deepcopy(page)
                if fault == "older":
                    stamp = datetime.datetime.fromisoformat(page["observedAt"])-datetime.timedelta(seconds=1)
                    reply["observedAt"] = stamp.isoformat(timespec="milliseconds").replace("+00:00","Z")
                elif fault == "future":
                    stamp = datetime.datetime.now(datetime.UTC)+datetime.timedelta(seconds=2)
                    reply["observedAt"] = stamp.isoformat(timespec="milliseconds").replace("+00:00","Z")
                elif fault == "duplicate":
                    reply["items"][1]["id"] = reply["items"][0]["id"]
                elif fault == "malformed":
                    del reply["items"][0]["phase"]
                elif fault == "wrong_boot":
                    reply["boot"] = str(uuid.uuid4())
                elif fault == "duplicate_sample":
                    reply["samples"].append(reply["samples"][0])
                elif fault == "ambiguous_date":
                    reply["observedAt"] = "12/01/2026"
                elif fault == "bad_calendar":
                    reply["samples"][0]["observedAt"] = "2026-02-30T12:00:00Z"
                else:
                    reply["throughSeq"] -= 1
                rejected(client, reply)
            client, page = attach()
            p.key("\x04",.05)
            p.shell()
            client.close()
            return dict(size=size,connections=connections,invalid_frames=connections-1,
                        late_sample_ignored=True,notice_requires_page=True,restored=True)
        finally:
            p.close()


if __name__=="__main__":
    for size in (500,5000):
        print(json.dumps(exercise(size)),flush=True)
