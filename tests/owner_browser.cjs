// Run with a locally installed Playwright, Chromium and ffmpeg. The fixture runs only on loopback.
const { chromium } = require("playwright");
const { strict: assert } = require("node:assert");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const output = process.argv[2];
if (!output) throw Error("Provide a private output directory");
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
const widths = process.argv.slice(3).map(Number);
const origin = "http://127.0.0.1:17968";
async function server(count, run, mode = "chart") {
  const child = spawn("deno", [
    "run",
    "--cached-only",
    "--allow-all",
    "tests/owner_server.ts",
    "17968",
    String(count),
    "",
    mode,
  ], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    const [message] = await once(child.stderr, "data");
    if (!String(message).includes("Listening on")) throw Error(String(message));
    child.stderr.on("data", (m) => process.stderr.write(m));
    await run();
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
}
async function journey(browser, width) {
  const record = !!process.env.RECORD && [390, 1440].includes(width);
  const viewport = {
    width,
    height: width === 1440 ? 900 : width === 320 ? 640 : width === 820 ? 1024 : 844,
  };
  const context = await browser.newContext({
    viewport,
    hasTouch: width <= 820,
    isMobile: width <= 820,
    timezoneId: "America/New_York",
    reducedMotion: "reduce",
    locale: "en-US",
    ...(record ? { recordVideo: { dir: output, size: viewport } } : {}),
  });
  const p = await context.newPage(), video = p.video(), errors = [], posts = [];
  const key = width + "-";
  p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => errors.push(e.stack));
  p.on("console", (e) => {
    if (e.type() === "error") errors.push(e.text());
  });
  p.on("response", (r) => {
    if (r.status() >= 400) {
      errors.push([r.status(), r.url(), r.request().postData()?.slice(0, 150)]);
    }
  });
  p.on("request", (r) => {
    if (!r.url().startsWith(origin)) errors.push("Nonlocal request " + r.url());
    if (r.postData()) posts.push({ url: r.url(), ...r.headers(), data: JSON.parse(r.postData()) });
  });
  const btn = (name, root = p) => root.getByRole("button", { name, exact: true }).first();
  const visible = (text, root = p) => root.getByText(text).first().waitFor({ state: "visible" });
  const click = async (target) => width <= 820 ? target.tap() : target.click();
  const nav = (name) => click(btn(name, p.locator("#views")));
  const view = async (label) => {
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(record ? 2450 : 80);
    const problems = await p.evaluate(() => {
      const issues = [];
      if (document.documentElement.scrollWidth > innerWidth + 1) {
        issues.push("page overflow " + document.documentElement.scrollWidth);
      }
      for (
        const e of document.querySelectorAll(
          "button,summary,textarea,input,select,dialog[open],#inspector, .record",
        )
      ) {
        const rect = e.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (rect.right > innerWidth + 2 || rect.left < -2) {
          issues.push([
            e.id || e.textContent.slice(0, 20),
            Math.round(rect.left),
            Math.round(rect.right),
          ]);
        }
      }
      return issues;
    });
    await p.screenshot({ path: path.join(output, key + label + ".png") });
    assert.deepEqual(problems, [], key + label + " " + JSON.stringify(problems));
  };
  try {
    await p.goto(origin);
    await visible("The Glass Orchard");
    assert.equal(await p.locator("main").count(), 1);
    assert.equal(await p.getByRole("navigation", { name: "Main" }).getByRole("button").count(), 4);
    const y = (await btn("Review").boundingBox()).y;
    assert(y + 44 <= viewport.height, "decision below fold");
    await view("today");
    const conversations = btn("Open conversations");
    assert.equal((await conversations.innerText()).trim(), "Ask");
    assert(await conversations.locator('[aria-hidden="true"]').isVisible());
    if (process.env.TEST_CLIENT_FONT) {
      const selector = ".arrivals .description strong";
      assert.match(await p.locator(selector).first().innerText(), /^白夜/);
      const client = await context.newCDPSession(p);
      try {
        await client.send("DOM.enable");
        await client.send("CSS.enable");
        const { root } = await client.send("DOM.getDocument");
        const { nodeId } = await client.send("DOM.querySelector", {
          nodeId: root.nodeId,
          selector,
        });
        const { fonts } = await client.send("CSS.getPlatformFontsForNode", { nodeId });
        console.log(JSON.stringify({ width, fonts }));
        assert(
          fonts.some((f) =>
            f.familyName.startsWith(process.env.TEST_CLIENT_FONT) && f.glyphCount === 2
          ),
        );
      } finally {
        await client.detach();
      }
    }
    const brand = await p.locator(".brand").boundingBox();
    const command = await btn("Commands").boundingBox();
    assert(Math.abs(brand.y - command.y) <= 2, "Commands should share the first row");
    const ask = p.getByRole("textbox", { name: "Ask your library" });
    await ask.fill("保留 my draft");
    await ask.press("Shift+Enter");
    await ask.pressSequentially("second line");
    const draft = await ask.inputValue();
    assert(draft.includes("\n"));
    assert(
      await ask.evaluate((field) => field.scrollHeight <= field.clientHeight + 1),
      "Short draft should fit on two lines",
    );
    const inspector = p.locator("#inspector");
    await click(btn("Review"));
    await visible("The Crossing", inspector);
    assert((await inspector.innerText()).includes("S02E03"));
    await view("decision");
    await click(btn("Link records", inspector));
    await view("confirmation");
    await p.keyboard.press("Escape");
    assert(
      await btn("Link records", inspector).evaluate((e) => document.activeElement === e),
      "dialog did not restore focus",
    );
    await click(btn("Link records", inspector));
    await click(p.locator("#apply-decision"));
    await visible("Record no longer pending");
    const proof = async () => await (await context.request.get(origin + "/proof")).json();
    assert((await proof()).closed);
    const post = posts.find((r) => r.url.endsWith("/api/operate/resolve"));
    assert.equal(
      (await context.request.post(post.url, {
        data: post.data,
        headers: { origin, "X-Command-Key": post["x-command-key"] },
      })).status(),
      200,
    );
    assert.equal((await proof()).commands.length, 1);
    await nav("Today");
    await visible("New arrivals");
    const acknowledgements = () => posts.filter((r) => r.data.op === "arrivals.ack");
    assert.equal(acknowledgements().length, 0, "listing an arrival must not mark it read");
    await click(p.locator(".arrivals .record").first());
    await visible("White night.mkv", inspector);
    await visible("Marked the selected receipts as seen");
    assert.equal((await proof()).seen.length, 1);
    const receipt = p.locator("#selected-receipt");
    assert.equal(acknowledgements().length, 1);
    const observed = acknowledgements()[0].data.input.receipts;
    assert.equal(observed.length, 1);
    assert.equal(observed[0].verifiedAt, new URL(p.url()).searchParams.get("receipt"));
    assert.match(observed[0].manifest, /^[a-f0-9]{64}$/);
    assert((await receipt.textContent()).includes(observed[0].manifest));
    assert(await receipt.evaluate((node) => node === document.activeElement));
    const fileName = receipt.getByText("White night.mkv", { exact: false }).first();
    await fileName.scrollIntoViewIfNeeded();
    await click(fileName);
    await receipt.locator("code").first().waitFor();
    await view("receipt");
    await p.goBack();
    await visible("Mark shown as seen");
    await click(btn("Mark shown as seen"));
    await visible("New arrivals · 20");
    assert.equal((await proof()).seen.length, 5);
    await nav("Library");
    const search = p.getByRole("searchbox").first();
    await search.fill("Archive");
    await search.press("Enter");
    await visible("more in all records");
    await click(p.locator('[data-key="filter-archived"]'));
    await visible("Archive 26");
    await click(btn("Next"));
    await visible("2 / 4");
    await view("archive");
    const card = p.locator("#results .record").nth(6);
    await card.focus();
    const prevURL = p.url(), focusKey = await card.getAttribute("data-key");
    await card.press("Enter");
    await visible("Removed locally", inspector);
    const detail = p.url();
    await p.goBack();
    await p.locator("#results .record").first().waitFor();
    assert.equal(p.url(), prevURL);
    assert.equal(
      await p.evaluate(() => document.activeElement.dataset.key),
      focusKey,
      "Back focus",
    );
    await p.goForward();
    await inspector.waitFor();
    assert.equal(p.url(), detail);
    await nav("Discover");
    await visible("Edit example");
    await view("discover");
    await click(btn("Edit example"));
    await visible("Preview brief");
    await click(btn("Preview brief"));
    await visible("Preview starts no work");
    assert.equal(posts.filter((x) => x.data.op === "briefs.save").length, 0);
    await view("preview");
    await click(btn("Cancel"));
    await nav("Library");
    await visible("2 / 4");
    assert.equal(await search.inputValue(), "Archive");
    await nav("Activity");
    await click(btn("Transfers", p.locator("#sections")));
    await visible("S01E01");
    await view("transfers");
    await click(p.locator('[data-key^="card-e-101"]').first());
    await visible("Partial bytes are protected", inspector);
    await view("protected");
    await click(inspector.getByText("Item timeline", { exact: true }));
    const order = inspector.getByRole("combobox", { name: "Timeline order" });
    await order.selectOption("oldest");
    await visible("12 readings", inspector);
    await click(btn("View retained samples", inspector));
    await visible("Each sequence identifies", inspector);
    assert.equal(await order.inputValue(), "oldest");
    await view("samples");
    await click(btn("Automation"));
    await visible("Media schedule disabled");
    await view("automation");
    await p.keyboard.press("Control+k");
    await p.locator("#command-text").fill("reference");
    await p.keyboard.press("Tab");
    await p.keyboard.press("Enter");
    await visible("Workflow steps");
    await click(btn("Workflow steps"));
    await visible("media", p.locator("#results"));
    await view("workflows");
    await click(btn("Stats", p.locator("#sections")));
    await p.goto(origin + "/?view=stats&range=1h");
    await p.locator(".receipt-row").first().waitFor();
    const stats = await p.evaluate(fs.readFileSync("tests/stats_browser.js", "utf8"));
    assert(stats.focusPreserved);
    const chart = p.locator('#history-chart [role="slider"]');
    await chart.focus();
    await chart.press("Home");
    assert.equal(await chart.getAttribute("aria-valuenow"), "0");
    assert.match(await chart.getAttribute("aria-valuetext"), /^No observation,/);
    await chart.press("ArrowRight");
    assert.equal(await chart.getAttribute("aria-valuenow"), "1");
    assert.match(await chart.getAttribute("aria-valuetext"), /[GM]iB,/);
    await chart.press("End");
    assert.equal(await chart.getAttribute("aria-valuenow"), "47");
    await chart.press("ArrowLeft");
    assert.equal(await chart.getAttribute("aria-valuenow"), "46");
    await chart.scrollIntoViewIfNeeded();
    const wrapped = await p.locator(".history-metrics strong").evaluateAll((cells) =>
      cells.filter((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell.firstChild);
        return range.getClientRects().length > 1 || cell.scrollWidth > cell.clientWidth + 1;
      }).map((cell) => cell.textContent)
    );
    assert.deepEqual(wrapped, [], "Chart values must fit on one line");
    await view("stats");
    await click(p.locator(".receipt-row").first());
    await visible("White night.mkv", inspector);
    await click(p.locator('[data-theme-choice="print"]'));
    await nav("Today");
    await visible("New arrivals");
    await view("print");
    assert.equal(await ask.inputValue(), draft);
    await p.reload();
    await visible("New arrivals");
    assert.equal(await ask.inputValue(), draft);
    await nav("Library");
    await visible("2 / 4");
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        width,
        y,
        posts: posts.length,
        decisionEffects: (await proof()).commands.length,
        stats,
      }),
    );
  } catch (e) {
    console.error(width, p.url(), errors, (await p.locator("body").innerText()).slice(0, 850));
    await p.screenshot({ path: path.join(output, key + "failure.png") });
    throw e;
  } finally {
    await context.close();
    if (video) {
      const source = await video.path();
      execFileSync("ffmpeg", [
        "-loglevel",
        "error",
        "-y",
        "-i",
        source,
        "-vcodec",
        "libx264",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        path.join(output, width === 390 ? "phone.mp4" : "desktop.mp4"),
      ]);
      fs.unlinkSync(source);
    }
  }
}
async function rangeTimings(browser, width) {
  const p = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: width === 390,
    reducedMotion: "reduce",
  });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (!r.ok()) errors.push([r.status(), r.url()]);
  });
  try {
    await p.goto(origin + "/?view=stats&range=1h");
    await p.locator(".receipt-row").first().waitFor();
    const timings = await p.evaluate(fs.readFileSync("tests/stats_timing.js", "utf8"));
    assert.equal(timings.length, 7);
    assert(
      timings.every((t) => t.focus && t.retained),
      "Expected the chart and range to retain focus and values",
    );
    assert.deepEqual(timings.map((t) => t.fetches), [1, 1, 0, 0, 0, 0, 0]);
    assert.deepEqual(errors, []);
    const item = width === 390 ? "m-1" : "m-2";
    const receipt = "2024-01-01T00:00:00.000Z";
    const open = async (at, page = 1) => {
      await p.goto(
        origin + "/?view=library&item=" + item + "&detailPage=" + page + "&receipt=" +
          encodeURIComponent(at),
      );
      await p.locator("#selected-receipt").getByText(/White night/).first().waitFor();
    };
    const marked = async () =>
      (await (await p.context().request.get(origin + "/proof")).json()).seen.filter((id) =>
        id.startsWith(item + "@")
      );
    await open(receipt);
    await p.getByText("Marked the selected receipts as seen.").waitFor();
    assert.deepEqual(await marked(), [item + "@" + receipt]);
    await open("2024-01-02T00:00:00.000Z");
    await p.locator("#selected-receipt").getByText(/removed locally/).waitFor();
    assert.deepEqual(await marked(), [item + "@" + receipt]);
    await open("latest", 2);
    await p.getByText("Marked the selected receipts as seen.").waitFor();
    const latest = new URL(p.url()).searchParams.get("receipt");
    assert(Date.parse(latest) > Date.parse("2024-05-01"));
    assert.deepEqual(await marked(), [item + "@" + receipt, item + "@" + latest]);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ width, timings, history: 83 }));
  } finally {
    await p.close();
  }
}
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
  });
  try {
    for (const w of widths.length ? widths : [390, 1440, 320, 820]) {
      await server(118, () => journey(browser, w));
    }
    await server(9, async () => {
      for (const w of [390, 1440]) await rangeTimings(browser, w);
    }, "timing");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
