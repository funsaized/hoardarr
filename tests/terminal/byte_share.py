"""Restart the sealed byte gate under host and guest storage pressure on a fresh share."""
import argparse
import hashlib
import json
from pathlib import Path
import os
import shlex
import shutil
import tempfile
from appliance import machine

parser=argparse.ArgumentParser()
parser.add_argument("--work",type=Path,required=True)
parser.add_argument("id")
args=parser.parse_args()
args.work=args.work.resolve()
vm=machine(args)
vm.verify()
code="""
import {volume,capacity,payloadHold,guardedCapacity,Guard} from "/opt/hoardarr/extensions/models/_lib/reservations.ts";
const root=Deno.args[0], n=2**32;
const manifest=JSON.parse(await Deno.readTextFile(root+"/reservation"));
const hash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),
  b=>b.toString(16).padStart(2,"0")).join("");
let guestDigest;
if (Deno.args[1] === "guest") {
 const competing=new Uint8Array(8*1048576);
 for(let at=0; at<competing.length; at+=65536) crypto.getRandomValues(competing.subarray(at,at+65536));
 await Deno.writeFile(root+"/guest-other",competing,{createNew:true});
 guestDigest=await hash(competing);
}
const stage=await volume(root+"/stage",0), dest=await volume(root+"/destination",0);
const effects=[];
for(const dir of ["stage","destination"]){
 for await(const f of Deno.readDir(root+"/"+dir))effects.push(f.name);
}
const holds=[manifest,[n],[n,1],[n-1,2]].map(files=>payloadHold({reservation:n,files},true));
const competitor=await Deno.stat(root+"/other");
const admission=await guardedCapacity(root+"/stage",root+"/destination",Guard.parse({floor:0,buffer:0}),[],1);
console.log(JSON.stringify({stage,dest,admission,holds,effects,other:competitor.size,guestDigest,
  hostDigest:await hash(await Deno.readFile(root+"/other")),
  volumes:capacity(stage,dest,n,n,1048576).length}));
"""
with tempfile.TemporaryDirectory(dir=vm.project,prefix="bytes-") as temp:
    root=Path(temp)
    dest,stage=root/"destination",root/"stage"
    for path in (dest,stage): path.mkdir()
    (root/"reservation").write_text(json.dumps([2**32+1]))
    def probe(n, writer):
        if writer != "guest":
            with (root/"other").open("wb") as f:
                for _ in range(n): f.write(os.urandom(1048576))
                f.flush()
                os.fsync(f.fileno())
        command=('test ! -e /etc/hoardarr/instance.json && test "$(findmnt -n -o FSTYPE -T "$PWD")" = 9p && '
                 'sudo -n unshare --net -- setpriv --reuid="$(id -u)" --regid="$(id -g)" --init-groups '
                 'env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/nonexistent DENO_DIR=/opt/hoardarr-cache '
                 'DENO_NO_UPDATE_CHECK=1 deno eval --no-config --cached-only '+shlex.quote(code)+" "+str(root)+" "+writer)
        result=json.loads(vm.shell(command,stdout=-1,text=True).stdout)
        assert result["hostDigest"] == hashlib.sha256((root/"other").read_bytes()).hexdigest()
        if writer == "guest":
            guest = (root/"guest-other").read_bytes()
            assert len(guest) == 8*1048576 and result["guestDigest"] == hashlib.sha256(guest).hexdigest()
        assert not result["effects"] and result["volumes"]==1 and result["other"]==n*1048576
        assert "unverified" in result["admission"]
        assert all(result["holds"]) and "quota" in result["holds"][1]
        assert all("exceeds" in result["holds"][i] for i in (0,2,3))
        assert stage.stat().st_dev==dest.stat().st_dev
        assert not list(stage.iterdir()) and not list(dest.iterdir())
        print(json.dumps(dict(writer=writer,guest=result,hostPayloadBytes=0,hostDevice=stage.stat().st_dev,
                              hostDestinationFree=shutil.disk_usage(dest).free,
                              hostFree=shutil.disk_usage(stage).free)),flush=True)
    probe(0,"baseline")
    probe(8,"host")
    probe(8,"guest")
