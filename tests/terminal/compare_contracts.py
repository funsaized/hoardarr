"""Independent, fail-closed upgrade allowlist for the retained 2026.12.12.1 baseline."""
import argparse
import copy
import hashlib
import json
import re
import tarfile
from pathlib import Path

from terminal.check_mapping import digest

ROLES={r+"-provider" for r in ("network","request","search","files","download","destination","discovery")}
CHANGED={
    "movie-catalog":{"commitAlternate"},"episode-catalog":{"commitAlternate"},
    "archives":{"submit","finish"},"pipeline":{"replaceMovieRelease","resolveAttention"},
    "requests":{"changeArtwork","resolveFinale","requestTitle","saveBrief","decideMessage","decideBrief",
                "resumeBrief","runBrief","retryMessage","pauseBrief","requestCopies"},
}
APPEND={
    "requests":{"recordOwner","acceptOwner","changeTaste","observeOwner","pinOwner",
                "terminalIntake","reserveMedia","curatorMeter"},
}
FIXTURE={"hunt","inspectPayload","sampleTransfers","detachStalled"}


# The sealed qualification exports predate the registry version bump.
# Require the precise old and new revisions for a fresh upgrade rehearsal.
RELEASE="2026.12.22.1"
PREVIOUS={
    **dict.fromkeys(ROLES, "2026.11.25.2"),
    **dict.fromkeys({"fixture","request-metadata"}, "2026.11.12.1"),
    **dict.fromkeys({"movie-catalog","episode-catalog","requests","archives","pipeline","brief-research"},
                    "2026.12.12.1"),
    "artwork":"2026.12.09.3",
}


def expect_demo_revision(expected):
    name=expected["name"]
    assert expected["typeVersion"]==expected["currentTypeVersion"]==PREVIOUS[name]
    assert expected["staleness"]=="current"
    expected["typeVersion"]=expected["currentTypeVersion"]=RELEASE
    if name in ROLES-{"destination-provider","files-provider"}:
        descriptor=expected["globalArguments"]["descriptor"]
        assert descriptor["id"]=="fixture" and descriptor["version"]==PREVIOUS["fixture"]
        descriptor["version"]=RELEASE


def compare_terminal_changes(a,b,changes,installation,*,applied=True,versioned_demo=False):
    config=a["installation","configuration"]
    demo=config["profile"]=="demo"
    native=config["profile"]=="devvm-nordvpn-local"
    assert native or demo or config["profile"]=="compose-vpn-local"
    hunt=dict(installation=installation,policies=config["policies"],switching=config["switching"],
              staging=config["paths"]["staging"],floor=config["download"]["minFreeBytes"])
    plus=APPEND.copy()
    if demo:
        plus.update({"fixture":FIXTURE,"request-metadata":FIXTURE})
    else:
        plus["torlink"]={"observeReleases"}
        plus["torlink-search"]={"observeReleases"}
    required=ROLES | set(CHANGED) | set(plus)
    if applied and demo:required.add("hoardarr-acquisition")
    if versioned_demo:
        assert applied and demo
        required.update(PREVIOUS)
    actual={a[k]["name"] for k in changes}
    assert actual==required,(actual-required,required-actual)
    hashes={}
    for k in changes:
        before,after=a[k],b[k]
        name=before["name"]
        assert before["id"]==after["id"] and name==after["name"]
        expected=copy.deepcopy(before)
        if k[0]=="workflow":
            assert applied and name=="hoardarr-acquisition"
            steps=expected["jobs"][0]["steps"]
            assert steps[2]["name"]=="search-plan"
            steps.insert(2,dict(name="switch-releases",dependsOn=copy.deepcopy(steps[2]["dependsOn"]),
                task=dict(type="model_method",modelIdOrName="pipeline",methodName="switchReleases",
                          inputs={"owner":"${{ inputs.owner }}"})))
            steps[3]["dependsOn"][0]["step"]="switch-releases"
            assert after==expected
            continue
        assert k[0]=="model"
        if versioned_demo:
            expect_demo_revision(expected)
        old,new=[{m["name"]:m for m in row["methods"]} for row in (before,after)]
        assert len(new)==len(after["methods"]) and len(old)==len(before["methods"])
        assert set(new)==set(old)|plus.get(name,set()),(name,set(new)^set(old))
        changed={method for method in old if old[method]!=new[method]}
        assert changed==CHANGED.get(name,set()),(name,changed)
        expected["methods"]=after["methods"]
        args=expected["globalArguments"]
        fields=expected["globalArgumentsSchema"]["properties"]
        if name in ROLES:
            fields["reserve"]={"type":"boolean"}
        if applied and demo and name in {"destination-provider","download-provider"}:
            args["reserve"]=True
        if name in {"pipeline","requests"}:
            if applied and demo:args["huntSettings"]=hunt
            fields["huntSettings"]=after["globalArgumentsSchema"]["properties"]["huntSettings"]
        if name=="requests":
            for key in ("ownerSearch","curator"):
                fields[key]=after["globalArgumentsSchema"]["properties"][key]
            if applied:
                args["ownerSearch"]=dict(**hunt,provider="fixture" if demo else "torlink" if native else "offline",
                    perSource=config["search"]["perSource"],timeoutSeconds=config["search"]["timeoutSeconds"])
                if native:args["ownerSearch"]["interface"]=config["guest"]["vpnInterface"]
                if demo:
                    args["curator"]=dict(discovery="fixture",policy=config.get("curator",{}),
                        regional=config["interests"]["limit"],region=config["interests"]["region"],
                        enabled=config["interests"]["movies"],feeds=config.get("movieReleaseFeeds",[]))
        assert expected==after,(name,[s for s in set(expected)|set(after) if expected.get(s)!=after.get(s)])
        hashes[name]=digest([after["globalArgumentsSchema"],new])
    return hashes


def read(path):
    value=json.loads((path/"export.json").read_text())
    records=value["records"]
    assert value["digest"]==digest([value["installation"],records])
    data={(r["group"],r["key"]):r["value"] for r in records}
    assert len(data)==len(records)
    return value["installation"],data


def object_path(base,record):
    sha=record["blob"]
    assert re.fullmatch(r"[0-9a-f]{64}",sha)
    path=base/"objects"/sha
    assert path.is_file() and not path.is_symlink()
    with path.open("rb") as stream:
        assert hashlib.file_digest(stream,"sha256").hexdigest()==sha
    return path


def checkpoint(path):
    # Only the opaque exported backup. Consult the Swamp definitions returned
    # by the library export above for the semantic comparison.
    result={}
    with tarfile.open(path,"r:") as tar:
        for member in tar:
            name=member.name
            assert name not in result and not name.startswith("/") and ".." not in Path(name).parts
            content=None
            if member.isfile():
                with tar.extractfile(member) as f:content=hashlib.file_digest(f,"sha256").hexdigest()
            result[name]=[member.type,member.mode,member.uid,member.gid,member.linkname,content,member.mtime]
    return result




def verify_apply(a,b,before,after,*,interrupted=False):
    guest=a["installation","configuration"]["guest"]
    assert guest["purpose"]=="qualification"
    added=set(b)-set(a)
    single,=[k for k in added if k[0]=="maintenance" and
              re.fullmatch("apply/hoardarr-apply-[0-9a-f]{16}/journal.json",k[1])]
    journal=json.loads(object_path(after,b[single]).read_text())
    assert journal["phase"]==("rolled-back" if interrupted else "committed") and journal["schemaVersion"]==2
    assert journal["repo"]==guest["repoRoot"]
    assert journal["effectsRoot"]==guest["projectRoot"]+"/state/maintenance/effects"
    archive=journal["archiveHashes"]
    assert set(archive)=={"before.tar","external-0.tar","external-1.tar","external-2.tar"}
    root=single[1].rsplit("/",1)[0]
    assert added=={single}|{("maintenance",root+"/"+k) for k in archive}
    for part,checksum in archive.items():
        row=b.pop(("maintenance",root+"/"+part))
        assert row["blob"]==checksum==row["sha256"]
        object_path(after,row)
    b.pop(single)
    path=("maintenance","ownership/admission.json")
    after_reason="Interrupted configuration recovery" if interrupted else "Configuration application awaiting verification"
    prior_reason="Configuration application awaiting verification" if interrupted else "Guest provisioning or remake awaiting verification"
    for base,store,reason in ((before,a,prior_reason),
                              (after,b,after_reason)):
        assert json.loads(object_path(base,store.pop(path)).read_text())==dict(inhibited=True,reason=reason)
    key=("datastore","checkpoint")
    old,new=[checkpoint(object_path(base,store.pop(key))) for base,store in ((before,a),(after,b))]
    assert set(old)==set(new)
    requests="./config/models/@funsaized/hoardarr/requests"
    actual={k for k in new if old[k][:-1]!=new[k][:-1]}
    metadata={k for k in new if old[k][-1]!=new[k][-1]}
    if interrupted:
        assert all(old[k][:1]+old[k][2:6]==new[k][:1]+new[k][2:6] for k in actual)
        assert all(new[k][-1]==int(old[k][-1]) for k in metadata)
        assert not actual, "A restored checkpoint changed modes or contents"
        return dict(archives=len(archive),journal=journal["phase"],checkpoint=len(old),
                    content=0,timestamp_only=len(metadata-actual),narrowed=len(actual),
                    mode_check="FAIL" if actual else "PASS")
    assert actual=={requests+"/requests.yaml"},actual
    assert all(k in {requests,requests+"/requests.yaml","./config/workflows"} or
               re.fullmatch(r"./config/workflows/workflow-(?:hoardarr-[a-z-]+|media)\.yaml",k) for k in metadata)
    for key in actual:assert old[key][:5]==new[key][:5]
    return dict(archives=len(archive),journal=journal["phase"],checkpoint=len(old),
                content=len(actual),timestamp_only=len(metadata-actual))


def compare(before,after,phase,prior_objects=None):
    install,a=read(before)
    other,b=read(after)
    assert install==other
    ctx=("installation","mapping-v1")
    if phase=="forward":
        assert a.keys()==b.keys() and a[ctx]==dict(b[ctx],observedAt=a[ctx]["observedAt"])
        assert a["installation","configuration"]["guest"]["purpose"]=="qualification"
        admission=("maintenance","ownership/admission.json")
        for base,rows,reason in (
            (before,a,"Configuration application awaiting verification"),
            (after,b,"Guest provisioning or remake awaiting verification"),
        ):
            for row in rows.values():
                if isinstance(row,dict) and row.get("blob"):
                    object_path(base,row)
            value=object_path(base,rows[admission]).read_bytes()
            assert rows[admission]["bytes"]==len(value)
            assert rows[admission]["sha256"]==hashlib.sha256(value).hexdigest()
            assert json.loads(value)==dict(inhibited=True,reason=reason)
        assert {key for key in a if a[key]!=b[key]}=={ctx,admission}
        checkpoint_id=a["datastore","checkpoint"]["blob"]
        return dict(records=len(a),installation=install,checkpoint=checkpoint_id,
                    inhibited=True,changed=["observedAt","inhibition reason"],unexplained=0)
    if phase=="interrupted":
        assert a[ctx]==dict(b[ctx],observedAt=a[ctx]["observedAt"])
        for base,rows in ((before,a),(after,b)):
            for row in rows.values():
                if isinstance(row,dict) and row.get("blob"):
                    object_path(base,row)
        transaction=verify_apply(a,b,before,after,interrupted=True)
        assert a.keys()==b.keys()
        assert {key for key in a if a[key]!=b[key]}=={ctx}
        return dict(records=len(a),installation=install,transaction=transaction,inhibited=True,unexplained=0)
    if phase=="rollback":
        assert (ctx in a)==(ctx in b)
    if ctx in b:
        context=b.pop(ctx)
        if ctx in a:
            old=a.pop(ctx)
            assert old["generation"]==context["generation"]
            if phase in ("shadow","rollback"):assert old["runtime"]==context["runtime"]
        else:assert phase!="shadow"
    transaction=None
    if phase=="applied" and a["installation","configuration"].get("guest"):
        transaction=verify_apply(a,b,prior_objects or before,after)
    assert set(a)==set(b),set(a)^set(b)
    changes=[]
    annotated=[]
    for key in a:
        if a[key]==b[key]:continue
        assert phase!="shadow",key
        if phase!="rollback" and key[0] in {"library-file","staging-file"} and "identity" not in a[key]:
            row=b[key].copy()
            assert row.pop("identity") and a[key]==row
            annotated.append(key)
        elif key==("maintenance","ownership/admission.json"):
            # Provisioning closes admissions again. Accept a changed reason
            # only for these two exact, independently reconstructed documents.
            if a[key]!=dict(b[key],modified=a[key]["modified"]):
                assert a["installation","configuration"].get("guest")
                for entry,reason in ((a[key],"Maintenance or snapshot in progress"),
                                     (b[key],"Guest provisioning or remake awaiting verification")):
                    payload=(json.dumps(dict(inhibited=True,reason=reason),indent=2)+"\n").encode()
                    sha=hashlib.sha256(payload).hexdigest()
                    assert entry==dict(bytes=len(payload),modified=entry["modified"],sha256=sha,blob=sha)
            annotated.append(key)
        else:
            assert key[0] in ("model","workflow"),key
            changes.append(key)
    if phase=="rollback":
        assert not changes
        contracts={}
    elif phase!="shadow":
        contracts=compare_terminal_changes(a,b,changes,install,applied=phase=="applied")
    else:
        contracts={}
    return dict(records=len(b),additive_metadata=len(annotated),contracts=contracts,transaction=transaction,
                workflows=[a[k]["name"] for k in changes if k[0]=="workflow"])


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("before",type=Path)
    parser.add_argument("after",type=Path)
    parser.add_argument("phase",choices=["shadow","upgrade","applied","rollback","forward","interrupted"])
    parser.add_argument("--prior-objects",type=Path)
    args=parser.parse_args()
    assert __debug__
    print(json.dumps(compare(args.before,args.after,args.phase,args.prior_objects),sort_keys=True))
