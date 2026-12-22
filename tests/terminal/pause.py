"""Exercise the real lease, observation, decision and journal with a local telemetry double."""
from library_take import repo,command,apply,submit,broker,stop,query,sp,Path,uuid,json
from command_faults import report

for file in ("installation","identity"):
    Path(file).write_text(str(uuid.uuid4()))
def run(name,method,args):
    try:
        sp.run(["swamp","behavior","run",name,method,"--stdin","--json"],cwd=repo,
                text=True,input=json.dumps(args),stdout=sp.DEVNULL,check=True)
    except sp.CalledProcessError:
        print(report(name)[:1500])
        raise

digest="a"*40
session=str(uuid.uuid4())
state=Path("telemetry")
def set_state(**kw):
    state.write_text(json.dumps(dict(status="downloading",session=session,**kw)))

# Only the two external calls are simulated. Never address a real provider.
path=repo/"extensions/models/pipeline.ts"
assert path.resolve().is_relative_to(repo)
source=path.read_text()
anchor="async function recordTransferHealth("
assert source.count(anchor)==1
source=source.replace(anchor,'''function offline(ctx:Context):Context{
 const path=ctx.repoDir+"/../telemetry";
 return new Proxy(ctx,{get(target,k){
  if(k==="globalArgs") return {...target.globalArgs,downloadProvider:"torlink",expectedInterface:"demo0"};
  if(k!=="runModel")return Reflect.get(target,k);
  return async ({definition,method,arguments:args})=>{
    const data=JSON.parse(await Deno.readTextFile(path));
    const hash="a".repeat(40);
    if(definition==="coordinator") return ctx.runModel({definition,method,arguments:args});
    if(definition==="torlink" && method==="sampleTransfers"){
      const row={infoHash:hash,status:data.status,recovery:data.marker,metadataReady:true,downloadedBytes:50,totalBytes:100};
      return {ok:true,resources:[{name:"telemetry-current",attributes:{
         capturedAt:new Date(Date.now()-(data.age??0)).toISOString(),telemetrySession:data.session,
         network:{online:true,address:"192.0.2.5",interface:"demo0"},recoveryBlock:data.block,torrents:data.duplicate?[row,row]:[row]
      }}]};
    }
    if(definition==="download-provider" && method==="invoke" && args.operation==="control" &&
      args.inputs.ids.length===1 && args.inputs.ids[0]===hash && ["pause","resume"].includes(args.inputs.action)){
      data.status=args.inputs.action==="pause"?"paused":"downloading";
      data.controls=(data.controls??0)+1;
      await Deno.writeTextFile(path,JSON.stringify(data));
      return {ok:true,resources:[]};
    }
    throw Error("Unexpected fixture operation");
  };
 }});
}
'''+anchor)
assert "resolveAttention(input, ctx," in source and "await recordTransferHealth(ctx)" in source
path.write_text(source.replace("resolveAttention(input, ctx,","resolveAttention(input, offline(ctx),")
    .replace("await recordTransferHealth(ctx)","await recordTransferHealth(offline(ctx))"))
run("movie-catalog","ingest",{"discoveries":[dict(tmdbId=3,title="Paper Machines",year=2026,
    releaseDate="2026-01-01",overview=None,discoveredAt="2026-12-01T01:00:00Z")]})
for status in ("selected","downloading"):
    run("movie-catalog","transition",{"transitions":[dict(tmdbId=3,to=status,infoHash=digest,releaseName="Paper Machines")]})
(repo/".hoardarr").mkdir(exist_ok=True)
with (repo/".hoardarr/admission.json").open("x") as gate:
    json.dump(dict(inhibited=False,reason="offline fixture"),gate)
writer=broker()
try:
    def read():
        run("pipeline","sampleTransfers",{})
        return submit(command())
    for kw in [dict(duplicate=True),dict(marker="isolated"),dict(block="storage"),dict(block="admissions"),dict(age=17000)]:
        set_state(**kw)
        assert not read()["library"]["choices"]
    set_state()
    review=read()
    assert review["library"]["choices"]==["Pause download"]
    pause=apply(review)
    assert submit(pause)["state"]=="accepted" and submit(pause)["state"]=="accepted"
    assert json.loads(state.read_text())["controls"]==1
    decision,=query('specName=="operatorDecision"')
    assert decision["action"]=="pause" and decision["actor"]=="owner" and decision["session"]==session
    review=read()
    assert "Paused by owner "+decision["at"] in review["library"]["lines"]
    assert review["library"]["choices"]==["Resume download"]
    assert submit(apply(review))["state"]=="accepted"
    assert json.loads(state.read_text())["controls"]==2
    print("Pause and resume recorded. Five bad inputs denied.")
finally:
    stop(writer)
