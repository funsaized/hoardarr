"""Fence and restore the disconnected test installation into four new directories."""
import hashlib
import json
from pathlib import Path
import re
import subprocess as sp


def sha(path):
    assert path.resolve()==path and path.is_file()
    with path.open("rb") as stream:
        return hashlib.file_digest(stream,"sha256").hexdigest()


def verify(snapshot, roots):
    manifest=json.loads((snapshot/"manifest.json").read_text())
    assert manifest["id"]==snapshot.name and set(roots)=={r["label"] for r in manifest["roots"]}
    sizes={}
    for row in manifest["roots"]:
        label=row["label"]
        target=roots[label]
        assert sha(snapshot/(label+".tar"))==row["archiveSha256"]
        files={e["path"]:e for e in row["files"]}
        seen=set()
        for path in target.rglob("*"):
            assert not path.is_symlink()
            if path.is_dir():continue
            key=str(path.relative_to(target))
            assert key in files and path.stat().st_size==files[key]["bytes"]
            assert path.stat().st_mode&0o7777==files[key]["mode"] and sha(path)==files[key]["sha256"]
            seen.add(key)
        assert seen==set(files) and len(seen)==len(row["files"])
        sizes[label]=len(seen)
    return sizes


def snapshot(name):
    assert __debug__ and re.fullmatch(r"[a-z0-9]{2,24}",name)
    root=Path("/evidence")/name
    root.mkdir(mode=0o700)
    paths=["/instance","/library","/downloads","/state"]
    assert not json.loads(sp.check_output(["swamp","run","history","--active","--json"],cwd="/instance"))["runs"]
    # Neither the scheduler nor the terminal is running, and Compose has
    # stopped the daemon. Keep the operator lock until the frozen copy exists.
    script="""
import { createSnapshot } from "./src/maintenance.ts";
import { withOperatorGate, ownershipDirectory, readLease } from "./extensions/models/_lib/runtime.ts";
import { ensureIdle } from "./src/install.ts";
import { readConfig } from "./src/config.ts";
const [destination,...paths] = Deno.args;
const repo = paths[0];
const config = await readConfig(repo+"/hoardarr.yaml");
if (config.profile!=="compose-vpn-local" || config.schedule.enabled ||
   config.paths.staging!=="/downloads" || config.paths.state!=="/state/torlink" ||
   config.paths.library!=="/library") throw Error("Unexpected test roots");
console.log(await withOperatorGate(repo,true,async()=>{
  await ensureIdle(repo);
  if(await readLease(await ownershipDirectory(repo)+"/lease.json")) throw Error("Active lease");
  return await createSnapshot(paths.map(path=>({path,label:path.slice(1)})),destination);
}));
"""
    path=Path(sp.check_output(["deno","eval","--cached-only","--no-config",script,root,*paths],
                 cwd="/opt/hoardarr",text=True).strip())
    assert path.parent==root
    targets={p[1:]:root/("restored"+p.replace("/","-")) for p in paths}
    mapping=root/"mapping.json"
    mapping.write_text(json.dumps({k:str(v) for k,v in targets.items()}))
    result=json.loads(sp.check_output(["/opt/hoardarr/bin/hoardarr","restore","--dir","/instance","--json",
                        "--snapshot",path,"--mapping",mapping],cwd="/opt/hoardarr"))
    assert result["restored"]
    print(json.dumps(dict(snapshot=path.name,verified=verify(path,targets),manifest=sha(path/"manifest.json"))))


if __name__=="__main__":
    import sys
    snapshot(sys.argv[1])
