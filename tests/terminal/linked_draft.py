"""Reopen a contextual draft under the same named account. No implicit submit or retarget."""
from pathlib import Path
import json
import sys

from installed import ESC, Owner, query, read, running, seed, write
from matrix import adapter


def check(reader):
    text = "Which version?"
    draft = "The one with the lighthouse"
    seed()
    with running(reader):
        mid = write("messages.put", dict(text=text, subject="m-3"))["id"]
        claim = adapter("work.claim", id=mid)
        adapter("work.reply", id=mid, token=claim["token"],
                reply=dict(kind="question", text="Which scene?", choices=[]))
        p = Owner("linked.cast", "A contextual reply survives a clean exit")
        try:
            p.launch("linked")
            p.see("P", text)
            p.select(text, "Which scene?")
            p.select("Reply", mid[:12])
            p.see(draft, draft)
            p.key("\x04")
            p.shell()
            session = Path("client-linked")
            assert session.stat().st_mode & 0o777 == 0o600
            original = json.loads(session.read_text())
            assert len(query('modelName=="requests" && specName=="message"')) == 1
            p.launch("linked")
            p.key("a")
            assert draft in p.vt.text(), ("lost reply", original.get("draft"), p.vt.text())
            assert original["draft"]["link"] == {"parent": mid, "subject": "m-3"}
            assert original["draft"]["pos"] == len(draft)
            assert mid[:12] in p.vt.text()
            p.see(ESC, "Tonight")
            p.see("a", draft)
            p.see("\r", "Save reply")
            p.select("Save reply", "Subject  m-3")
            assert mid[:12] in p.vt.text()
            p.commit()
            p.leave()
            assert not json.loads(session.read_text()).get("draft")
        finally:
            p.close()
        result = read("messages.get", id=mid)
        reply = read("messages.get", id=result["answeredBy"])
        assert (reply["parent"], reply["subject"], reply["text"]) == (mid, "m-3", draft)
        assert len(query('modelName=="requests" && specName=="message"')) == 2
        assert not query('modelName=="requests" && specName=="request"')
        print("One linked answer, original subject, draft consumed, no acquisition", flush=True)


if __name__ == "__main__":
    check(sys.argv[1])
