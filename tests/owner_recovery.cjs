// Reconciliation uses the production cache intervals and EventSource client.
const { chromium } = require("playwright");
const { strict: assert } = require("node:assert");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs"), path = require("node:path");
const output = process.argv[2];
if (!output) throw Error("Provide a private evidence directory");
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
async function exercise(browser, mode, index) {
  const phone = mode !== "initial", port = 17971 + index, origin = "http://127.0.0.1:" + port;
  const child = spawn("deno", [
    "run",
    "--cached-only",
    "-A",
    "tests/owner_server.ts",
    String(port),
    "118",
    "",
    mode,
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: "reduce",
  });
  const p = await context.newPage();
  const timings = [], reads = [], errors = [];
  const proof = async () => await (await context.request.get(origin + "/proof")).json();
  const signal = async (next) => {
    const response = await context.request.post(origin + "/proof/" + next, { headers: { origin } });
    assert.equal(response.status(), 200);
    return Date.now();
  };
  const evidence = async (name) => {
    await p.screenshot({ path: path.join(output, mode + "-" + name + ".png") });
    const text = await p.locator("body").innerText();
    fs.writeFileSync(path.join(output, mode + "-" + name + ".txt"), text);
  };
  const visible = async (term) => await p.getByText(term).first().waitFor();
  const report = (name, at) => timings.push([name, Date.now() - at]);
  const ask = p.getByRole("textbox", { name: "Ask your library" });
  const draft = "保留 this draft in the middle";
  p.setDefaultTimeout(28000);
  p.on("pageerror", (e) => errors.push(e.stack));
  p.on("response", async (r) => {
    if (r.request().postData()?.includes("owner.read") && r.ok()) {
      reads.push(await r.json().catch(() => null));
    }
    if (r.status() >= 400 && !(r.url().endsWith("/api/changes") && mode === "empty")) {
      errors.push([r.status(), r.url()]);
    }
  });
  try {
    const [message] = await once(child.stderr, "data");
    if (!String(message).includes("Listening on")) throw Error(String(message));
    child.stderr.on("data", (m) => process.stderr.write(m));
    if (mode === "arrivals") {
      await p.goto(origin);
      await visible("In progress");
      assert.equal(await p.locator(".arrivals").count(), 0);
      await p.evaluate(() => document.fonts.ready.then(() => true));
      const action = p.getByRole("button", { name: /S01E03/ }).first();
      await action.focus();
      const top = async () => action.evaluate((e) => e.getBoundingClientRect().top);
      const start = await top();
      const at = await signal("initial");
      await visible("New arrivals · 25");
      report("receipts", at);
      assert(await action.evaluate((e) => document.activeElement === e));
      assert(Math.abs(start - await top()) < 2, "arrivals displaced the focused transfer");
      await evidence("focused");
      await action.press("Enter");
      await visible("Partial bytes are protected");
      assert.equal(new URL(p.url()).searchParams.get("item"), "e-103");
    } else if (mode === "empty") {
      await p.goto(origin);
      await visible("What belongs on your shelf?");
      await visible("Follow a show");
      await visible("Try a Friday brief");
      await evidence("start");
      await ask.fill(draft);
      await ask.evaluate((e) => e.setSelectionRange(6, 10));
      await signal("drop");
      await visible("Updates reconnecting");
      const start = await signal("initial");
      await p.waitForTimeout(5100);
      assert((await proof()).connectionCount <= 4, "connection retry storm");
      await signal("connect");
      await visible("Updates connected");
      await visible("The Glass Orchard");
      report("populate-and-reconnect", start);
      assert.equal(await ask.inputValue(), draft);
      assert.deepEqual(
        await ask.evaluate((e) => [e === document.activeElement, e.selectionStart, e.selectionEnd]),
        [true, 6, 10],
      );
      await evidence("restored");
      const point = await p.getByRole("button", { name: "Review", exact: true }).boundingBox();
      assert(point.y + point.height <= 844);
    } else if (mode === "initial") {
      await p.goto(origin + "/?view=transfers&item=e-103");
      await visible("Partial bytes are protected");
      await evidence("before");
      assert.equal(reads.at(-1).detail.work.reason, "alternate-eligible");
      await ask.fill(draft);
      const at = await signal("switch");
      await visible("Changing release");
      report("switch", at);
      await evidence("during");
      const middle = reads.at(-1);
      const { drill } = await proof();
      assert.deepEqual(drill.counts, [1, 1, 1]);
      assert.equal(middle.detail.work.phase, "switching");
      assert.equal(middle.detail.row.releaseSwitch.attemptId, drill.pending.attemptId);
      assert.equal(middle.detail.row.hash, drill.pending.oldHash);
      assert.equal(middle.detail.transfer.id, drill.pending.newHash);
      assert.equal(middle.summary.transfers, 4);
      assert.equal(middle.items.filter((r) => r.key === "e-103").length, 1);
      fs.writeFileSync(path.join(output, "switch.json"), JSON.stringify(drill, null, 2));
      assert.equal(await p.getByRole("button", { name: "Get this episode" }).count(), 0);
      assert((await p.locator("#inspector").innerText()).includes("Retained partial"));
      assert.equal(middle.summary.moving, 1);
      assert.equal(middle.summary.waiting, 1);
      assert.equal(middle.summary.verifying, 1);
      assert.equal(middle.items.find((r) => r.key === "e-102").progress, 7);
      const finish = await signal("complete");
      await visible("Measuring progress");
      report("commit", finish);
      const after = reads.at(-1);
      assert.equal(after.summary.verifying, 0);
      assert.equal(after.detail.row.hash, "f".repeat(40));
      assert.equal(after.summary.held, 26);
      assert.equal(after.summary.transfers, 3);
      assert.equal(after.detail.row.releaseSwitch.attemptId, drill.pending.attemptId);
      assert.equal(after.detail.row.releaseSwitch.phase, "committed");
      assert.equal(await ask.inputValue(), draft);
      await evidence("after");
      const lost = await signal("offline");
      await visible(/Downloader checked .*stale/);
      report("telemetry-gap", lost);
      assert(reads.at(-1).live.stale);
      assert.equal(reads.at(-1).summary.waiting, 0);
      await evidence("gap");
      const restored = await signal("complete");
      await visible("Measuring progress");
      report("telemetry-restored", restored);
      assert(!reads.at(-1).live.stale);
      await p.goto(origin + "/?view=library&item=e-104");
      await visible("Verified on disk");
      assert.equal(reads.at(-1).detail.receiptCount, 1);
      assert.equal(reads.at(-1).detail.receipts[0].at, drill.receipt.at);
      await evidence("independent");
    } else if (mode === "vpn") {
      await p.goto(origin + "/?view=transfers&item=e-101");
      await p.locator("#inspector").getByText("Protected connection unconfirmed", { exact: true })
        .waitFor();
      assert.equal(reads.at(-1).detail.work.reason, "network");
      await evidence("blocked");
    } else if (mode === "incident") {
      await p.goto(origin + "/?view=repairs");
      await p.getByText("TVmaze · Rate limited · 2 affected").tap();
      const subject = reads.at(-1).incidents[0].subject;
      assert.match(subject, /^incident:[a-f0-9]{64}$/);
      await p.getByRole("button", { name: "Ask about this incident" }).tap();
      const chip = p.getByRole("button", { name: "Remove context TVmaze incident" });
      await chip.waitFor();
      await ask.fill(draft);
      await p.reload();
      await chip.waitFor();
      assert.equal(await ask.inputValue(), draft);
      await evidence("context");
      await chip.tap();
      assert.equal(await chip.count(), 0);
      await p.goto(origin + "/?view=repairs&incident=" + subject);
      await p.getByRole("button", { name: "Ask about this incident" }).waitFor();
      await p.goto(origin + "/?view=repairs&incident=previous");
      await visible("incident has changed");
    } else if (mode === "volume") {
      await p.goto(origin + "/?view=library&item=m-1");
      await p.locator("#inspector").getByText("Volume unavailable", { exact: true }).waitFor();
      const work = reads.at(-1).detail.work;
      assert.equal(work.possession, "unknown");
      assert.equal(work.reason, "volume");
      const counts = reads.at(-1).counts;
      assert.deepEqual([counts.shelf, counts.checks, counts.wanted], [0, 25, 4]);
      await evidence("unconfirmed");
      await p.goto(origin + "/?view=library&filter=checks");
      await visible("Library volume unavailable");
      await visible("Check copies · 25");
      await visible("Wanted · 4");
      assert.equal(reads.at(-1).total, 25);
      assert(reads.at(-1).items.every((r) => r.label === "Volume unavailable"));
      await evidence("checks");
    }
    assert.deepEqual(errors, []);
    const snapshot = await proof();
    assert.equal(snapshot.commands.length, 0);
    console.log(
      JSON.stringify({
        mode,
        timings,
        reads: reads.length,
        connections: snapshot.connectionCount,
        errors,
      }),
    );
  } catch (e) {
    await evidence("failed");
    console.error(mode, errors, reads.at(-1)?.summary, e.message);
    throw e;
  } finally {
    await context.close();
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
}
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
  });
  try {
    const modes = process.argv.slice(3);
    const outcomes = await Promise.allSettled(
      (modes.length ? modes : ["empty", "initial", "vpn", "volume", "arrivals", "incident"]).map((
        mode,
        i,
      ) => exercise(browser, mode, i)),
    );
    for (const o of outcomes) if (o.status === "rejected") throw o.reason;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
