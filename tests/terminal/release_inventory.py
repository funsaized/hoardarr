"""Join the actual access tables, tested jobs and shipped files for a release review.

This is an inventory. It never approves a build or infers live-provider behavior
from fixture evidence. Pair it with access_test.ts and the named effects tests.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
from operator_routes import routes

ROOT = Path(__file__).resolve().parents[2]
REFERENCE = "docs/reference/terminal-access.md"
DESIGN = "docs/reference/terminal-design.md"
JOBS = {
    "Tonight": ("arrivals", "owner-pages", "installed fast"),
    "Ask": ("threads", "owner-pages", "turn reattach"),
    "Find": ("identity", "owner-pages", "episode fast"),
    "Library": ("shelf", "owner-collection", "library series decisions"),
    "Appearance": ("artwork", "owner-collection", "walk library"),
    "Discovery": ("briefs", "owner-briefs", "edit weekly authority curator"),
    "Transfers": ("transfers", "owner-collection", "pause paused-owner hunt-switch"),
    "Deliveries": ("receipts", "owner-collection", "weekly copies unlink"),
    "Identity": ("decisions", "owner-collection", "identity decisions replacement"),
    "Repairs": ("repairs", "owner-collection", "conflict decisions"),
    "Operations": ("operations", "owner-journal", "installed reattach fast"),
    "Service": ("automation", "owner-journal", "walk authority"),
    "Stats": ("stats", "owner-journal", "walk isolation"),
}
# The same role can have different writers over the two protocols. For example,
# a v2 message and its reservation must be accepted under the same Swamp lock.
METHODS = {
    "messages.put":"putMessage", "messages.decide":"decideMessage", "messages.retry":"retryMessage",
    "titles.resolve":"resolve", "titles.request":"requestTitle", "arrivals.ack":"acknowledgeArrivals",
    "follows.finale":"resolveFinale", "follows.stop":"stopFollowing", "artwork.change":"changeArtwork",
    "library.rename":"renameSubject", "copies.request":"requestCopies", "copies.inspect":"inspectCopy",
    "work.claim":"claimMessage", "work.reply":"replyMessage", "requests.accept":"acceptMessage",
    "cases.reply":"suggestIdentity", "briefs.save":"saveBrief", "briefs.pause":"pauseBrief",
    "briefs.resume":"resumeBrief", "briefs.run":"runBrief", "briefs.decide":"decideBrief",
    "release.compare":"observeOwner", "release.pin":"pinOwner", "taste.change":"changeTaste",
}
FIXED = {
    "operations.preview":"plan", "operations.discover":"plan --refresh", "operations.run":"run",
    "operations.confirm":"confirm-series", "operations.replace":"request replace",
    "operations.resolve":"resolve",
}
PRIVILEGED = {
    "Shared": ["operator","terminal-owner","board","pi","adapter.local"],
    "Owner": ["operator","terminal-owner","board"], "Worker":["operator","pi","adapter.local"],
    "Operator":["operator"],
}


def table(root, path, header):
    section=(root/path).read_text().split(header+"\n",1)[1].split("\n##",1)[0]
    return [[s.strip() for s in line.split("|")[1:-1]]
            for line in section.splitlines() if line.startswith("|")][2:]


def code(text):
    return re.findall(r"\x60([^\x60]+)\x60",text)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()


def directory_id(path):
    # Preserve the exact inventory identifier used to recognize a packaged dashboard.
    rows=[]
    for child in path.rglob("*"):
        assert not child.is_symlink()
        if child.is_file():
            rows.append(child.relative_to(path).as_posix()+"\0"+digest(child)+"\n")
    return dict(files=len(rows),sha256=hashlib.sha256("".join(sorted(rows)).encode()).hexdigest())


def surfaces(root, compatible):
    dashboard=root/"deploy/board"
    gateway=root/"deploy/devvm/hoardarr-board-tunnel@.service"
    assert dashboard.exists()==gateway.exists()==compatible
    files={}
    retained=("bin/hoardarr-terminal","src/owner/broker.py","src/owner/service.ts",
              "src/owner/action.ts","src/owner/installed.ts","src/owner/previous.ts",
              "src/owner/operations.json","src/owner/reference.js","src/owner/operations.ts",
              "src/owner/fixed.ts","src/library_api.ts","src/library_contract.ts","src/native.ts",
              "extensions/models/requests.ts","extensions/models/_lib/owner_journal.ts",
              "cli/main.ts","terminal/hoardarr","terminal/owner.mjs",REFERENCE)
    for name in retained:
        path=root/name
        assert path.is_file() and not path.is_symlink(), name
        files[name]=digest(path)
    units=(root/"src/native.ts").read_text()
    for name in ("hoardarr-terminal.service","hoardarr-research-browser.socket",
                 "hoardarr-inbox.timer","hoardarr-swamp-feed.socket","hoardarr-library.socket"):
        assert name in units,name
    for name in ("hoardarr-board.service","hoardarr-board-command.socket","hoardarr-board-library.socket"):
        assert (name in units)==compatible,name
    if compatible:
        return dict(dashboard=directory_id(dashboard),tunnel=digest(gateway),retained=files)
    for start in ("bin","cli","src","terminal","extensions","deploy"):
        for file in (root/start).rglob("*"):
            if file.suffix not in (".ts",".mjs",".js",".py",".sh",".service",".socket",""):continue
            if not file.is_file():continue
            text=file.read_text()
            for pattern in (r'from [\x27\x22].*deploy/board/', r'/run/hoardarr-board/',
                            r'/run/hoardarr/board-(command|library)\.sock',
                            r'hoardarr-board(-library|-command)?@?\.(socket|service)'):
                assert not re.search(pattern,text),str(file)
    return dict(dashboard=None,tunnel=None,retained=files)


def writer(op,version):
    if version==2 and op in ("messages.put","arrivals.ack","titles.request"):
        return "requests.acceptOwner"
    if op in METHODS:return "requests."+METHODS[op]
    if op in FIXED:return "src/owner/fixed.ts → cli/main.ts "+FIXED[op]
    if op=="lineups.save":return "requests.recordOwner via src/owner/lineup.ts"
    if op in ("copies.week","copies.preview","archives.preview"):return "archive preview"
    if op in ("copies.remove","archives.confirm"):return "archive confirm"
    raise AssertionError(op)


def reader(root,op):
    index=(root/"src/owner/catalog-library.ts").read_text().split("new Set([",1)[1].split("]);",1)[0]
    if '"'+op+'"' in index:return "src/owner/catalog-library.ts"
    if op in ("owner.read","library.stats"):return "src/owner/installed.ts → src/owner/catalog-engine.ts"
    if op in ("capabilities","service.feed","service.health","messages.progress","reference.get"):
        return "src/owner/installed.ts"
    if op in ("operations.list","operations.status","runs.history","authority.get","release.saved",
              "release.edition","taste.get","week.read","lineups.read","copies.status"):
        return "src/owner/action.ts"
    return "src/owner/action.ts → src/library_api.ts"


def generate(root,matrix,compatible):
    assert __debug__ and matrix.is_file()
    proof=json.loads(matrix.read_text())
    assert set(proof)=={key for key,_,_ in JOBS.values()}
    controls=table(root,REFERENCE,"## Owner controls")
    assert list(JOBS)==[r[0] for r in controls]
    design=table(root,DESIGN,"### Where the browser jobs go")
    assert len(design)==len(JOBS)
    evidence={}
    reads={}
    writes={}
    for control,browser in zip(controls,design):
        job,home,views,actions,limits=control
        key,module,tests=JOBS[job]
        entry=proof[key]
        assert set(entry)=={"success","denial","revisit"} and all(entry.values()),job
        assert (root/("terminal/"+module+".mjs")).is_file()
        for op in code(views):reads[op]=reader(root,op)
        for op in code(actions):writes[op]=writer(op,2)
        evidence[job]=dict(previous=browser[0],home=home,view="terminal/"+module+".mjs",
            reads=code(views),effects=code(actions),bounds=limits,assertions=entry,
            additional=tests.split())
    assert (len(reads),len(writes))==(31,30)
    assert set(FIXED)=={op for op in writes if op.startswith("operations.")}
    v1={}
    for group,verbs,description in table(root,REFERENCE,"## Script and agent access"):
        for op in code(verbs):
            assert op not in v1
            effect=op in METHODS or op in ("copies.preview","copies.remove","archives.preview","archives.confirm")
            v1[op]=dict(roles=PRIVILEGED[group],dispatch="src/library_api.ts",
                         writer=writer(op,1) if effect else None,
                         owner=[k for k,v in evidence.items() if op in v["reads"]+v["effects"]],
                         boundary=description)
    assert len(v1)==44
    for name in [*METHODS.values(),"recordOwner","acceptOwner"]:
        assert re.search(r"\b"+name+r"\s*:",(root/"extensions/models/requests.ts").read_text()),name
    shell={}
    for group,commands,check in table(root,REFERENCE,"## Operator shell"):
        shell[group]=dict(forms=code(commands),dispatch="cli/main.ts",check=check)
    return dict(schema=1,matrix_sha256=digest(matrix),jobs=evidence,
                v2=dict(reader="src/owner/service.ts",authentication="src/owner/broker.py",
                        journal="requests.recordOwner",reads=reads,effects=writes),
                v1=v1,shell=shell,operator_routes=routes(root,shell,FIXED),
                artifacts=surfaces(root,compatible))


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("matrix",type=Path)
    parser.add_argument("--root",type=Path,default=ROOT)
    parser.add_argument("--compatible",action="store_true")
    args=parser.parse_args()
    print(json.dumps(generate(args.root,args.matrix,args.compatible),indent=2,ensure_ascii=False))
