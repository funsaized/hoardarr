"""Exercise live conversation cells and the separate, durable v1 answer offline."""
import json
import sys
import time

from installed import ESC, Owner, connect, packet, query, read, running, seed, write
from matrix import adapter


def send(channel, mid, text, done=False):
    row = dict(id=mid, phase="Checking" if not done else "Turn finished", text=text, done=done)
    channel.sendall(packet(row))


def check(reader):
    seed()
    question = "Which copy was checked?"
    preview = "Looking at the lighthouse"
    answer = "The lamp is in the east tower."
    with running(reader):
        mid = write("messages.put", dict(text=question, subject="m-3"))["id"]
        claim = adapter("work.claim", id=mid)
        p = Owner("progress.cast", "Conversation · preview, reconnect and read the saved answer")
        try:
            def reopen():
                p.launch("progress")
                p.see("P", question)
                # The first matching output may still belong to a partial
                # redraw. Only a completed, stable selection can open a turn.
                p.hold(.25)
                assert any("›" in line and question in line for line in p.vt.text().splitlines())
                p.select(question, "Turn in progress")

            reopen()
            with connect("chat.sock") as channel:
                start = time.monotonic()
                for i in range(100):
                    send(channel, mid, f"{preview} {i}")
                    send(channel, "msg-"+"f"*64, "Different conversation")
                    p.hold(max(0, start+(i+1)*.04-time.monotonic()))
                    assert "Different conversation" not in p.vt.text()
            p.cell(preview + " 99")
            assert "Draft" in p.vt.text()
            p.see(ESC, "Conversations")
            assert preview not in p.vt.text()
            p.leave()
            assert not read("messages.get", id=mid).get("reply")
            reopen()
            p.cell(preview + " 99")
            adapter("work.reply", id=mid, token=claim["token"],
                    reply=dict(kind="question", text=answer, choices=[]))
            with connect("chat.sock") as channel:
                send(channel, mid, "", True)
            p.cell("R to ")
            assert preview not in p.vt.text()
            p.see("R", answer)
            assert "Draft · Checking" not in p.vt.text()
            p.leave()
        finally:
            p.close()
        durable = read("messages.get", id=mid)
        assert durable["reply"]["text"] == answer and durable["subject"] == "m-3"
        messages = query('modelName=="requests" && specName=="message"')
        assert [item["id"] for item in messages] == [mid]
        assert not query('modelName=="requests" && specName=="request"')
        print(json.dumps(dict(message=mid, fragments=100, reconnect=True, answers=1,
                              requests=0, paid_calls=0)), flush=True)


if __name__ == "__main__":
    check(sys.argv[1])
