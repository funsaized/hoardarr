"""A real failed final claim, same revision replay and stale-turn denial."""
from durable import deno, HERE
from matrix import (seed, running, sys, write, read, query, sp, repo, adapter, json, report,
                    cmd, Owner, ESC)
from installed import page

def check(reader):
    text="Inspect the retry policy"
    with running(reader):
        mid=write("messages.put",dict(text=text,subject="m-3"))["id"]
    sp.run(deno+[HERE/"last_attempt.ts"],check=True)
    claim=adapter("work.claim",id=mid)
    try:
        result=json.loads(sp.check_output(["swamp","behavior","run","requests","delayMessage","--stdin","--json"],
            cwd=repo,input=json.dumps(dict(id=mid,token=claim["token"])),text=True))
        assert result["status"]=="succeeded"
    except BaseException:
        report()
        raise
    with running(reader):
        held=read("messages.get",id=mid)
        assert held["retryHold"] and not held.get("working")
        old=dict(id=mid,revision=held["retryHold"])
        p=Owner("turn.cast","Inbox · retry a held turn and return to the same thread")
        try:
            p.launch("turn")
            p.see("P",text)
            p.select(text,"Retry turn")
            p.select("Retry turn","Return this turn")
            p.commit()
            p.leave()
        finally:
            p.close()
        row,=query('modelName=="requests" && specName=="ownerCommand" && attributes.op=="messages.retry"')
        assert row["actor"]=="terminal-owner" and row["outcome"]["state"]=="complete"
        _,stamp=page()
        stamp["key"]=row["key"]
        stamp["revision"]=row["revision"]
        assert cmd("messages.retry",old,**stamp)==read("operations.status",key=row["key"])
        stale=cmd("messages.retry",old,**page()[1])
        assert stale["state"]=="rejected",stale
        report()
        message,=query('modelName=="requests" && specName=="message"')
        assert message["id"]==mid and message["retries"]==0 and not message.get("retryHold")
        assert message["resumed"]["key"]==row["key"] and not message.get("requestId")
        assert not query('modelName=="requests" && specName=="request"')
        print("One retry, unchanged message ID, old hold rejected, no acquisition",flush=True)

if __name__=="__main__":
    seed()
    check(sys.argv[1])
