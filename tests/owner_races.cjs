// Deliberately interleave route reads, delayed writes, broken thumbnails and reconnects.
const { chromium } = require("playwright");
const { strict: assert } = require("node:assert");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs"), path = require("node:path");
const output = process.argv[2];
if (!output) throw Error("Provide a private evidence directory");
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
const port = 17977, origin = "http://127.0.0.1:" + port;
const child = spawn("deno", [
  "run",
  "--cached-only",
  "-A",
  "tests/owner_server.ts",
  String(port),
  "118",
  "",
  "art",
], { stdio: ["ignore", "ignore", "pipe"] });
const mock = {
  id: "msg-1",
  state: "answered",
  createdAt: "2026-06-10T14:30:00.000Z",
  actor: "owner",
  text: "Which episode?",
  reply: { text: "Look at the saved evidence." },
};
async function run(browser, width) {
  const phone = width === 320, viewport = { width, height: phone ? 640 : 900 };
  const context = await browser.newContext({
    viewport,
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: "reduce",
  });
  const p = await context.newPage();
  p.setDefaultTimeout(7000);
  const errors = [], writes = [], slow = Promise.withResolvers(), sent = Promise.withResolvers();
  const charts = Promise.withResolvers();
  const statsRequests = [];
  p.on("request", (r) => {
    if (
      /\/(?:stats(?:-readings)?\.js|night-shift-chart\.js|stats\.css|plot\.css|api\/stats\?)/.test(
        r.url(),
      )
    ) {
      statsRequests.push(new URL(r.url()).pathname);
    }
  });
  let pause, fail;
  let turn = {
    ...mock,
    id: "msg-" + (phone ? "d" : "e").repeat(64),
    state: "saved",
    working: true,
    reply: null,
  };
  let streams = 0;
  p.on("request", (r) => {
    if (r.url().endsWith(turn.id + "/stream")) streams++;
  });
  const shot = async (state) =>
    await p.screenshot({ path: path.join(output, width + "-" + state + ".png") });
  const btn = (name, root = p) => root.getByRole("button", { name, exact: true }).first();
  const main = p.getByRole("navigation", { name: "Main", exact: true });
  const visible = async (text) => await p.getByText(text).first().waitFor();
  const heading = async (name) =>
    await p.getByRole("heading", { name, exact: true }).first().waitFor();
  const idle = () => p.evaluate(() => document.fonts.ready.then(() => true));
  const enter = async (selector) => phone ? await selector.tap() : await selector.click();
  const navigate = async (name) => await enter(btn(name, main));
  const draft = p.getByRole("textbox", { name: "Ask your library" });
  p.on("pageerror", (e) => errors.push(e.stack));
  p.on("request", (r) => {
    if (!r.url().startsWith(origin)) errors.push("external URL");
  });
  await p.route("**/api/library", async (route) => {
    const frame = route.request().postDataJSON(), { op, input } = frame;
    const answer = async (json) => await route.fulfill({ json });
    if (op === "messages.list") return await answer([mock]);
    if (op === "messages.get") return await answer(input.id === turn.id ? turn : mock);
    if (op === "messages.put") {
      writes.push(frame);
      sent.resolve();
      await pause.promise;
      return await answer({ ...mock, text: input.text });
    }
    if (op === "owner.read" && input.view === "library" && pause) {
      const block = pause;
      const response = await route.fetch();
      slow.resolve();
      await block.promise;
      await route.fulfill({ response }).catch(() => {});
      return;
    }
    if (fail && op === "owner.read") {
      return await route.fulfill({
        status: 503,
        json: { message: "<img src=x>" + "X".repeat(40000) },
      });
    }
    return await route.continue();
  });
  try {
    await p.goto(origin);
    await heading("Today");
    await idle();
    const catalog = async (mode) =>
      await p.evaluate(async (action) => {
        const res = await fetch("/proof/" + action + "-catalog", { method: "POST" });
        return (await res.json()).held;
      }, mode);
    assert(await catalog("hold"));
    const start = performance.now();
    await p.reload({ waitUntil: "domcontentloaded" });
    await heading("Today");
    await visible("Checking catalog · Last read");
    const returningMs = Math.round(performance.now() - start);
    await idle();
    const decision = p.locator(".decision button").first();
    await decision.focus();
    const y = (await decision.boundingBox()).y;
    await shot("returning");
    assert.equal(await catalog("release"), false);
    await p.waitForFunction(() => !document.getElementById("reading").textContent);
    assert(await decision.evaluate((d) => document.activeElement === d));
    assert(Math.abs((await decision.boundingBox()).y - y) <= 1);
    assert.deepEqual(statsRequests, []);
    await p.route("**/stats.js", async (route) => {
      await charts.promise;
      await route.continue();
    }, { times: 1 });
    const activity = p.locator("#sections");
    await navigate("Activity");
    await enter(btn("Stats", activity));
    await visible("Loading charts");
    await navigate("Library");
    await heading("Library");
    const script = p.waitForResponse((r) => r.url().endsWith("/stats.js"));
    charts.resolve();
    await script;
    await p.waitForFunction(() => typeof window.NightShiftChart?.draw === "function");
    assert(await p.locator("#stats").isHidden());
    assert(!statsRequests.includes("/api/stats"));
    await navigate("Activity");
    await enter(btn("Stats", activity));
    await heading("Library stats");
    await p.locator(".receipt-row").first().waitFor();
    assert.equal(statsRequests.filter((route) => route === "/stats.js").length, 1);
    await p.route("**/plot.css", (route) => route.abort("failed"), { times: 1 });
    await p.reload();
    await visible("Charts unavailable");
    await enter(btn("Reload stats"));
    await p.locator(".receipt-row").first().waitFor();
    await navigate("Today");
    await heading("Today");
    const gate = pause = Promise.withResolvers();
    await navigate("Library");
    await slow.promise;
    // Previous content stays in place without offering actions for the
    // wrong route. Only the results are inert. Navigation stays usable.
    assert(
      await p.evaluate(() => {
        const results = document.getElementById("results");
        const previous = results.querySelector(".decision button");
        previous?.focus();
        return results.inert && results.querySelector("h1")?.textContent === "Today" &&
          previous?.getClientRects().length && previous !== document.activeElement &&
          document.getElementById("workspace").getAttribute("aria-busy") === "true";
      }),
    );
    assert(await btn("Automation").evaluate((button) => !button.closest("[inert]")));
    const before = performance.now();
    await enter(btn("Automation"));
    await heading("Automation");
    const lag = performance.now() - before;
    assert(lag < 1500, "obsolete request blocked the new route");
    gate.resolve();
    pause = null;
    await p.waitForTimeout(150);
    await heading("Automation");
    assert.equal(await p.locator('#workspace[aria-busy="true"], #results[inert]').count(), 0);
    assert.deepEqual(writes, []);
    await visible("Reconciliation · Activity unconfirmed");
    await enter(p.getByText("Reconciliation · Activity unconfirmed", { exact: true }));
    await visible("Swamp could not confirm an active writer");
    await p.getByText("Reconciliation · Activity unconfirmed").scrollIntoViewIfNeeded();
    await shot("unconfirmed");
    assert.equal(await p.locator("#results .record").count(), 0);
    const saved = pause = Promise.withResolvers();
    await draft.fill("Save this in the background");
    await draft.press("Enter");
    await sent.promise;
    await navigate("Today");
    await heading("Today");
    await draft.fill("Keep the next draft");
    saved.resolve();
    pause = null;
    await visible("Message saved.");
    assert.equal(await draft.inputValue(), "Keep the next draft");
    assert.equal(writes.length, 1);
    await heading("Today");
    await draft.fill("");
    await navigate("Library");
    await heading("Library");
    const atlas = p.locator('[data-key^="card-m-1"]', { hasText: "Atlas" }).first();
    await atlas.locator("img").evaluate((img) => img.decode());
    await enter(atlas);
    await p.locator("#inspector img").evaluate((img) => img.decode());
    await shot("loaded");
    await enter(btn("← Back"));
    await heading("Library");
    await p.waitForFunction(() =>
      document.activeElement?.textContent.includes("Atlas") &&
      document.activeElement.tagName === "BUTTON"
    );
    const missing = p.locator(".record", { hasText: "No photo" });
    await missing.scrollIntoViewIfNeeded();
    await missing.locator("img[data-artwork-failed]").waitFor({ state: "attached" });
    assert(await missing.locator("img").isHidden());
    await enter(missing);
    await heading("No photo");
    await p.locator("#inspector img[data-artwork-failed]").waitFor({ state: "attached" });
    await shot("fallback");
    await p.goBack();
    await heading("Library");
    await enter(btn("Archived · 93"));
    await p.locator("#results").getByText("Archive 26", { exact: true }).waitFor();
    const choice = p.getByText("Archive 44", { exact: true });
    await choice.scrollIntoViewIfNeeded();
    const top = await p.evaluate(() => scrollY);
    await enter(choice);
    await heading("Archive 44");
    await p.goBack();
    await heading("Library");
    await p.waitForFunction(() =>
      document.activeElement.tagName === "BUTTON" &&
      document.activeElement.textContent.includes("Archive 44")
    );
    assert(Math.abs(top - await p.evaluate(() => scrollY)) < 5);
    await p.goForward();
    await heading("Archive 44");
    await navigate("Today");
    await heading("Today");
    await navigate("Library");
    await heading("Library");
    assert.equal(await btn("Archived · 93").getAttribute("aria-pressed"), "true");
    fail = true;
    await navigate("Today");
    await visible("No current reading.");
    assert.equal(await p.locator("#notice img").count(), 0);
    assert.equal(
      await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
    );
    await shot("failure");
    fail = false;
    await enter(btn("Retry"));
    await heading("Today");
    for (
      const [route, title] of [
        ["?view=attention", "Decisions"],
        ["?view=home&message=msg-1", "Which episode?"],
        ["?view=briefs", "Discover"],
        ["?view=home&feature=series%3A1&ep=e-102", "North Quay · S01E02"],
        ["?view=catalog&item=m-1", "Atlas"],
        ["?view=activity&section=operations", "Operations"],
        ["?view=reference&ref=history&q=Crossing", "Reference"],
        ["#stats?range=7d", "Library stats"],
      ]
    ) {
      await p.goto(origin + "/" + route);
      await heading(title);
      if (route.startsWith("#")) {
        assert.equal(await btn("Last 7 days").getAttribute("aria-pressed"), "true");
        await enter(btn("Next deliveries"));
        await visible("Page 2 of 4");
        await p.locator('#stats-deliveries [data-id="m-31"]').waitFor();
        await enter(btn("Previous deliveries"));
        await visible("Page 1 of 4");
      }
    }
    await p.goto(origin + "/?view=home&subject=e-101&feature=series%3A1&ep=e-101");
    await heading("Ask");
    await btn("Remove context e-101").waitFor();
    await enter(btn("Remove context e-101"));
    assert(await draft.evaluate((d) => d === document.activeElement));
    await p.goto(origin + "/?view=activity&section=feed&item=execution:workflow:fixture");
    await p.locator("#inspector").getByText("Receipt committed").waitFor();
    await p.goto(origin + "/?view=library&kind=movies&sort=delivered&filter=available");
    await heading("Library");
    assert.equal(await p.getByLabel("Kind", { exact: true }).inputValue(), "movie");
    assert.equal(await p.getByLabel("Sort", { exact: true }).inputValue(), "delivery");
    await p.goto(origin + "/?view=ask&message=" + turn.id);
    await p.locator("#stream").filter({ hasText: "Live preview" }).waitFor();
    assert((await p.locator("#stream").innerText()).includes("<img"));
    assert.equal(await p.locator("#stream img").count(), 0);
    assert.equal(await p.getByRole("button", { name: "Track request" }).count(), 0);
    await visible("Agent considering");
    await draft.fill("Keep writing");
    await shot("stream");
    const drop = await context.request.post(origin + "/proof/drop-reply/" + turn.id, {
      headers: { origin },
    });
    assert.equal(drop.status(), 200);
    await visible("Reply stream interrupted");
    turn = {
      ...turn,
      state: "question",
      working: false,
      reply: {
        kind: "question",
        text: "Choose the original or remake",
        choices: ["Original", "Remake"],
      },
    };
    await visible("Choose the original or remake");
    assert.equal(await draft.inputValue(), "Keep writing");
    assert.equal(await p.locator("#stream").count(), 0);
    assert.equal(streams, 1);
    await shot("reconciled");
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({ width, returningMs, lag, writes: writes.length, streams, errors }),
    );
  } catch (e) {
    await shot("unexpected");
    console.error(await p.locator("body").innerText().then((t) => t.slice(0, 500)), errors);
    throw e;
  } finally {
    pause?.resolve();
    charts.resolve();
    await context.close();
  }
}
(async () => {
  let browser;
  try {
    const [message] = await once(child.stderr, "data");
    if (!String(message).includes("Listening on")) throw Error(String(message));
    child.stderr.on("data", (m) => process.stderr.write(m));
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
    });
    for (const width of [320, 1440]) await run(browser, width);
  } finally {
    await browser?.close();
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
