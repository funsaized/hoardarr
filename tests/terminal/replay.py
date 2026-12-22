"""Drive the real persistent reader from isolated synthetic behavior observations."""
import subprocess as sp
import sys
import uuid
import json
from durable import Take, launch, query, HERE, deno, Path, DOWN

for file in ("installation","identity"):
    Path(file).write_text(str(uuid.uuid4()))
reader=sp.Popen(deno+[HERE/"replay.ts",sys.argv[1]],stdin=sp.PIPE,stdout=sp.PIPE,text=True)

def step(name,label):
    print(name,flush=True)
    print(name,file=reader.stdin,flush=True)
    assert reader.stdout.readline().strip()=="OK "+name
    p.wait(label,30)
    if name=="99": p.wait("+8 MiB / 2s",30)
    p.hold(.35)
    print([r for r in p.vt.text().splitlines() if "›" in r])
    assert label in p.vt.text(),p.vt.text()

p=Take("replay.cast","Hoardarr Demo · Delivery and recovery")
try:
    assert reader.stdout.readline().strip()=="Ready"
    p.resize(106,34)
    launch(p)
    p.key("4")
    p.wait("Accepted",20)
    p.key("A")
    p.wait("ACTIVE ONLY")
    for name,expected in [
        ("selected","Submission pending"),("downloading","Downloading"),("99","99%"),
        ("lost","Downloading"),("alternate","Downloading"),("seeding","Seeding"),
        ("100","100% · Seeding"),("paused","Seed paused"),("lost","Seeding"),
        ("seed-stopped","Seed stopped"),("transfer-ready","Ready to copy"),("conflict","Copy failed"),
        ("safe","Staging kept"),("published","Published"),("cleanup","Now in Recent")]:
        step(name,expected)
    p.key("\r")
    p.wait("Cleanup pending",20)
    step("100","Cleanup pending")
    step("transferred","Staging cleared")
    step("lost","Staging cleared")
    step("boot","8 jobs")
    p.key("\x1b[H")
    p.wait("Waiting on VPN",30)
    p.wait("Amber")
    p.hold(.8)
    step("settled","Resumed")
    p.wait("244 MiB")
    p.hold(1)
    print(p.vt.text())
    rows=query('specName=="transferObservation" && modelName=="pipeline" && name!="transfer-health-movie-3"')
    assert len(rows)==6 and sum(r["recovery"]["state"]=="admitted" for r in rows)==3
    assert sum(r["decision"]=="progress" for r in rows)==2
    assert all(r["transitions"][0]["block"]=="vpn" for r in rows)
    assert len(query('specName=="deliveryReceipt"'))==3
    p.key("q")
    p.shell()
    print(json.dumps(dict(admitted=3,growing=2,receipts=3)))
finally:
    p.close()
    reader.terminate()
    reader.wait()
