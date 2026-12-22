"""Two real owner PTYs recovering the same unsent envelope."""
import json
import os
from pathlib import Path
import sys
from durable import Take, launch, choose, start, stop, broker, query, RIGHT, call


def race(reader):
    service=start(reader)
    writer=broker()
    first=Take("race-one.cast","Hoardarr · recovery · first terminal")
    second=Take("race-two.cast","Hoardarr · recovery · second terminal")
    initial=len(query('specName=="request"'))
    try:
        launch(first,"one")
        choose(first)
        # Lose the endpoint before the key arrives. Share only the private
        # envelope as the common input for two independent recovering PTYs.
        stop(writer)
        first.key("\r")
        first.wait("Unknown")
        first.key("q")
        first.shell()
        saved=Path("command-one").read_bytes()
        with open("command-two","xb") as dest:
            os.fchmod(dest.fileno(),0o600)
            dest.write(saved)
        writer=broker()
        second.resize(48,14)
        launch(first,"one","--mouse")
        launch(second,"two","--color mono")
        for p in (first,second):
            p.wait("Key absent",10)
            # A PTY can expose the first bytes of the status screen before
            # the client commits that frame. Review only a settled, current
            # sheet. The two final confirmations below still race.
            p.hold(.18)
            assert "Key absent" in p.vt.text() and "Current" in p.vt.text()
            assert "[ Get once ]" not in p.vt.text()
            p.key("\r")
            p.wait("[ Back ]")
            p.key(RIGHT+"\r")
            p.wait("[ Back ]")
            assert "[ Get once ]" not in p.vt.text()
            p.key(RIGHT)
            p.wait("[ Get once ]")
        for p in (first,second):
            os.write(p.fd,b"\r")
        for p in (first,second):
            p.wait("Accepted",20)
        rid=first.vt.text().split("Request ")[1][:66]
        assert rid in "".join(second.vt.text().split())
        assert len(query('specName=="request"'))==initial+1
        assert Path("command-one").read_bytes()==Path("command-two").read_bytes()==saved
        frame=json.loads(saved)
        assert call({k:frame[k] for k in ("v","installation","generation","key")}|{"op":"command.status"})["requestId"]==rid
        print(json.dumps(dict(terminals=2,requests=1,key=frame["key"],request=rid)))
        for p in (first,second):
            p.key("q")
            p.shell()
    finally:
        first.close()
        second.close()
        stop(writer,service)


if __name__=="__main__":
    race(sys.argv[1])
