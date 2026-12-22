"""Second implementation of the mapping checks for disposable rehearsals.

Use inventory output paths only. Validate the exported paths against an explicit
root before opening a file. Never open a private Swamp datastore directly.
"""
from collections import Counter
import hashlib
import json
from pathlib import Path
import stat
import sys
import uuid

def packed(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(',', ':'))

def digest(obj):
    return hashlib.sha256(packed(obj).encode()).hexdigest()

def sha(path):
    assert path.resolve()==path and stat.S_ISREG(path.lstat().st_mode)
    with path.open("rb") as stream:
        return hashlib.file_digest(stream,"sha256").hexdigest()

def verify(export, imported, media, staging):
    assert __debug__
    export,imported,media,staging=map(Path,(export,imported,media,staging))
    for root in (export,imported,media,staging):
        assert root.resolve()==root and root.is_dir()
    source=json.loads((export/"export.json").read_text())
    assert source==json.loads((imported/"source.json").read_text())
    index=json.loads((imported/"catalog.json").read_text())
    mapping=json.loads((export/"mapping-v1.json").read_text())
    assert mapping==json.loads((imported/"mapping-v1.json").read_text())
    identity=source["installation"]
    records=source["records"]
    by_key={packed([r["group"],r["key"]]):r["value"] for r in records}
    assert list(by_key)==sorted(by_key) and len(records)==len(by_key)
    assert mapping["format"]=="mapping-v1" and not mapping["unresolved"]
    assert mapping["installation"]==identity and mapping["schemas"]["library"]==source["version"]
    assert mapping["counts"]==Counter(r["group"] for r in records)
    assert mapping["context"]==by_key[packed(["installation","mapping-v1"])]
    assert mapping["exportDigest"]==source["digest"]==digest([identity,records])
    checksum=mapping.pop("digest")
    assert checksum==digest(mapping)
    links={r["source"]:r for r in index["crosswalk"]}
    assert len(links)==len(records)==len(index["crosswalk"])==len(mapping["handles"])
    reverse={}
    for row in mapping["handles"]:
        key=row["source"]
        assert row["digest"]==links[key]["digest"]==digest(by_key[key]),key
        handle=str(uuid.uuid5(uuid.NAMESPACE_DNS,packed(["hoardarr",identity,key])))
        assert row["refs"]==links[key]["refs"] and handle==row["handle"]
        assert handle not in reverse and mapping["inverse"][handle]==key
        reverse[handle]=key
    assert reverse==mapping["inverse"] and set(reverse.values())==set(by_key)
    def objects(path):
        directory=path/"objects"
        out=set()
        if directory.exists():
            for entry in directory.iterdir():
                assert sha(entry)==entry.name
                out.add(entry.name)
        return out
    assert objects(export)==objects(imported)
    files={}
    for group,root in (("library-file",media),("staging-file",staging)):
        expected={r["key"]:r["value"] for r in records if r["group"]==group}
        actual={}
        for path in root.rglob("*"):
            assert not path.is_symlink()
            if path.is_dir():continue
            rel=str(path.relative_to(root))
            value=expected[rel]
            meta=path.lstat()
            id=value["identity"]
            assert (str(meta.st_dev),str(meta.st_ino),meta.st_size)==(id["device"],id["inode"],id["bytes"])
            # Deno exposes ctime to whole seconds on some kernels.
            assert id["changed"] in (meta.st_ctime_ns//10**6,meta.st_ctime_ns//10**9*1000)
            assert id["modified"]==meta.st_mtime_ns//10**6
            assert meta.st_size==value["bytes"] and sha(path)==value["sha256"]
            actual[rel]=value
        assert actual==expected
        files[group]=actual
    all_items={r["id"]:r["key"] for r in index["items"]}
    assert len(all_items)==len(index["items"])==len(set(all_items.values()))
    unclaimed={p for p in files["library-file"] if p!=".hoardarr-storage.json"}
    deliveries=Counter()
    for d in index["deliveries"]:
        deliveries[all_items[d["item"]]]+=1
    observed=set()
    for r in records:
        v=r["value"]
        if r["group"]!="swamp" or not v.get("isLatest") or v.get("lifecycle")=="deleted":continue
        if v.get("modelName")!="pipeline" or v.get("specName")!="deliveryReceipt":continue
        body=v["content"]
        subject=body["item"]
        proof,manifest=body["receipt"],body["manifest"]
        entries=sorted(manifest["entries"],key=lambda e:e["relativePath"])
        aggregate=hashlib.sha256("".join(e["sha256"]+"  "+e["relativePath"]+"\n" for e in entries).encode()).hexdigest()
        assert aggregate==proof["manifestSha256"]==manifest["aggregateSha256"]
        assert sum(e["bytes"] for e in entries)==proof["totalBytes"]==manifest["totalBytes"]
        history=[d for d in index["deliveries"] if all_items[d["item"]]==subject]
        match,=[d for d in history if d["verifiedAt"]==proof["verifiedAt"] and d["hash"]==aggregate]
        assert v["name"]==f'delivery-{subject}-{history.index(match)+1}-{aggregate}'
        assert match["path"]==proof["destination"] and match["bytes"]==proof["totalBytes"]
        assert match["id"] not in observed
        observed.add(match["id"])
        if match["archivedAt"]:continue
        assert proof["provider"]=="local"
        for entry in entries:
            rel=str(Path(manifest["libraryRelativeDir"])/entry["relativePath"])
            found=files["library-file"][rel]
            assert found["sha256"]==entry["sha256"] and found["bytes"]==entry["bytes"]
            if "files" in proof:
                recorded,=[f["identity"] for f in proof["files"] if f["relativePath"]==entry["relativePath"]]
                assert recorded==found["identity"]
            unclaimed.remove(rel)
    assert not unclaimed and len(observed)==mapping["matchedDeliveries"]==sum(deliveries.values())
    return dict(verified=checksum,records=len(records),blobs=len(objects(imported)),items=len(all_items),
                requests=len(index["requests"]),deliveries=len(observed),files={k:len(v) for k,v in files.items()})

if __name__=="__main__":
    print(json.dumps(verify(*sys.argv[1:])))


def restore_demo(app, repo, target):
    """The caller owns the disposable, stopped instance and every process launched against it."""
    import subprocess as sp
    import os
    assert repo.parent==target.parent and repo.name=="control" and not target.exists()
    script="""
import {createSnapshot} from "./src/maintenance.ts";
import {withOperatorGate, ownershipDirectory, readLease} from "./extensions/models/_lib/runtime.ts";
import {readConfig} from "./src/config.ts";
import {ensureIdle} from "./src/install.ts";
const [repo, dest]=Deno.args;
if((await readConfig(repo+"/hoardarr.yaml")).profile!=="demo")throw Error("Not a disposable demo");
console.log(await withOperatorGate(repo,true,async()=>{
  await ensureIdle(repo);
  if(await readLease(await ownershipDirectory(repo)+"/lease.json"))throw Error("Active lease");
  return await createSnapshot([{label:"control",path:repo}],dest);
}));
"""
    snapshot=Path(sp.check_output([os.getenv("HOARDARR_DENO","deno"), "eval","--no-config","--cached-only",
        script,repo,repo.parent/"snapshots"],cwd=app,text=True).strip())
    assert snapshot.parent==repo.parent/"snapshots"
    manifest=json.loads((snapshot/"manifest.json").read_text())
    only,=manifest["roots"]
    assert only["path"]==str(repo) and only["label"]=="control" and sha(snapshot/"control.tar")==only["archiveSha256"]
    mapping=target.with_suffix(".json")
    mapping.write_text(packed({"control":str(target)}))
    result=json.loads(sp.check_output([app/"bin/hoardarr","restore","--dir",repo,"--snapshot",snapshot,
                                       "--mapping",mapping,"--json"],cwd=app,text=True))
    assert result["restored"] and target.is_dir()
    print("Restored",target.name,manifest["id"],len(only["files"]),only["archiveSha256"],flush=True)


def version(repo, name, number):
    import subprocess as sp
    out=json.loads(sp.check_output(["swamp","data","query",
      'modelName=="requests" && name=='+packed(name)+' && version=='+str(number),
      "--select",'{"id":id,"version":version,"content":content}',"--json"],cwd=repo,text=True))
    assert not out.get("limited")
    row,=out["results"]
    assert row["version"]==number
    return row
