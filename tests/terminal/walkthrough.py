"""Read from two installed owner sessions with no write authority. See milestone3.py."""
from installed import Owner, seed, read, cmd, running, sys, query, ESC, END, RIGHT, Path


def downgrade(reader):
    p=Owner("downgrade.cast","The same installation reopens with writes disabled")
    try:
        with running(reader):
            p.launch("downgrade")
            p.see("O","Preview plan")
            p.select("Preview plan","[ Back ]")
            p.see(END,"Enter Confirm")
            p.see(RIGHT,"[ Preview plan ]")
        with running(reader,False):
            p.cell("Read only · Esc Back")
            p.cell("[ Back ]")
            p.see("\r","No command sent.")
            p.leave()
            assert not Path("pending-downgrade").exists()
            assert not query('specName=="ownerCommand"')
    finally:
        p.close()


def walk(reader):
    with running(reader,False):
        assert read("library.find",text="Radio")[0]["key"]=="m-3"
        assert read("library.find",text="nonexistent")==[]
        assert cmd("library.find",dict(text=""))["error"]=="invalid"
        assert read("cases.get",id="m-3")["title"]=="Radio Salt"
        assert cmd("cases.get",dict(id="m-49")) is None
        assert "no longer" in read("cases.get",id="incident:"+"a"*64)["state"]
        assert cmd("history.get")["error"]=="unauthorized"
        p=Owner("walkthrough.cast","A read-only terminal · look up a holding, settings, stats and service")
        try:
            p.launch("tour")
            p.see("O","Preview plan")
            p.select("Preview plan","No command sent.")
            assert not Path("pending-tour").exists() and "Enter Confirm" not in p.vt.text()
            p.see(ESC,"Preview plan")
            p.see(ESC,"Tonight")
            p.see("Y","Look up a holding")
            p.select("Look up a holding","Name or ID")
            p.key("m-3",.2);p.see("\r","1 match")
            p.select("Radio Salt","Timeline and attempts")
            p.select("Case evidence","subject")
            p.cell("m-3")
            p.cell("Radio Salt")
            p.see(ESC,"Timeline and attempts")
            p.see("]","subject")
            p.see(ESC,"Timeline and attempts")
            p.see(ESC,"Change search")
            p.see(":", "Actions")
            p.select("Reference","Imported history")
            p.select("Inputs, results and replay","request resolve")
            p.select("request resolve","Saves the candidate list.")
            p.see(ESC,"Versioned commands")
            p.see(ESC,"Imported history")
            p.select("Imported history","Title or evidence")
            p.key("Radio",.2);p.see("\r","0 matching records")
            p.see(ESC,"Title or evidence")
            p.see(ESC,"Inputs, results and replay")
            p.see(ESC,"Actions")
            p.select("Settings","Contrast · dark")
            p.cell("Read only")
            p.select("Contrast · dark","Contrast  dark")
            p.leave()
            p.launch("tour")
            p.see("Z","Cursor readings")
            p.select("7d range","7d   ")
            p.select("Cursor readings","Times in UTC")
            p.see("\r","Interval")
            p.see(ESC,"Times in UTC")
            p.see(ESC,"Cursor readings")
            p.see(ESC,"24h   ")
            p.see(ESC,"Tonight")
            p.see("H","Attempts and last success")
            p.select("Connection, VPN and last change","Check again")
            p.cell("Command host  read only")
            p.select("Service feed","Pause here")
            p.select("Pause here","Paused here")
            p.select("Resume feed","Pause here")
            p.see(ESC,"Paused here")
            p.leave()
        finally:
            p.close()
        assert not query('modelName=="requests" && specName in ["message","ownerCommand","arrivalMark","request","briefDecision"]')
        print("Two read-only sessions. No command, message, request, mark or decision.",flush=True)

if __name__=="__main__":
    seed()
    walk(sys.argv[1])
    downgrade(sys.argv[1])
