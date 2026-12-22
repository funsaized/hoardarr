"""Stop only the fixture's archive subprocess after its first durable unlink."""
import time
from library_take import (seed,command,submit,apply,broker,stop,library,cli,repo,shutil,Path,query,sp,hashlib,json,root,uuid)
from command_faults import report

rid,path,sha=seed()
for file in ("installation","identity"):
    Path(file).write_text(str(uuid.uuid4()))
shutil.copytree(library,"export")
writer=broker()
try:
    r=submit(command())
    approval=apply(r,r["library"]["choices"].index("Remove local copy"),exportConfirmed=True)
    assert submit(approval)["state"]=="accepted"
finally:
    stop(writer)

owner=str(uuid.uuid4())
file=repo/"extensions/models/_lib/archive.ts"
assert file.resolve().is_relative_to(repo)
source=file.read_text()
anchor='await ctx.writeResource("archiveIntent", "archive-intent-" + key, record);'
assert source.count(anchor)==1
file.write_text(source.replace(anchor,anchor+'''
      await Deno.writeTextFile(ctx.repoDir+"/../checkpoint-unlink","1",{createNew:true});
      await new Promise(resolve=>setTimeout(resolve,60000));'''))

def sw(*args):
    return json.loads(sp.check_output(["swamp",*args,"--json"],cwd=repo))

for name in ("archives","pipeline","coordinator"):
    definition=sw("behavior","get",name)
    assert definition["name"]==name and definition["id"]
assert cli(repo,"archive","status","--id",approval["key"])["status"]=="queued"
proc=sp.Popen(["swamp","behavior","run","pipeline","runArchive","--stdin","--json"],
              stdin=sp.PIPE,stdout=sp.DEVNULL,cwd=repo,text=True)
try:
    proc.stdin.write(json.dumps(dict(owner=owner,id=approval["key"])))
    proc.stdin.close()
    for _ in range(600):
        if Path("checkpoint-unlink").is_file(): break
        if proc.poll() is not None: break
        time.sleep(.1)
finally:
    if proc.poll() is None: proc.kill()
    proc.wait()
# A killed process may leave only the preceding method's report.
try:
    result=json.loads(report("pipeline"))
    print("Latest pipeline method",result["markdown"].splitlines()[0])
except sp.CalledProcessError:
    print("No pipeline report after process death")
assert Path("checkpoint-unlink").is_file() and not path.exists()
assert proc.returncode<0
intent,=query('specName=="archiveIntent"')
assert intent["requestId"]==approval["key"] and intent["removed"]==[path.name]
assert cli(repo,"archive","status","--id",approval["key"])["status"]=="running"
assert not query('specName=="archive" && attributes.key=="m-3"')
assert hashlib.sha256((root/"export"/path.relative_to(library)).read_bytes()).hexdigest()==sha
file.write_text(source)
sw("run","doctor","--fix")
assert cli(repo,"recover")["owner"]==owner
assert cli(repo,"run")["status"]=="succeeded"
assert cli(repo,"archive","status","--id",approval["key"])["status"]=="completed"
assert len(query('specName=="deliveryReceipt" && attributes.item=="m-3"'))==1
assert len(query('specName=="archive" && attributes.key=="m-3"'))==1
print("Recovered one checkpointed unlink, one retained receipt and one archive outcome.")
