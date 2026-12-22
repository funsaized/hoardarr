"""Conflict between a PTY draft and a second authenticated terminal client."""
from installed import Owner, seed, write, sys, query, read, running, END, ESC, RIGHT, uuid

def check(reader, label="edit"):
    with running(reader):
        original=dict(text="Friday mysteries "+uuid.uuid4().hex[:6],cadence="friday",
                     timezone="America/New_York",limit=3,genres=["Mystery"],region="US",acquisition="suggestions")
        id=str(uuid.uuid4())
        write("briefs.save",dict(settings=original,id=id,revision=0,useTaste=False))
        p=Owner(label+".cast","Two terminals · compare saved rule and draft")
        try:
            p.launch(label)
            p.see("B","New brief")
            p.select(original["text"],"Criteria and permission")
            p.select("Edit","Edit brief")
            p.see("\r","Save changes")
            p.see("\r","[ Back ]")
            p.key(END)
            p.cell("Enter Confirm")
            p.see(RIGHT,"[ Save changes ]")
            update=dict(original,text="Different mysteries",limit=1)
            write("briefs.save",dict(settings=update,id=id,revision=1,useTaste=True))
            p.cell("R Compare revisions")
            p.key("\r")
            p.cell("R Compare revisions")
            p.see("R","Current revision 2")
            p.cell("Draft based on revision 1")
            p.cell("Different mysteries")
            p.cell(original["text"])
            p.select("Open current brief","Revision 2")
            p.cell("Different mysteries")
            p.see(ESC,"Current revision 2")
            p.select("Review draft against current","Edit brief")
            p.see("\r","Save changes")
            p.cell("Replace revision 2")
            p.key(ESC)
            p.leave()
        finally:
            p.close()
        stored=read("briefs.get",id=id)["brief"]
        assert stored["revision"]==2 and stored["settings"]["limit"]==1 and stored["useTaste"]
        assert stored["settings"]["text"]==update["text"]
        versions=query('modelName=="requests" && name=="brief-'+id+'" && version>=0')
        assert sorted(r["revision"] for r in versions)==[1,2]
        print("Stale armed preview held; current and draft preserved. Two versions exactly.",id,flush=True)

if __name__=="__main__":
    seed()
    check(sys.argv[1])
