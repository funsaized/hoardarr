"""Two independent Swamp processes share the requests lock in one disconnected demo."""
from concurrent.futures import ThreadPoolExecutor
from hunting import seed,repo,run,query,uuid,json,Path
from hunt_switch import config
from datetime import datetime,timedelta,timezone
from command_faults import report

seed()
for name in ("installation","identity"):
    Path(name).write_text(str(uuid.uuid4()))
def contend(d):
    run("requests","reserveMedia",operation="forecast",attempt=d["attempt"])
def demand(i,source):
    return dict(attempt=str(uuid.uuid4()),target="m-"+str(i),source=source,estimate=100)
contenders=[demand(1,"brief"),dict(demand(2,"feed"),region="US")]
shares=[demand(i,"direct") for i in (1,2,3)]
config("requests",forecast=dict(limits=dict(count=1,film=200,weekly=200,regional=1),
    bids=contenders+shares,expires=(datetime.now(timezone.utc)+timedelta(minutes=4)).isoformat().replace("+00:00","Z"),paused=False))
with ThreadPoolExecutor(max_workers=2) as pool:
    list(pool.map(contend,contenders))
def book():
    r,=query('name=="media-reservations"')
    return r["account"]
b=book()
assert sorted(x["decision"] for x in b["decisions"])==["count","reserved"] and len(b["charges"])==1,b
contend(contenders[0])
assert book()==b
contend(shares[int(b["charges"][0]["target"][2:])-1])
contend(shares[2])
assert [x["decision"] for x in book()["decisions"]][-2:]==["shared","reserved"]
print(json.dumps(book()))
import shutil
import tempfile
staging=repo/"payload/downloads"
free=shutil.disk_usage(staging).free
required=2*query('specName=="movie"')[0]["bytes"]+1048576
margin=128*2**20
assert free>required+margin
config("requests",floor=free-required-margin)
owner=str(uuid.uuid4())
run("coordinator","acquire",owner=owner)
args=dict(owner=owner,operation="add",items=[dict(target="m-3",hash="a"*40)])
run("requests","reserveMedia",**dict(args,operation="check"))
with tempfile.TemporaryFile(dir=repo/"payload") as competing:
    chunk=b"Z"*2**20
    for _ in range(384): competing.write(chunk)
    competing.flush()
    print("Competing writer",free,shutil.disk_usage(staging).free,required)
    try:
        run("requests","reserveMedia",**args)
    except Exception:
        assert "insufficient space" in report("requests")
    else:
        raise AssertionError("Headroom consumed, yet add admitted")
    assert not book()["charges"][-1]["uncertain"]
    assert not query('name=="media-reservations"')[0]["space"]
run("requests","reserveMedia",**args)
# Process has exited before add. Neither another writer nor replay may issue it.
try:
    run("requests","reserveMedia",**args)
except Exception:
    assert "unresolved" in report("requests")
else:
    raise AssertionError("Duplicate add admitted")
r,=query('name=="media-reservations"')
assert len(r["space"])==1 and r["space"][0]["phase"]=="adding"
assert not list((repo/"payload/downloads").iterdir()) and not list((repo/"payload/library").iterdir())
run("coordinator","release",owner=owner)
print("Crash before add held, both directories empty")
