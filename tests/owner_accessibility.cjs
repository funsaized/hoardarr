// Development-only assistive technology, reflow and slow navigation checks.
// Requires Playwright and axe-core 4.10.3 installed outside the application.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const output = process.argv[2];
assert.ok(output);
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
const origin = "http://127.0.0.1:17973";
const widths = [{ width: 390, height: 844 }, { width: 720, height: 450 }, {
  width: 1440,
  height: 900,
}, { width: 320, height: 640 }];
const audits = [], errors = [], layout = [];
const save = () =>
  fs.writeFileSync(
    path.join(output, "accessibility.json"),
    JSON.stringify({ audits, errors, layout }, null, 2),
  );
async function check(p, name) {
  await p.evaluate(() => document.fonts.ready);
  // The theme switch sits at the end of the page. Check the same viewport in both themes.
  await p.evaluate(() => window.scrollTo(0, 0));
  const width = await p.evaluate(() => innerWidth);
  const id = width + "-" + name;
  const tree = await p.locator("body").ariaSnapshot();
  fs.writeFileSync(path.join(output, id + ".txt"), tree);
  const audit = await p.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa", "best-practice"],
      },
    });
    return {
      rules: result.passes.length,
      violations: result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.slice(0, 4).map((n) => [n.target, n.failureSummary]),
      })),
    };
  });
  audits.push({ id, ...audit });
  const issues = await p.evaluate(() => {
    const issues = [];
    // The browser can supply the placeholder color even when all labels pass axe.
    function contrast(foreground, background) {
      const luminance = (color) => {
        const [r, g, b] = color.match(/[\d.]+/g).map((v) => {
          const n = Number(v) / 255;
          return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
        });
        return r * 0.2126 + g * 0.7152 + b * 0.0722;
      };
      const a = luminance(foreground), b = luminance(background);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) issues.push("viewport overflow");
    for (
      const e of document.querySelectorAll(
        "button,input,summary,textarea,select,a[href],.brief-pick,dialog[open],#inspector",
      )
    ) {
      if (!e.checkVisibility() || e.closest(".skip-content,details:not([open]) :not(summary)")) {
        continue;
      }
      const r = e.getBoundingClientRect();
      if (r.left < -1 || r.right > innerWidth + 1) {
        issues.push("overflow " + e.outerHTML.slice(0, 90));
      }
      if (e.matches("button,summary,textarea,select") && (r.height < 43.5 || r.width < 40)) {
        issues.push("small target " + r.width + " × " + r.height + " " + e.outerHTML.slice(0, 70));
      }
      if (e.matches("select,textarea,input:not([type=checkbox],[type=radio])")) {
        const style = getComputedStyle(e);
        const rim = contrast(style.borderTopColor, style.backgroundColor);
        if (rim < 3) {
          issues.push("field boundary " + rim.toFixed(2) + " " + e.outerHTML.slice(0, 70));
        }
        if (e.placeholder) {
          const hint = getComputedStyle(e, "::placeholder");
          const ratio = contrast(hint.color, style.backgroundColor);
          if (ratio < 4.5 || Number(hint.opacity) < 1) {
            issues.push("placeholder " + ratio.toFixed(2) + " " + e.placeholder);
          }
        }
      }
    }
    return issues;
  });
  if (issues.length) layout.push({ id, issues });
  if (
    audit.violations.length || issues.length ||
    ["zoom", "untrusted", "phone", "keyboard", "resized"].includes(name)
  ) await p.screenshot({ path: path.join(output, id + ".png") });
  save();
  console.log(id, audit.rules, audit.violations.map((v) => v.id), issues.length);
}
async function keyboard(p) {
  const tab = async (goal) => {
    for (let i = 0; i < 40; i++) {
      if (await goal.evaluateAll((nodes) => nodes.includes(document.activeElement))) return;
      await p.keyboard.press("Tab");
      const occluded = await p.evaluate(() => {
        const e = document.activeElement;
        if (e === document.body) return false;
        const r = e.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return (!hit || !e.contains(hit) || getComputedStyle(e).outlineStyle === "none") &&
          e.outerHTML.slice(0, 110);
      });
      if (occluded) errors.push(["occluded focus", occluded]);
    }
    throw Error("Tab stop missing: " + goal.toString());
  };
  const button = (name) => p.getByRole("button", { name, exact: true });
  const press = (k) => p.keyboard.press(k);
  const inspector = p.locator("#inspector");
  await tab(button("Review"));
  await press("Enter");
  await inspector.getByRole("heading", { name: "The Crossing" }).waitFor();
  await tab(button("Link records"));
  await press("Space");
  await p.getByRole("dialog").waitFor();
  await check(p, "keyboard");
  await press("Escape");
  assert.ok(await button("Link records").evaluate((e) => document.activeElement === e));
  await press("Escape");
  await inspector.waitFor({ state: "hidden" });
  await p.waitForFunction(() => document.activeElement?.innerText === "Review");
  await press("Control+k");
  await p.keyboard.type("reference");
  await tab(button("Reference"));
  await press("Enter");
  await p.getByRole("heading", { name: "Reference", exact: true }).waitFor();
  await press("/");
  const box = p.getByRole("textbox", { name: "Ask your library" });
  assert.ok(await box.evaluate((e) => e === document.activeElement));
  await p.keyboard.type("Draft on two lines");
  await press("Shift+Enter");
  await p.keyboard.type("still here");
  await press("Control+k");
  await p.keyboard.type("Library");
  await tab(button("Library"));
  await press("Enter");
  await p.getByRole("heading", { name: "Library", exact: true }).waitFor();
  assert.equal(await box.inputValue(), "Draft on two lines\nstill here");
}
// Use Chromium's real per-tab zoom in a fresh, temporary profile. This tiny test extension
// can see loopback tabs only. It is never part of the board or the appliance.
async function zoomed() {
  const extension = fs.mkdtempSync(path.join(output, "zoom-"));
  fs.writeFileSync(
    path.join(extension, "manifest.json"),
    JSON.stringify({
      name: "Local reflow test",
      version: "1.0",
      manifest_version: 3,
      background: { service_worker: "worker.js" },
      host_permissions: ["http://127.0.0.1/*"],
    }),
  );
  fs.writeFileSync(
    path.join(extension, "worker.js"),
    "chrome.runtime.onInstalled.addListener(()=>{});",
  );
  try {
    const context = await chromium.launchPersistentContext("", {
      executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
      locale: "en-US",
      args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
      ignoreDefaultArgs: ["--disable-extensions"],
    });
    context.once("close", () => fs.rmSync(extension, { recursive: true, force: true }));
    return context;
  } catch (error) {
    fs.rmSync(extension, { recursive: true, force: true });
    throw error;
  }
}
async function setZoom(context, page) {
  const worker = context.serviceWorkers()[0] ??
    await context.waitForEvent("serviceworker", { timeout: 5000 });
  const factor = await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: url + "/*" });
    if (!tab) throw Error("Missing local test tab");
    await chrome.tabs.setZoom(tab.id, 2);
    return await chrome.tabs.getZoom(tab.id);
  }, origin);
  assert.equal(factor, 2);
  await page.waitForFunction(() =>
    innerWidth === 720 && innerHeight === 450 && devicePixelRatio === 2
  );
}
async function exercise(browser, viewport) {
  const { width } = viewport;
  const context = width === 720 ? await zoomed() : await browser.newContext({
    viewport,
    isMobile: width < 500,
    hasTouch: width < 500,
    reducedMotion: "reduce",
    locale: "en-US",
  });
  const p = context.pages()[0] ?? await context.newPage();
  p.setDefaultTimeout(11000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (r) => {
    if (!r.url().startsWith(origin + "/")) errors.push(["unexpected request", r.url()]);
  });
  p.on("console", (e) => {
    if (e.type() === "error") errors.push(e.text());
  });
  await p.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
  try {
    await p.goto(origin);
    if (width === 720) await setZoom(context, p);
    await p.getByText("The Glass Orchard").waitFor();
    assert.ok(await p.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches));
    assert.ok(
      await p.evaluate(() => {
        const button = document.querySelector("#results .decision button");
        return button && !button.closest('[inert],[hidden],[aria-busy="true"]') &&
          button.getClientRects().length > 0;
      }),
      "The initial decision must be in the accessibility tree after loading",
    );
    await check(p, width === 720 ? "zoom" : width === 390 ? "phone" : "today");
    if (width === 1440 || width === 720) await keyboard(p);
    if (width === 390) {
      // Approximate a browser that resizes its content viewport when the keyboard opens.
      const draft = p.getByRole("textbox", { name: "Ask your library" });
      await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await draft.tap();
      await draft.fill("白夜 · 保留 this draft");
      await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      assert(await p.evaluate(() => scrollY > 400));
      await p.setViewportSize({ width, height: 354 });
      await p.waitForFunction(() => innerHeight === 354);
      assert(
        await draft.evaluate((node) => {
          const { top, bottom } = node.getBoundingClientRect();
          return node === document.activeElement && top >= 0 && bottom <= innerHeight;
        }),
        "Keyboard resize obscured the composer",
      );
      await check(p, "resized");
      await p.setViewportSize(viewport);
      assert.equal(await draft.inputValue(), "白夜 · 保留 this draft");
      await draft.fill("");
    }
    if (width === 320) {
      await p.route("**/api/library", async (route) => {
        const { op } = route.request().postDataJSON();
        if (op !== "owner.read") return route.continue();
        const response = await route.fetch();
        const payload = await response.json();
        const hostile = '<img src=/bad onerror="alert(1)"> & <script>run()</script> ' +
          "極端に長い名前".repeat(45);
        if (payload.detail) {
          const r = payload.detail.row;
          r.title = hostile;
          r.candidates[0].note = hostile + " ".repeat(10) + "x".repeat(3000);
        }
        return route.fulfill({ response, json: payload });
      });
      await p.getByRole("button", { name: "Review", exact: true }).tap();
      await p.locator("#inspector").getByText(/onerror=/).first().waitFor();
      assert.equal(await p.locator("#inspector img[src='/bad'], #inspector script").count(), 0);
      await check(p, "untrusted");
      await p.unroute("**/api/library");
    }
    for (
      const view of [
        "library",
        "discover",
        "transfers",
        "automation",
        "stats",
        "reference",
        "operations",
        "feed",
        "ask",
      ]
    ) {
      if (width === 320 && view === "library") await p.locator("[data-theme-choice=print]").tap();
      await p.goto(origin + "/?view=" + view);
      await p.waitForFunction(() =>
        document.querySelector("h1:not([hidden])") && document.title.includes("Hoardarr") &&
        document.querySelector("#health")?.innerText.includes("checked")
      );
      if (width === 720) assert.equal(await p.evaluate(() => devicePixelRatio), 2);
      if (view === "discover") {
        await p.getByRole("button", { name: "Edit example" }).click();
        await p.locator(".brief-form").waitFor();
      }
      if (view === "stats") await p.getByRole("heading", { name: "Library stats" }).waitFor();
      if (view === "library" && width !== 320) await p.locator("[data-theme-choice=print]").click();
      await check(p, view);
      if (view === "library" || view === "stats" || view === "discover") {
        await p.locator("[data-theme-choice=night]").click();
        await check(p, view + "-night");
        await p.locator("[data-theme-choice=print]").click();
      }
    }
  } catch (e) {
    errors.push([width, e.message]);
    await p.screenshot({ path: path.join(output, width + "-failed.png") }).catch(() => {});
  } finally {
    save();
    await context.close();
  }
}
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
  });
  const app = spawn("deno", [
    "run",
    "--cached-only",
    "--allow-all",
    "tests/owner_server.ts",
    "17973",
    "117",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    const [v] = await once(app.stderr, "data");
    assert.match(String(v), /Listening on/);
    app.stderr.on("data", () => {});
    const only = process.argv.slice(3).map(Number);
    for (const viewport of widths) {
      if (!only.length || only.includes(viewport.width)) await exercise(browser, viewport);
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(layout, []);
    assert.ok(audits.length && audits.every((a) => !a.violations.length));
  } finally {
    save();
    if (app.exitCode === null && app.signalCode === null) {
      app.kill();
      await once(app, "exit");
    }
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
