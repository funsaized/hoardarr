// Real Swamp, private browser contexts and synthetic providers only. Run from the checkout root.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const output = path.resolve(
  process.argv[2] || fs.mkdtempSync(path.join(require("node:os").tmpdir(), "hoardarr-proof-")),
);
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
const repo = fs.mkdtempSync(path.join(output, "demo-"));
const port = "17940";
const origin = "http://127.0.0.1:" + port;
let missingNoStore = 0;
async function cli(args, input) {
  const child = spawn("bin/hoardarr", [...args, "--dir", repo, "--json"], { timeout: 300000 });
  const result = [], err = [];
  child.stdout.on("data", (v) => result.push(v));
  child.stderr.on("data", (v) => err.push(v));
  child.stdin.end(input ? JSON.stringify(input) : "");
  const [code] = await once(child, "close");
  if (code !== 0) {
    throw Error(
      args.join(" ") + " failed. Inspect Swamp reports at " + repo + " " +
        Buffer.concat(err).toString().slice(-300),
    );
  }
  return JSON.parse(Buffer.concat(result).toString());
}
const board = (op, input = {}) => cli(["library", "board-call"], { version: 1, op, input });
const tick = () => cli(["library", "tick"]);

async function withBrowser(browser, width, run, mode = "") {
  const child = spawn("deno", [
    "run",
    "--allow-all",
    "tests/owner_server.ts",
    port,
    "118",
    repo,
    mode,
  ], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: width === 390,
    hasTouch: width === 390,
    reducedMotion: "reduce",
    timezoneId: "America/New_York",
  });
  const p = await context.newPage();
  const errors = [];
  p.on("pageerror", (error) => errors.push(error.message));
  p.on("request", (r) => {
    if (!r.url().startsWith(origin + "/")) errors.push("Nonlocal request");
  });
  p.on("response", (r) => {
    if (
      r.url().startsWith(origin + "/api/") &&
      !r.headers()["cache-control"]?.includes("no-store")
    ) {
      if (process.argv.includes("--completion")) missingNoStore++;
      else errors.push("A private demo response permitted storage");
    }
    if (r.status() >= 400) {
      errors.push([r.status(), new URL(r.url()).pathname, r.request().postDataJSON()?.op]);
    }
  });
  p.setDefaultTimeout(65000);
  const btn = (name, root = p) =>
    root.getByRole("button", { name, exact: typeof name === "string" }).first();
  const press = async (name, root) =>
    width === 390 ? await btn(name, root).tap() : await btn(name, root).click();
  const snap = async (name) => {
    // Let the phone's native tap highlight fade before taking a review still.
    if (width === 390) await p.waitForTimeout(350);
    await p.screenshot({ path: path.join(output, "demo-" + name + ".png") });
  };
  const wait = (op) =>
    p.waitForResponse((r) => r.request().postData()?.includes('"op":"' + op + '"')).then((r) =>
      r.json()
    );
  try {
    const [v] = await once(child.stderr, "data");
    if (!String(v).includes("Listening on")) throw Error(String(v));
    child.stderr.on("data", (m) => process.stderr.write(m));
    await run({ p, btn, press, snap, wait, errors });
    assert.deepEqual(errors, []);
  } catch (e) {
    console.error(
      repo,
      p.url(),
      errors,
      (await p.locator("body").innerText({ timeout: 3000 }).catch(() => "")).slice(-900),
    );
    await snap("failed").catch(() => {});
    throw e;
  } finally {
    await context.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
}
async function proof(browser) {
  console.log("Disposable installation", repo);
  await cli(["init", "--profile", "demo", "--no-pull"]);
  let message, choice;
  // A separate episode run measures actual input through the verified file.
  // Keep intentional response loss and conflicting writes in the original test.
  const timing = process.argv.includes("--completion") ? {} : null;
  const clock = () => performance.timeOrigin + performance.now();
  let start, accepted;
  const mark = (key) => {
    if (timing) timing[key] = clock() - start;
  };
  const text = "Get Fixture S01E02";
  await withBrowser(browser, 390, async ({ p, press, snap, wait }) => {
    await p.goto(origin);
    await p.getByRole("heading", { name: "Today", exact: true }).waitFor();
    const box = p.getByRole("textbox", { name: "Ask your library" });
    await box.fill(text);
    const saving = wait("messages.put");
    await box.press("Enter");
    message = await saving;
    assert.equal(message.state, "saved");
    await p.locator(".turn").getByText("Message saved", { exact: false }).waitFor();
    console.log("Saved", message.id);
    await tick();
    await p.reload();
    await press("Choose title and scope");
    const form = p.locator("#library-action");
    assert.equal(await form.locator("[name=title]").inputValue(), "Fixture");
    await press("Find title", form);
    const select = form.locator("[name=candidate]");
    await select.waitFor();
    const choices = await select.locator("option").allTextContents();
    assert.equal(choices.length, 2);
    assert.ok(choices.some((c) => c.includes("2004")));
    const index = choices.findIndex((c) => c.includes("2026"));
    assert.notEqual(index, -1);
    await select.selectOption({ index });
    assert.equal(await form.locator("[name=scope]").inputValue(), "episode");
    assert.equal(await form.locator("[name=season]").inputValue(), "1");
    assert.equal(await form.locator("[name=episode]").inputValue(), "2");
    await snap("choices");
    if (timing) {
      const send = form.getByRole("button", { name: "Send request", exact: true });
      assert(await send.isEnabled());
      await send.evaluate((el) => {
        el.addEventListener("pointerdown", (e) => {
          if (e.isTrusted) window.requestStart = performance.timeOrigin + e.timeStamp;
        }, { once: true });
      });
      const decision = wait("messages.decide");
      await send.tap();
      accepted = await decision;
      const response = clock();
      start = await p.evaluate(() => window.requestStart);
      assert(Number.isFinite(start) && response > start);
      timing.accepted = response - start;
      assert.equal(accepted.plan[0].result, "accepted");
      assert.ok(accepted.plan[0].requestId);
      const card = p.locator(".turn .candidate").filter({ hasText: "Request accepted" });
      await card.getByRole("button", { name: "Track request" }).waitFor();
      await card.evaluate(() =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      );
      assert(await card.isVisible());
      assert(!/Delivered|Verified file on disk/.test(await card.innerText()));
      mark("acceptedPaint");
      return;
    }
    const dropped = Promise.withResolvers();
    await p.route("**/api/library", async (route) => {
      if (route.request().postDataJSON().op !== "messages.decide") return await route.continue();
      choice = route.request().postDataJSON();
      try {
        const response = await route.fetch({ timeout: 65000 });
        assert.equal(response.status(), 200);
        assert.equal((await response.json()).plan[0].result, "accepted");
        await route.abort("failed");
        dropped.resolve();
      } catch (e) {
        dropped.reject(e);
      }
    });
    await press("Send request", form);
    await dropped.promise;
    console.log("Owner effect saved, response dropped");
  });
  mark("tickStart");
  await tick();
  mark("tickEnd");
  const replay = accepted || await cli(["library", "board-call"], choice);
  if (!timing) assert.deepEqual(replay, await board("messages.get", { id: message.id }));
  // Send conflicting answers at the real writer, bypassing all browser controls.
  for (
    const conflict of timing ? [] : [{ choice: { kind: "cancel" } }, {
      revision: "0".repeat(64),
      key: crypto.randomUUID(),
    }]
  ) {
    const current = await board("messages.decide", { ...choice.input, ...conflict });
    const report = JSON.parse(
      execFileSync(process.env.HOARDARR_SWAMP || "swamp", [
        "report",
        "get",
        "@swamp/method-summary",
        "--model",
        "requests",
        "--json",
      ], { cwd: repo }),
    ).json;
    assert.equal(report.methodName, "decideMessage");
    assert.equal(report.status, "failed");
    assert.equal(current.error, "conflict");
    assert.deepEqual(current.evidence, {
      id: message.id,
      revision: choice.input.revision,
      state: "accepted",
    });
    assert.deepEqual(replay, await board("messages.get", { id: message.id }));
  }
  if (!timing) {
    console.log(
      "Rejected changed answers and obsolete revisions at the writer. Inspected both method reports.",
    );
  }
  const requestId = replay.plan[0].requestId;
  assert.ok(requestId);
  mark("runStart");
  await cli(["run"]);
  mark("runEnd");
  const status = (await board("requests.get", { id: requestId })).requests[0];
  assert.equal(status.total, 1);
  assert.equal(status.delivered, 1);
  const item = status.items[0];
  assert.equal(item.key, "e-102");
  const receipts = await board("files.get", { subject: item.key });
  assert.equal(receipts.length, 1);
  const receipt = receipts[0];
  assert.equal(receipt.verifiedAt, item.verifiedAt);
  assert.equal(receipt.files.length, 1);
  const actual = fs.readdirSync(path.join(repo, "payload/library"), { recursive: true }).filter(
    (v) => v.includes("S01E02") && v.endsWith(".mkv"),
  );
  assert.equal(actual.length, 1);
  assert.equal(
    createHash("sha256").update(fs.readFileSync(path.join(repo, "payload/library", actual[0])))
      .digest("hex"),
    receipt.files[0].sha256,
  );
  const requests = await board("owner.read", { view: "requests" });
  assert.equal(requests.total, 1);
  assert.equal(requests.items[0].request, requestId);
  mark("verified");
  console.log("Confirmed one request, one target, one receipt and checked the file digest");
  await withBrowser(browser, 1440, async ({ p, press, snap, wait }) => {
    await p.goto(origin + "/?view=ask&message=" + message.id);
    await p.locator(".turn").getByText(text, { exact: true }).waitFor();
    await press("Track request", p.locator(".turn"));
    assert.equal(new URL(p.url()).searchParams.get("request"), requestId);
    const ack = wait("arrivals.ack");
    await press(/S01E02/, p.locator("#inspector"));
    await p.locator("#inspector").getByText(receipt.files[0].sha256, { exact: true }).first()
      .waitFor({ state: "attached" });
    const u = new URL(p.url());
    assert.equal(u.searchParams.get("item"), item.key);
    assert.equal(u.searchParams.get("receipt"), receipt.verifiedAt);
    await ack;
    await p.getByText(receipt.files[0].path, { exact: false }).first().click();
    await p.getByText(receipt.files[0].sha256, { exact: true }).first().waitFor();
    if (timing) {
      const exact = p.getByText(receipt.files[0].sha256, { exact: true }).first();
      await exact.evaluate(() =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      );
      assert(await exact.isVisible());
      mark("receiptPaint");
    }
    await snap("receipt");
    await press("Conversation", p.locator("#inspector"));
    await p.locator(".turn").getByText(text, { exact: true }).waitFor();
    assert.equal(new URL(p.url()).searchParams.get("message"), message.id);
  });
  const seen = await board("arrivals.get");
  assert.ok(seen.seen.includes(item.key + "@" + receipt.verifiedAt));
  if (timing) {
    assert(Object.values(timing).every((v, i, a) => v > 0 && (!i || v >= a[i - 1])));
    fs.writeFileSync(
      path.join(output, "completion.json"),
      JSON.stringify({ ...timing, missingNoStore }),
      {
        mode: 0o600,
        flag: "wx",
      },
    );
  }
  console.log("Reopened original conversation and exact verified file in a second browser");
}
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
    args: ["--disable-dev-shm-usage"],
  });
  try {
    await proof(browser);
    if (process.argv.includes("--extended")) await compound(browser);
    const movie = process.argv.includes("--feedback") && await feedback(browser);
    if (process.argv.includes("--custody")) await custody(browser);
    if (process.argv.includes("--local")) await localMovie(browser);
    if (movie) await reportMovie(browser, movie);
    if (!process.argv.includes("--completion")) await returnVisit(browser);
    fs.rmSync(repo, { recursive: true, force: true });
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

const sw = (...args) =>
  require("node:child_process").spawnSync(process.env.HOARDARR_SWAMP || "swamp", [
    ...args,
    "--json",
  ], { cwd: repo, encoding: "utf8", timeout: 240000, maxBuffer: 10 * 1024 * 1024 });

// Include the cost of starting the CLI and reading a populated demo. Check
// the data and workflow journals independently of what the page displays.
async function returnVisit(browser) {
  const snapshot = () => {
    const query = sw(
      "data",
      "query",
      "true",
      "--limit",
      "5000",
      "--select",
      '{"id":id,"name":name,"model":modelName,"version":version}',
    );
    const history = sw("workflow", "history", "search");
    assert.equal(query.status, 0);
    assert.equal(history.status, 0);
    const data = JSON.parse(query.stdout);
    assert(!data.limited && data.results.length);
    const runs = JSON.parse(history.stdout).results;
    assert(runs.length);
    return {
      versions: data.results.map((row) => JSON.stringify(row)).sort(),
      runs: runs.map((r) => r.runId + "/" + r.status).sort(),
    };
  };
  const initial = snapshot();
  for (const width of [390, 1440]) {
    await withBrowser(browser, width, async ({ p, wait, snap }) => {
      const ops = [];
      p.on("request", (request) => {
        if (request.method() === "POST") ops.push(request.postDataJSON()?.op ?? request.url());
      });
      const reading = wait("owner.read");
      await p.goto(origin);
      await p.getByRole("heading", { name: "Today", exact: true }).waitFor();
      const ready = await p.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        return Math.round(performance.now());
      });
      const result = await reading;
      assert(result.summary.titles > 0 && result.summary.held > 0 && !result.catalog.stale);
      await p.waitForTimeout(500);
      assert(ops.length && ops.length <= 3 && ops.every((op) => op === "owner.read"));
      await snap("return-" + width);
      console.log(JSON.stringify({ width, populatedDemoMs: ready, reads: ops.length }));
    });
  }
  assert.deepEqual(snapshot(), initial);
  console.log("No workflow or data version changes during both visits");
}

function research() {
  const result = sw("workflow", "run", "hoardarr-briefs");
  if (result.status || JSON.parse(result.stdout).status !== "succeeded") {
    const report = sw(
      "report",
      "get",
      "@swamp/workflow-summary",
      "--workflow",
      "hoardarr-briefs",
    );
    fs.writeFileSync(path.join(output, "workflow-summary.json"), report.stdout, { mode: 0o600 });
    throw Error("Inspect workflow-summary.json in " + output);
  }
}

async function compound(browser) {
  const text =
    "Keep up with this season, find three short mysteries every Friday, and only bother me about choices you can’t make.";
  let initial, brief, follow, manual;
  await withBrowser(browser, 390, async ({ p, btn, press, snap, wait }) => {
    await p.goto(origin);
    await p.getByRole("heading", { name: "Today", exact: true }).waitFor();
    const box = p.getByRole("textbox", { name: "Ask your library" });
    await box.fill(text);
    const saving = wait("messages.put");
    await box.press("Enter");
    initial = await saving;
    assert.equal(initial.attention, "decisions");
    assert.equal(initial.plan.length, 2);
    await btn("Review brief").waitFor();
    await snap("compound");
    await press("Review brief");
    await press("Preview brief");
    await btn("Save brief").waitFor();
    await p.getByText(/Preview starts no work/).waitFor();
    assert.equal((await board("briefs.list")).length, 0);
    await snap("preview");
    const choosing = wait("messages.decide");
    await press("Save brief");
    const result = await choosing;
    brief = result.plan[1].brief;
    assert.equal(result.state, "question");
    assert.equal(result.plan[0].result, undefined);
    assert.equal(result.plan[1].result, "scheduled");
    const entry = await board("briefs.get", { id: brief });
    assert.equal(entry.brief.settings.acquisition, "suggestions");
    assert.equal(entry.brief.settings.cadence, "friday");
    assert.equal(entry.brief.settings.timezone, "America/New_York");
    assert.equal(entry.brief.settings.maxMinutes, 99);
    assert.equal(entry.runCount, 0);
    console.log("Saved suggestion schedule independently, season still open");
  });
  await withBrowser(browser, 1440, async ({ p, btn, press, snap, wait }) => {
    await p.goto(origin + "/?view=home&message=" + initial.id);
    await btn("Open scheduled brief").waitFor();
    await press("Choose title and scope");
    const form = p.locator("#library-action");
    await form.locator("[name=title]").fill("Hoardarr Fixture Series");
    await press("Find title", form);
    const scope = form.locator("[name=scope]");
    assert.equal(await scope.inputValue(), "through-finale");
    await form.locator("[name=season]").fill("1");
    const reply = wait("messages.decide");
    await press("Send request", form);
    const result = await reply;
    assert.equal(result.state, "answered");
    follow = result.plan[0].requestId;
    assert.ok(follow);
    assert.equal(result.plan[1].brief, brief);
    await press("Done", form);
    await btn("Track request", p.locator(".turn")).waitFor();
    await snap("outcomes");
  });
  await tick();
  await cli(["run"]);
  const status = async () => (await board("requests.get", { id: follow })).requests[0];
  const before = await status();
  assert.ok(before.following);
  assert.equal(before.total, 3);
  assert.equal((await board("files.get", { subject: "e-102" })).length, 1);
  await withBrowser(browser, 390, async ({ p, press, wait, snap, btn }) => {
    await p.goto(origin + "/?view=requests&request=" + follow);
    await press("Set finale…");
    const dialog = p.locator("#library-action");
    await dialog.getByRole("spinbutton", { name: "Final episode number" }).fill("4");
    await snap("finale");
    const upcoming = wait("follows.finale");
    const input = p.waitForRequest((r) => r.postData()?.includes('"op":"follows.finale"'));
    await press("Set finale", dialog);
    const set = (await upcoming).requests[0];
    assert(set.following && set.selection.finalEpisode === 4 && set.finale.actor === "board");
    assert.equal(set.finale.revision, before.revision);
    assert.notEqual(set.revision, before.revision);
    assert.deepEqual(set.items.map((i) => i.key), before.items.map((i) => i.key));
    const replay = await cli(["library", "board-call"], (await input).postDataJSON());
    assert.deepEqual(replay.requests[0].finale, set.finale);
    const stale = await board("follows.stop", { id: follow, revision: before.revision });
    const report = sw("report", "get", "@swamp/method-summary", "--model", "requests");
    assert.equal(report.status, 0);
    const summary = JSON.parse(report.stdout).json;
    assert.equal(summary.methodName, "stopFollowing");
    assert.equal(summary.status, "failed");
    assert.equal(stale.error, "conflict");
    assert.equal(stale.evidence.revision, set.revision);
    assert((await status()).following);
    await press("Done", dialog);
    await p.getByText("Season 1 through episode 4", { exact: true }).first().waitFor();
    assert.equal(await btn("Set finale…").count(), 0);
    const item = (await board("owner.read", { item: "e-102" })).detail;
    assert(
      item.timeline.some((event) => event.command === set.finale.key && event.actor === "board"),
    );
    await press("Stop following…");
    await snap("stop");
    const stopping = wait("follows.stop");
    await press("Stop following", dialog);
    const result = (await stopping).requests[0];
    assert.ok(result.endedAt && !result.following);
    assert.deepEqual(result.items.map((i) => i.key), before.items.map((i) => i.key));
    await press("Done", dialog);
    console.log(
      "Overlapping follow shared the episode. Set a finale once, rejected a stale stop, checked the report and stopped at the current revision without losing targets",
    );
    await p.goto(origin + "/?view=briefs&brief=" + brief);
    await btn("Run now").waitFor();
    const starting = wait("briefs.run");
    const sending = p.waitForRequest((r) => r.postData()?.includes('"op":"briefs.run"'));
    await press("Run now");
    const current = await starting;
    manual = (await sending).postDataJSON();
    assert.equal(current.runCount, 1);
    const again = await cli(["library", "board-call"], manual);
    assert.equal(again.runCount, 1);
    assert.equal(again.runs[0].occurrence, "manual-" + manual.input.key);
  });
  const after = await status();
  assert.ok(!after.following);
  research();
  const first = await board("briefs.get", { id: brief });
  if (first.runs.some((r) => r.state === "queued")) research();
  const reading = await board("briefs.get", { id: brief });
  assert.equal(reading.runs.filter((r) => r.occurrence.startsWith("manual-")).length, 1);
  assert.ok(reading.runs.every((r) => r.state === "complete"));
  assert.equal((await board("owner.read", { view: "requests" })).total, 2);
  await withBrowser(browser, 390, async ({ p, btn, press, wait, snap }) => {
    await p.goto(origin + "/?view=discover&brief=" + brief);
    await btn("Pause").waitFor();
    if (reading.runCount > 1) {
      await p.locator("details[data-key=runs] summary").click();
      await p.locator("details[data-key=runs] button").last().tap();
      await p.locator(".brief-shortlist").waitFor();
      assert.ok(new URL(p.url()).searchParams.has("run"));
      assert.ok(await p.locator("#inspector").isHidden());
    }
    const evidence = p.locator("details").filter({
      has: p.getByText("Instruction and run evidence", { exact: true }),
    });
    await evidence.locator("summary").tap();
    const facts = JSON.parse(await evidence.locator("pre").innerText());
    assert.equal(facts.run.occurrence, "manual-" + manual.input.key);
    assert.equal(facts.run.queuedBy, "board");
    await snap("past");
    await evidence.locator("summary").tap();
    for (const action of ["Pause", "Resume"]) {
      const changing = wait("briefs." + action.toLowerCase());
      await press(action);
      const result = await changing;
      assert.equal(result.brief.paused, action === "Pause");
    }
    console.log("Replayed one manual occurrence, inspected history, paused and resumed");
  });
}

async function custody(browser) {
  const subject = "e-102";
  const detail = async () => (await board("owner.read", { item: subject })).detail;
  const original = await detail();
  const series = Number(original.row.seriesKey.slice(2));
  const [receipt] = await board("files.get", { subject });
  const file = path.join(repo, "payload/library", receipt.dir, receipt.files[0].path);
  assert.ok(fs.realpathSync(file).startsWith(repo + "/payload/library/"));
  const exported = path.join(repo, "confirmed-export.fixture");
  fs.copyFileSync(file, exported, fs.constants.COPYFILE_EXCL);
  const backup = fs.readFileSync(exported);
  assert.equal(createHash("sha256").update(backup).digest("hex"), receipt.files[0].sha256);
  const operator = await cli(["library", "call"], {
    version: 1,
    op: "archives.preview",
    input: { series, season: 1, first: 2, last: 2 },
  });
  assert.equal(operator.fileCount, 1);
  async function rejected(id, reason) {
    const result = await board("copies.remove", { id });
    const report = JSON.parse(
      execFileSync(process.env.HOARDARR_SWAMP || "swamp", [
        "report",
        "get",
        "@swamp/method-summary",
        "--model",
        "archives",
        "--json",
      ], { cwd: repo }),
    ).json;
    assert.equal(report.methodName, "confirm");
    assert.equal(report.status, "failed");
    assert.match(JSON.stringify(report), reason);
    assert.equal(result.error, "conflict");
    assert.ok(fs.existsSync(file));
  }
  await rejected(operator.previewId, /authority changed/i);
  const preview = await board("copies.preview", { subject });
  assert.equal(preview.manifest[0].sha256, receipt.files[0].sha256);
  const changed = Buffer.from(backup);
  changed[0] ^= 1;
  fs.writeFileSync(file, changed);
  // The media worker validates bytes under the lease. Finishing a stopped
  // batch succeeds as a Swamp method and records needs-review on the request.
  const stopped = await board("copies.remove", { id: preview.id });
  const worker = JSON.parse(execFileSync(process.env.HOARDARR_SWAMP || "swamp", [
    "report",
    "get",
    "@swamp/method-summary",
    "--model",
    "pipeline",
    "--json",
  ], { cwd: repo })).json;
  assert.equal(worker.methodName, "runArchive");
  assert.equal(worker.status, "succeeded");
  assert.equal(stopped.error, "conflict");
  assert.deepEqual(stopped.evidence, { id: preview.id, state: "needs-review", bytesRemoved: 0 });
  assert.equal((await detail()).work.reason, "removal-review");
  assert.ok(fs.readFileSync(file).equals(changed));
  fs.copyFileSync(exported, file);
  const inspected = await board("copies.inspect", { subject, verifiedAt: receipt.verifiedAt });
  assert.equal(inspected.state, "present");
  assert.equal((await detail()).work.possession, "verified");
  assert.deepEqual(await board("copies.remove", { id: preview.id }), stopped);
  assert.ok(fs.readFileSync(file).equals(backup));
  console.log(
    "Rejected the operator preview. Equal-size change stopped the approved batch. Checked worker report, exact receipt and safe replay.",
  );
  let removed, requested;
  await withBrowser(browser, 390, async ({ p, press, btn, wait, snap }) => {
    const dialog = p.locator("#library-action");
    await p.goto(origin + "/?view=library&item=" + subject);
    await p.locator("#inspector").getByText("Manage", { exact: true }).tap();
    const checking = wait("copies.preview");
    await press("Remove this copy…");
    const selection = await checking;
    assert.equal(selection.files, 1);
    assert.notEqual(selection.id, preview.id);
    await dialog.getByText("1 file · " + backup.length + " bytes", { exact: true }).waitFor();
    await dialog.getByText(receipt.files[0].path, { exact: false }).waitFor();
    const confirmation = dialog.getByRole("checkbox");
    assert.ok(!(await confirmation.isChecked()));
    await press("Remove these files", dialog);
    assert.ok(fs.existsSync(file));
    await confirmation.check();
    await snap("exported");
    const effect = wait("copies.remove");
    await press("Remove these files", dialog);
    removed = await effect;
    assert.equal(removed.status, "completed");
    assert.equal(removed.bytesRemoved, backup.length);
    await dialog.getByText("1 file selected · " + backup.length + " bytes removed", {
      exact: false,
    }).waitFor();
    await press("Done", dialog);
    assert.ok(!fs.existsSync(file));
    await btn("Get copy").waitFor();
    assert.deepEqual(await board("copies.remove", { id: selection.id }), removed);
    const row = await detail();
    assert.equal(row.work.possession, "archived");
    assert.equal(row.work.eligibleAt, null);
    assert.equal(row.work.attemptsRemaining, null);
    assert.doesNotMatch(
      await p.locator("#inspector").innerText(),
      /Next eligible|Attempts left|1 targets/,
    );
    assert.equal(row.receiptCount, 1);
    assert.equal(row.receipts[0].at, receipt.verifiedAt);
    await btn(/Removed /, p.locator("#inspector")).evaluate((el) =>
      el.scrollIntoView({ block: "center" })
    );
    await snap("removed");
    await press("Get copy");
    const accept = wait("copies.request");
    await press("Request copy", dialog);
    requested = await accept;
    assert.equal(requested.count, 1);
    await press("Done", dialog);
  });
  await tick();
  await cli(["run"]);
  const result = (await board("requests.get", { id: requested.id })).requests[0];
  assert.equal(result.status, "fulfilled");
  const restored = await detail();
  assert.equal(restored.work.possession, "verified");
  assert.equal(restored.work.eligibleAt, null);
  assert.equal(restored.work.attemptsRemaining, null);
  assert.equal(restored.receiptCount, 2);
  assert.equal(restored.receipts[1].at, receipt.verifiedAt);
  assert.ok(restored.receipts[1].removedAt && restored.receipts[0].unread);
  const [current] = await board("files.get", { subject, verifiedAt: restored.receipts[0].at });
  assert.equal(current.files[0].sha256, receipt.files[0].sha256);
  assert.ok(
    fs.readFileSync(path.join(repo, "payload/library", current.dir, current.files[0].path)).equals(
      backup,
    ),
  );
  await withBrowser(browser, 390, async ({ p, btn, snap }) => {
    await p.goto(origin + "/?view=library&item=" + subject);
    const inspector = p.locator("#inspector");
    const older = btn(/Removed /, inspector);
    await older.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await btn(/· View file/, inspector).waitFor();
    await snap("restored");
    await older.tap();
    await inspector.getByText(/This copy was removed locally/).waitFor();
    assert.equal(new URL(p.url()).searchParams.get("receipt"), receipt.verifiedAt);
    await inspector.getByText(receipt.files[0].path, { exact: false }).first().waitFor();
    assert.ok((await detail()).receipts[0].unread);
  });
  console.log(
    "Removed the exact copy once and restored it on a new request. The older manifest kept the new receipt unread.",
  );
}

async function localMovie(browser) {
  const name = "Without a Map";
  const competing = await board("titles.resolve", {
    query: name,
    year: 2025,
    mediaKind: "movie",
    local: true,
  });
  const before = (await board("owner.read", { view: "requests" })).total;
  await withBrowser(browser, 390, async ({ p, press, snap, wait }) => {
    await p.goto(origin + "/?view=library");
    await press("Add a title");
    const dialog = p.locator("#library-action");
    await dialog.getByRole("textbox", { name: "Title", exact: true }).fill(name);
    await dialog.getByRole("checkbox", { name: /movie title and year/ }).check();
    const year = dialog.getByRole("spinbutton", { name: "Year" });
    assert(await year.evaluate((el) => el.required));
    await year.fill("2025");
    const resolved = wait("titles.resolve");
    await press("Find title", dialog);
    const { candidates } = await resolved;
    assert.equal(candidates.length, 1);
    assert.ok(candidates[0].localId && !candidates[0].tmdbId);
    await dialog.locator("p").filter({ hasText: "Owner-supplied title and year" }).first()
      .waitFor();
    assert.equal((await board("owner.read", { view: "requests" })).total, before);
    await snap("movie-local");
    const accepted = wait("titles.request");
    await press("Send request", dialog);
    const turn = await accepted;
    assert.ok(turn.requestId);
    const status = (await board("requests.get", { id: turn.requestId })).requests[0];
    assert.equal(status.media.localId, candidates[0].localId);
    assert.equal(status.media.year, 2025);
    assert.equal(status.total, 1);
    assert.equal((await board("owner.read", { view: "requests" })).total, before + 1);
  });
  const conflict = await board("titles.request", {
    resolutionId: competing.resolutionId,
    localId: competing.candidates[0].localId,
    selection: { scope: "movie" },
    key: crypto.randomUUID(),
    text: "Get Without a Map (2025)",
  });
  const report = JSON.parse(execFileSync(process.env.HOARDARR_SWAMP || "swamp", [
    "report",
    "get",
    "@swamp/method-summary",
    "--model",
    "requests",
    "--json",
  ], { cwd: repo })).json;
  assert.equal(report.methodName, "requestTitle");
  assert.equal(report.status, "failed");
  assert.equal(conflict.error, "conflict");
  assert.equal(conflict.evidence?.state, "resolve-again");
  assert.equal((await board("owner.read", { view: "requests" })).total, before + 1);
  console.log(
    "Accepted one explicitly identified local movie and rejected a competing identity. Inspected the method report.",
  );
}

async function feedback(browser) {
  const id = crypto.randomUUID();
  const settings = {
    text: "Every Friday suggest three Korean thrillers under two hours",
    region: "US",
    language: "Korean",
    genres: ["Thriller"],
    maxMinutes: 119,
    limit: 3,
    cadence: "friday",
    timezone: "America/New_York",
  };
  const before = (await board("owner.read", { view: "requests" })).total;
  const plan = await board("briefs.preview", settings);
  assert.equal(plan.settings.acquisition, "suggestions");
  assert(!plan.warning);
  await board("briefs.save", { id, revision: 0, settings });
  const key = crypto.randomUUID();
  await board("briefs.run", { id, revision: 1, key });
  research();
  // Inspect both recent occurrences. The Picks page returns only the selected one.
  const read = () => board("briefs.get", { id });
  let reading = await read();
  if (reading.runs.some((r) => r.state === "queued")) {
    research();
    reading = await read();
  }
  const run = reading.runs.find((r) => r.id === reading.selected);
  assert(run?.state === "complete" && run.picks.length === 3);
  assert.equal(reading.brief.actor, "board");
  assert.equal(reading.runs.find((r) => r.occurrence === "manual-" + key)?.queuedBy, "board");
  assert(
    reading.runs.every((r) =>
      r.queuedBy === (r.occurrence.startsWith("friday-") ? "schedule" : "board")
    ),
  );
  const eligible = run.picks.find((p) => p.year === 2025);
  assert(eligible.eligible && !eligible.current.request && !eligible.current.held);
  assert(!run.picks.find((p) => p.year === 2008).eligible);
  assert(run.picks.some((p) => p.current.held));
  let acceptance;
  await withBrowser(browser, 390, async ({ p, btn, press, wait, snap }) => {
    await p.goto(origin + "/?view=discover&brief=" + id);
    const card = p.locator("article.brief-pick").filter({ hasText: "Friday Signal (2025)" });
    const decide = async (name) => {
      const pending = wait("briefs.decide");
      await press(name, card);
      const d = await pending;
      assert.equal(d.actor, "board");
      assert.equal(d.decision, name.toLowerCase());
      assert.equal(d.pick, eligible.id);
      assert.equal(d.run, run.id);
      return d;
    };
    const evidence = p.locator("details").filter({
      has: p.getByText("Instruction and run evidence", { exact: true }),
    });
    await evidence.locator("summary").tap();
    const facts = JSON.parse(await evidence.locator("pre").innerText());
    assert.equal(facts.changedBy, "board");
    assert.equal(facts.run.id, run.id);
    assert.equal(facts.run.queuedBy, run.queuedBy);
    assert.equal(facts.run.authorizedBy, "board");
    await snap("authority");
    await evidence.locator("summary").tap();
    await card.scrollIntoViewIfNeeded();
    await card.locator("summary").first().tap();
    await card.getByText("example.test").first().waitFor();
    await snap("facts");
    await decide("Pass");
    await press("Review genre exclusions", card);
    assert.match(await p.locator('[name="exclude"]').inputValue(), /thriller/i);
    await press("Preview brief");
    await p.getByText(/previous picks could/).waitFor();
    await snap("refine");
    await press("Cancel");
    await decide("Undo");
    await decide("Save");
    await press("Saved · 1");
    await btn("Undo", card).waitFor();
    await p.waitForFunction(() => document.activeElement?.dataset.key === "collection-saved");
    await snap("saved");
    await p.goBack();
    await btn("Picks · 3").waitFor();
    await p.waitForFunction(() => document.activeElement?.dataset.key === "collection-saved");
    assert.equal(new URL(p.url()).searchParams.get("collection"), null);
    await p.goForward();
    await p.locator('[data-key="collection-saved"][aria-pressed="true"]').waitFor();
    await p.reload();
    await btn("Undo", card).waitFor();
    const saved = await board("briefs.get", { id, section: "saved" });
    assert.equal(saved.page.total, 1);
    assert.equal(saved.brief.revision, 1);
    await decide("Undo");
    await press("Picks · 3");
    const request = p.waitForRequest((r) => r.postData()?.includes('"op":"briefs.decide"'));
    acceptance = await decide("Get");
    const replay = await cli(["library", "board-call"], (await request).postDataJSON());
    assert.equal(acceptance.requestId, replay.requestId);
    await btn("Track request", card).waitFor();
    await snap("accepted");
  });
  await tick();
  await cli(["run"]);
  const exact = (await board("requests.get", { id: acceptance.requestId })).requests[0];
  assert.equal(exact.status, "fulfilled");
  assert.equal(exact.total, 1);
  assert.equal((await board("files.get", { subject: exact.items[0].key })).length, 1);
  assert.equal((await board("owner.read", { view: "requests" })).total, before + 1);
  assert(
    (await read()).runs.flatMap((r) => r.picks).find((p) => p.id === eligible.id).current.held,
  );
  await withBrowser(browser, 390, async ({ p, snap }) => {
    await p.goto(
      origin + "/?view=discover&brief=" + id +
        "&collection=requested&request=" + acceptance.requestId,
    );
    await p.locator(".brief-request").getByText("Delivery recorded").waitFor();
    await p.getByText(/File status unconfirmed/).waitFor();
    assert.equal(await p.getByRole("button", { name: "View file", exact: true }).count(), 0);
    assert(!((await p.locator("#brief-panel").innerText()).includes("Verified file on disk")));
    const heading = p.locator("#brief-request-heading");
    await p.waitForFunction(() => document.activeElement?.id === "brief-request-heading");
    const bounds = await heading.boundingBox();
    assert(bounds.y > 0 && bounds.y + bounds.height < 844);
    await snap("storage");
  }, "volume");
  console.log(
    "Reviewed regional evidence, passed, previewed exclusions, undid, saved, reopened, requested once and verified one file",
  );
  return exact;
}

async function reportMovie(browser, movie) {
  const subject = movie.items[0].key;
  const detail = async () => (await board("owner.read", { item: subject })).detail;
  const original = await detail();
  assert.equal(original.work.possession, "verified");
  assert.equal(original.row.replacementRequest, movie.id);
  assert.equal(original.row.hash, movie.items[0].infoHash);
  const [receipt] = await board("files.get", { subject });
  const file = path.join(repo, "payload/library", receipt.dir, receipt.files[0].path);
  assert.ok(fs.realpathSync(file).startsWith(repo + "/payload/library/"));
  const digest = () => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  assert.equal(digest(), receipt.files[0].sha256);
  await withBrowser(browser, 390, async ({ p, press, snap, wait }) => {
    const report = "Report wrong release";
    const item = p.locator("#inspector");
    const dialog = p.locator("#review-dialog");
    const removal = p.locator("#library-action");
    const writes = [];
    p.on("request", (r) => {
      if (r.method() === "POST") writes.push(r.postDataJSON()?.op || new URL(r.url()).pathname);
    });
    await p.goto(origin + "/?view=library&item=" + subject);
    await press(report, item);
    await dialog.getByText(/The file stays in place/).waitFor();
    await snap("report");
    await press("Cancel", dialog);
    assert(!writes.includes("/api/operate/replace"));
    await press(report, item);
    const accepting = p.waitForResponse((r) => r.url() === origin + "/api/operate/replace");
    await press(report, dialog);
    const response = await accepting;
    assert.equal(response.status(), 202);
    assert.deepEqual(response.request().postDataJSON(), { id: movie.id, hash: original.row.hash });
    await item.getByText("Wrong release reported", { exact: true }).first().waitFor();
    await item.locator("p.explain").filter({ hasText: /Export it first/ }).waitFor();
    await snap("held");
    const current = await detail();
    assert.equal(current.work.reason, "awaiting-archive");
    assert.equal(current.work.eligibleAt, null);
    assert.equal(current.receipts[0].unread, false);
    assert.equal(current.row.hash, original.row.hash);
    assert.equal(current.row.rejections.filter((r) => r.hash === current.row.hash).length, 1);
    const status = (await board("requests.get", { id: movie.id })).requests[0];
    assert.equal(status.delivered, 0);
    assert.equal(status.items[0].state, "awaiting-archive");
    assert.equal(status.items[0].nextSearchAt, null);
    assert.equal(digest(), receipt.files[0].sha256);
    await item.getByText("Manage", { exact: true }).tap();
    const checking = wait("copies.preview");
    await press("Remove this copy…");
    const preview = await checking;
    assert.equal(preview.files, 1);
    assert.equal(preview.manifest[0].sha256, receipt.files[0].sha256);
    await removal.getByText(receipt.files[0].path, { exact: false }).waitFor();
    await p.keyboard.press("Escape");
    await removal.waitFor({ state: "hidden" });
    assert.equal(writes.filter((w) => w === "/api/operate/replace").length, 1);
    assert(!writes.includes("copies.remove"));
  }, "report");
  await withBrowser(browser, 390, async ({ p, press }) => {
    await p.goto(
      origin + "/?view=discover&brief=" + movie.discovery.brief + "&collection=requested&request=" +
        movie.id,
    );
    const tracked = p.locator(".brief-request");
    await tracked.getByText(/Replacement awaits review/).waitFor();
    await press("Review reported copy", tracked);
    await p.locator("#inspector p.explain").filter({ hasText: /Export it first/ }).waitFor();
    assert.equal(new URL(p.url()).searchParams.get("item"), subject);
  });
  assert.equal(digest(), receipt.files[0].sha256);
  assert.equal((await detail()).work.reason, "awaiting-archive");
  console.log(
    "Reported a wrong delivery once, verified its receipt and cancelled the separate removal without changing the file",
  );
}
