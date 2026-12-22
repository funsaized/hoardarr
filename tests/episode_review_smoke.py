#!/usr/bin/env python3
"""Submit an open episode review through the CLI or terminal broker against a disposable Swamp catalog."""
import hashlib
import json
import shutil
import subprocess
import sys
import uuid

from request_demo import cli, deno, repo, source, sw, swamp


def stdin_command(args, value):
    return subprocess.run(args, cwd=repo, input=json.dumps(value) + "\n",
                          capture_output=True, text=True, check=True)


def method(name, operation, value):
    stdin_command([swamp, "behavior", "run", name, operation, "--stdin", "--json"], value)


terminal_mode = sys.argv[1:] == ["--terminal"]
if terminal_mode:
    sys.path.insert(0,str(source/"tests/terminal"))
    from durable import repo, call, query, broker as endpoint, stop, Path
    import request_demo
    request_demo.repo = repo
    for file in ("installation","identity"):
        Path(file).write_text(str(uuid.uuid4()))
else:
    cli("init", "--profile", "demo", "--no-pull")
tracked = {"name": "Orbit", "tmdbId": 62, "category": "tv"}
show = {"id": 41, "name": "Orbit", "premiered": None, "externals": {"imdb": None, "thetvdb": None}}
episode = {"id": 31, "name": "Homecoming", "season": 1, "number": 2, "type": "regular",
           "airdate": "2026-03-04", "airstamp": "2026-03-04T20:00:00Z"}
key_fields = ["Orbit", None, "tv", 62, None, None, None]
key = "tracked-" + hashlib.sha256(json.dumps(key_fields, separators=(",", ":")).encode()).hexdigest()[:32] + "-episodes"
observed = "2026-11-26T00:00:00.000Z"
(repo / "extensions/models/review_fixture.ts").write_text("""import {z} from 'npm:zod@4.5.1';
const data=z.record(z.string(),z.unknown());
export const model={type:'qualification/tracked',version:'2026.11.27.1',globalArguments:z.object({}),
resources:{episodeList:{schema:data,lifetime:'infinite',garbageCollection:2,description:'Fixture episodes'},
identityAnswer:{schema:data,lifetime:'infinite',garbageCollection:2,description:'Fixture answers'}},
methods:{seed:{arguments:z.object({name:z.string(),list:data}),description:'Provide fixture episodes',
execute:async(a,c)=>({dataHandles:[await c.writeResource('episodeList',a.name,a.list)]})}}};""")
sw("behavior", "create", "qualification/tracked", "tracked-tv")


def seed(record):
    method("tracked-tv", "seed", {"name": key, "list": {"tracked": tracked, "show": show,
           "observedAt": observed, "episodes": [record]}})


seed(episode)
independent = {**tracked, "name": "Elsewhere", "tmdbId": 63}
fields = ["Elsewhere", None, "tv", 63, None, None, None]
other_key = "tracked-" + hashlib.sha256(json.dumps(fields, separators=(",", ":")).encode()).hexdigest()[:32] + "-episodes"
method("tracked-tv", "seed", {"name": other_key, "list": {"tracked": independent,
       "show": {**show, "id": 42, "name": "Elsewhere"}, "observedAt": observed,
       "episodes": [{**episode, "id": 32, "name": "Harbour"}]}})
definition = sw("behavior", "get", "pipeline")
settings = {k: definition[k] for k in ("id", "name", "type", "typeVersion", "version", "tags", "globalArguments") if k in definition}
settings["globalArguments"]["trackedShows"] = [tracked, independent]
settings["methods"] = {}
stdin_command([swamp, "behavior", "edit", "pipeline", "--json"], settings)


def ingest(title, date):
    method("episode-catalog", "ingest", {"discoveries": [{"tmdbEpisodeId": 102, "showTmdbId": 62,
           "showName": "Orbit", "category": "tv", "seasonNumber": 1, "episodeNumber": 2,
           "episodeTitle": title, "airDate": date, "discoveredAt": observed}]})


ingest("Initial listing", episode["airdate"])
owner = str(uuid.uuid4())
method("coordinator", "acquire", {"owner": owner})
method("pipeline", "ingestTracked", {"owner": owner})
sw("behavior", "get", "coordinator")
method("coordinator", "release", {"owner": owner})
ingest("Homecoming", episode["airdate"])
other, = sw("data", "query", 'specName=="episode" && attributes.showName=="Elsewhere"',
            "--select", "content")["results"]
assert other["tvmazeEpisodeId"] == 32 and other["status"] == "wanted"

project = repo / "review-projection.ts"
project.write_text("""import {catalogPredicate,catalogProjection} from './src/owner/projection.ts';
import {reviewRows} from './src/owner/reviews.ts';
const p=await new Deno.Command(Deno.args[0],{args:['data','query',catalogPredicate,'--select',catalogProjection,'--json']}).output();
if(!p.success)throw Error(new TextDecoder().decode(p.stderr));
const [review]=reviewRows(JSON.parse(new TextDecoder().decode(p.stdout)).results);
console.log(JSON.stringify(review.candidates[0]));
""")


def display():
    return json.loads(subprocess.check_output([deno, "run", "-A", project, swamp], cwd=repo))


def approve(c, expected=True):
    result = cli("resolve", "link", "--target", "review-" + key,
                 "--revision", c["match"]["revision"], "--candidate", "31", "--match", "102",
                 expected=expected)
    if not expected:
        assert sw("report", "get", "@swamp/method-summary", "--model", "pipeline")["json"]["status"] == "failed"
        assert "changed" in result.stderr.lower()
    return result


def versions():
    return sw("data", "query", 'version >= 0 && (name == "catalog-episode-102" || specName == "operatorDecision")',
              "--select", '{"name":name,"version":version}')["results"]


if terminal_mode:
    def command(op="library.review", **kw):
        return dict(v=2,op=op,key=str(uuid.uuid4()),target="review-"+key,**kw,
                    installation=Path("installation").read_text(),generation=Path("identity").read_text())
    def apply(review,choice):
        return command("library.apply",review=review["key"],ifMatch=review["library"]["ifMatch"],choice=choice)
    writer=endpoint()
    try:
        first=call(command())
        print(first.get("library",{}).get("choices"))
        assert first["library"]["choices"]==["Link 31 to e-102","Exclude 31 for this revision"]
        ingest("Takeoff","2026-03-11")
        assert call(apply(first,0))["state"]=="rejected"
        current=call(command())
        exclusion=apply(current,1)
        assert call(exclusion)["state"]=="accepted"
        assert call(command())["library"]["choices"]==[]
        seed({**episode,"airdate":"2026-03-11"})
        reopened=call(command())
        assert any(s.startswith("Reopened") for s in reopened["library"]["lines"])
        link=apply(reopened,0)
        assert call(link)["state"]=="accepted" and call(link)["state"]=="accepted"
        item,=query('name=="catalog-episode-102"')
        assert item["tvmazeEpisodeId"]==31 and item["episodeTitle"]=="Takeoff"
        assert query('specName=="episode" && attributes.showName=="Elsewhere"')==[other]
        print("Stale link rejected, excluded, reopened and linked. Elsewhere unchanged.")
    except Exception:
        print(sw("report","get","@swamp/method-summary","--model","requests")["markdown"][:1500])
        raise
    finally:
        stop(writer)
    sys.exit()

original = display()
assert original["name"] == original["match"]["title"] == "Homecoming"
assert original["date"] == original["match"]["date"] == "2026-03-04"
assert original["number"] == original["match"]["number"] == "S01E02"
ingest("Takeoff", "2026-03-11")
changed = display()
assert changed["match"]["title"] == "Takeoff" and changed["match"]["date"] == "2026-03-11"
for prior, update in [(original, None), (changed, {**episode, "airdate": "2026-03-11"})]:
    if update:
        seed(update)
    before = versions()
    approve(prior, expected=False)
    assert before == versions()
current = display()
method("episode-catalog", "transition", {"transitions": [{"tmdbEpisodeId": 102, "to": "wanted", "bytes": 50}]})
assert display()["match"]["revision"] == current["match"]["revision"]
approve(current)
before = versions()
approve(current)
assert before == versions()
row, = sw("data", "query", 'name == "catalog-episode-102"', "--select", "content")["results"]
assert row["tvmazeEpisodeId"] == 31 and row["episodeTitle"] == "Takeoff"
stale = cli("resolve", "exclude", "--target", "review-" + key, "--revision", current["revision"],
            "--candidate", "31", expected=False)
assert sw("report", "get", "@swamp/method-summary", "--model", "pipeline")["json"]["status"] == "failed"
assert "changed" in stale.stderr.lower()
assert before == versions()
owner = str(uuid.uuid4())
method("coordinator", "acquire", {"owner": owner})
method("pipeline", "ingestTracked", {"owner": owner})
sw("behavior", "get", "coordinator")
method("coordinator", "release", {"owner": owner})
project.write_text("""import {catalog} from './src/owner/projection.ts';
const {rows,closed}=await catalog(Deno.cwd());
console.log(JSON.stringify({closed,pending:rows.filter(r=>r.review)}));""")
result = display()
assert not result["pending"] and len(result["closed"]) == 1, result
assert result["closed"][0]["details"][0]["action"] == "linked"
print("Unrelated show progressed. Three stale approvals made zero writes. One link closed with evidence.")
shutil.rmtree(repo)
