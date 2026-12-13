// Actual host Chromium against a private socket forwarded from the sealed qualification VM.
// Raw rows are numeric measurements and enum labels only. Never log response or command bodies.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { interaction } = require("./interaction.cjs");
const { bridge, clockWindow } = require("./bridge.cjs");
const [port, count, mode, repetitions, device, condition = "healthy"] = process.argv.slice(2);
const size = Number(count), n = Number(repetitions), width = Number(device);
const height = ({ [1440]: 900, [390]: 844, [820]: 1180, [320]: 660 })[width];
const variant = process.env.PERF_VARIANT;
assert(/^19\d{3}$/.test(port) && [500, 5000].includes(size) && n > 0 && n < 10001 && height);
const origin = "http://127.0.0.1:" + port;
const log = (r) => console.log(JSON.stringify({ variant, size, width, mode, condition, ...r }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const at = () => performance.timeOrigin + performance.now();
function hostPressure() {
  // Linux PSI totals are machine-wide microseconds, not time on the critical
  // path of this request. Keep them separate from guest and browser spans.
  const result = {};
  for (const topic of ["cpu", "io", "memory"]) {
    try {
      const line = readFileSync("/proc/pressure/" + topic, "utf8");
      const value = line.match(/^some .*total=(\d+)$/m);
      if (value) result[topic] = Number(value[1]);
    } catch { /* PSI is optional on the host. */ }
  }
  return result;
}
const cap = Number(process.env.PERF_UNREAD ?? (size === 500 ? 268 : 2680));
const baseline = variant === "base" || variant.startsWith("ref") || variant === "baseline";
const timeout = condition === "healthy"
  ? (baseline ? size === 500 ? 90000 : 300000 : 16000)
  : 60000;
let sequence = Number(process.env.PERF_SEED || 1473121);
function random() {
  sequence = (Math.imul(1664525, sequence) + 1013904223) >>> 0;
  return sequence / 4294967296;
}
let browser, control, offset;
function probe({ size, cap, variable, offset }) {
  const q = (selector) => document.querySelector(selector);
  let firstShift, lastShift, sessionShift = 0;
  const a = globalThis.perf = {
    serial: 0,
    progress: 75,
    expected: cap,
    history: [],
    tasks: [],
    shift: 0,
    cls: 0,
    errors: 0,
    requests: 0,
    bytes: 0,
    transitions: [],
    matches(nodes) {
      const values = [...nodes].map((p) => p.value);
      const expected = variable ? this.reading?.progress : this.progress;
      return values.length === 6 && expected >= 75 && expected <= 94 &&
        [expected, 7, 45, 100, 36, 12].every((n) => values.includes(n));
    },
    get reading() {
      return this.history.at(-1);
    },
    currentFor(ms) {
      const v = this.reading;
      return v && !v.stale && !v.checking && v.rules && v.live &&
        Date.now() - offset - v.observed + ms < 20000 &&
        Date.now() - offset - v.checkedAt + ms < 60000;
    },
    get current() {
      return this.currentFor(0);
    },
    get today() {
      const v = this.reading;
      return v?.correct && q(".decision")?.textContent.includes("The Glass Orchard") &&
        q(".arrivals h2")?.textContent.includes("· " + v.unread) &&
        this.matches(document.querySelectorAll('[data-key="work"] progress')) &&
        q("#results h1")?.textContent === "Today";
    },
    get actionable() {
      if (!this.current || !this.today) return false;
      const mark = q(".arrivals button"), send = q("#ask button[type=submit]");
      return mark?.textContent === "Mark shown as seen" &&
        [mark, send].every((button) =>
          button && !button.disabled && !button.closest("[inert],[hidden]") &&
          button.getClientRects().length
        );
    },
    summary() {
      const v = this.reading;
      return {
        time: performance.now(),
        correct: v?.correct,
        stale: v?.stale,
        checking: v?.checking,
        rules: v?.rules,
        live: v?.live,
        lag: Date.now() - offset - v?.observed,
        age: Date.now() - offset - v?.checkedAt,
        reads: this.history.length,
        decisions: document.querySelectorAll(".decision").length,
        progress: [...document.querySelectorAll('[data-key="work"] progress')].map((e) => e.value),
        urgent: !!q(".decision")?.textContent.includes("The Glass Orchard"),
        unread: v?.unread,
        view: !!q("#results h1"),
        notice: !!q("#notice")?.textContent,
        today: !!this.today,
        actionable: !!this.actionable,
        current: !!this.current,
        errors: this.errors,
        shift: this.shift,
        cls: this.cls,
        tasks: this.tasks,
      };
    },
    async frame(test, limit = Infinity) {
      let seen = false;
      const start = performance.now();
      while (performance.now() - start < limit) {
        await new Promise(requestAnimationFrame);
        const correct = !!test();
        if (correct && seen) return performance.timeOrigin + performance.now();
        seen = correct;
      }
      return null;
    },
  };
  const json = Response.prototype.json;
  Response.prototype.json = async function (...args) {
    const v = await json.apply(this, args);
    if (v?.summary && v.catalog && v.live) {
      const { summary: t, catalog: c, rules: r, live: l } = v;
      a.serial++;
      a.selected = v.detail?.row;
      const progress = v.items?.find((r) => r.progress >= 75 && r.progress < 95)?.progress;
      a.history.push({
        page: v.page,
        pending: v.pendingCount,
        progress,
        trace: this.headers.get("x-astra-trace"),
        correct: t.decisions === 1 && t.unread === a.expected && t.titles === size &&
          t.transfers === 6,
        unread: t.unread,
        observed: c.observed,
        revision: c.revision,
        stale: c.stale,
        checking: c.refreshing,
        rules: !!r && !r.stale && !r.refreshing && r.admission === "open",
        checkedAt: Date.parse(r?.checkedAt),
        measured: l.observed,
        live: !l.stale && !l.refreshing,
        enabled: v.detail?.work?.actions?.filter((x) => !x.disabled).length || 0,
        at: performance.now(),
      });
      if (a.history.length > 1000) a.history.shift();
      if (variable && progress) {
        const record = a.reading;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const last = a.transitions.at(-1);
            if (a.reading !== record || !a.current || q("#results")?.inert) return;
            const today = a.today;
            const link = today && q('[data-key^="go-ask-"]');
            // A Transfers response can carry a conversation count without
            // displaying it. Only a painted Today link proves that transition.
            const pending = link && !link.disabled && link.getClientRects().length &&
                link.textContent === "Pending conversations · " + record.pending
              ? record.pending
              : undefined;
            if (
              last?.progress === progress && (pending === undefined || last.pending === pending)
            ) return;
            if (
              today ||
              q("#results h1")?.textContent === "Transfers" &&
                a.matches(document.querySelectorAll("#results progress"))
            ) {
              a.transitions.push({
                observed: record.measured,
                progress,
                pending,
                paint: performance.timeOrigin + performance.now(),
              });
            }
          })
        );
      }
    }
    return v;
  };
  for (const type of ["longtask", "layout-shift", "resource"]) {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        if (type === "longtask") a.tasks.push(Math.round(e.duration));
        if (type === "layout-shift" && !e.hadRecentInput) {
          // Keep both the sum for individual inputs and the worst layout
          // shift window for long, continuously active tabs.
          if (
            lastShift === undefined || e.startTime - lastShift >= 1000 ||
            e.startTime - firstShift >= 5000
          ) {
            firstShift = e.startTime;
            sessionShift = 0;
          }
          lastShift = e.startTime;
          sessionShift += e.value;
          a.cls = Math.max(a.cls, sessionShift);
          a.shift += e.value;
        }
        if (type === "resource") {
          a.requests++;
          a.bytes += e.encodedBodySize;
        }
      }
    }).observe({ type, buffered: true });
  }
  for (const name of ["click", "input", "keydown", "popstate", "pointerdown"]) {
    globalThis.addEventListener(name, (e) => {
      if (e.isTrusted && a.arm) {
        a.start = e.timeStamp;
        if (a.checkInput) a.readyAtInput = !!a.current;
        a.arm = false;
      }
    }, true);
  }
  globalThis.addEventListener("error", () => a.errors++);
}
async function open(width = Number(device), shared, observedOffset = offset, unread = cap) {
  const height = ({ [1440]: 900, [390]: 844, [820]: 1180, [320]: 660 })[width];
  const context = shared ||
    await browser.newContext({
      viewport: { width, height },
      hasTouch: width <= 820,
      isMobile: width <= 820,
      locale: "en-US",
      timezoneId: "America/New_York",
      serviceWorkers: "block",
    });
  if (!shared) {
    await context.addInitScript(probe, {
      size,
      cap: unread,
      variable: mode.startsWith("four"),
      offset: observedOffset,
    });
    await context.addInitScript(interaction);
  }
  let page;
  if (shared) {
    // In one headless window, occluded tabs can drop to one animation
    // frame per second. Keep a single origin and connection pool but give
    // every active tab its own visible window. Do not disable throttling.
    const target = await context.newCDPSession(context.pages()[0]);
    const { targetInfo } = await target.send("Target.getTargetInfo");
    const next = context.waitForEvent("page");
    await target.send("Target.createTarget", {
      url: "about:blank",
      newWindow: true,
      browserContextId: targetInfo.browserContextId,
    });
    page = await next;
    await target.detach();
  } else page = await context.newPage();
  page.setDefaultTimeout(timeout);
  const client = await context.newCDPSession(page);
  let bytes = 0, requests = 0, errors = 0, events = 0, streamBytes = 0, timeouts = 0;
  await client.send("Network.enable");
  const streaming = new Set();
  client.on("Network.responseReceived", (e) => {
    if (e.type === "EventSource") streaming.add(e.requestId);
  });
  client.on("Network.dataReceived", (e) => {
    if (streaming.has(e.requestId)) streamBytes += e.encodedDataLength || e.dataLength;
  });
  client.on("Network.eventSourceMessageReceived", () => events++);
  client.on("Network.loadingFinished", (e) => {
    if (!streaming.delete(e.requestId)) bytes += e.encodedDataLength;
  });
  const issued = new WeakMap();
  page.on("request", (r) => {
    issued.set(r, at());
    requests++;
    if (
      !r.url().startsWith(origin + "/") && !r.url().startsWith("data:") &&
      !r.url().startsWith("blob:")
    ) errors++;
  });
  page.on("pageerror", () => errors++);
  page.on("response", (r) => {
    if (r.status() >= 400) errors++;
  });
  page.on("requestfailed", (r) => {
    // The UI can cancel obsolete reads. Its 90 s fetch deadline is a
    // failure even if a later retry ultimately puts a result on screen.
    // Chromium may leave timing().startTime at -1 when an aborted
    // request never receives response headers.
    const started = issued.get(r) ?? r.timing().startTime;
    if (started > 0 && at() - started >= 89500 && r.url() === origin + "/api/library") {
      errors++;
      timeouts++;
    }
  });
  if (condition === "blocked") await page.route("**/api/changes", (route) => route.abort());
  if (condition === "limited") {
    await client.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 80,
      downloadThroughput: 1024 * 512,
      uploadThroughput: 1024 * 128,
    });
    await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  }
  return {
    context,
    page,
    client,
    metrics: () => ({
      bytes: bytes + streamBytes,
      requests,
      errors,
      timeouts,
      events,
      streamBytes,
    }),
    close: () => shared ? page.close() : context.close(),
  };
}
async function visit(op, index) {
  const ctx = await open(), { page } = ctx;
  // Separate adverse visits have a fixed observation window. Include
  // every timeout even if the previous page became visible in that window.
  const timeout = condition !== "healthy" && op === "today"
    ? 10000
    : size === 500
    ? 125000
    : 300000;
  const pressure = hostPressure();
  const trial = { index, op, started: at() };
  try {
    if (["cold", "corrupt", "restart"].includes(op)) {
      const stats = await control.call("stats");
      if (!baseline && (op === "restart" || op === "corrupt")) {
        // Checkpoint writes are asynchronous. A missing file is a different
        // experiment from a truncated file and must never pass as corruption.
        while (!stats.cache && at() - trial.started < 15000) {
          await wait(250);
          Object.assign(stats, await control.call("stats"));
        }
        assert(stats.cache);
      }
      const clock = await control.clock();
      offset = clock.offset;
      const timing = await control.call(op);
      Object.assign(trial, {
        errorBound: clock.error,
        clockOffset: clock.offset,
        started: timing.start + clock.offset,
        socket: timing.socket - timing.start,
        saved: timing.saved,
      });
      if (op === "cold") assert.equal(timing.saved, 0);
      if (op === "corrupt") assert.equal(timing.saved, Buffer.byteLength("truncated checkpoint"));
      if (!baseline && op === "restart") assert(timing.saved > 0);
    }
    await page.goto(origin, { waitUntil: "commit", timeout });
    if (op === "probe") {
      await page.waitForFunction(() => perf?.history?.length > 0, null, { timeout });
      await page.waitForTimeout(200);
      log({ ...trial, ...await page.evaluate(() => perf.summary()), ...ctx.metrics() });
      return;
    }
    const result = await page.evaluate(async ({ timeout }) => {
      const result = { nav: performance.timeOrigin };
      await Promise.race([
        (async () => {
          if (!globalThis.perf) {
            await new Promise((resolve) =>
              globalThis.addEventListener("DOMContentLoaded", resolve, { once: true })
            );
          }
          // The current reading and both controls must survive a paint. A
          // response arriving on the second historical frame is too late.
          await Promise.all([
            perf.frame(() => perf.today).then((v) => result.prior = v),
            perf.frame(() => perf.actionable).then((v) => result.usable = v),
          ]);
          result.trace = perf.reading.trace;
        })(),
        new Promise((resolve) => setTimeout(resolve, timeout)),
      ]);
      const nav = performance.getEntriesByType("navigation")[0];
      const timings = {
        request: nav.requestStart,
        firstByte: nav.responseStart,
        document: nav.responseEnd,
        interactive: nav.domInteractive,
        contentLoaded: nav.domContentLoadedEventEnd,
        firstPaint: performance.getEntriesByName("first-paint")[0]?.startTime,
        firstRead: perf.history[0]?.at,
        finalRead: perf.reading?.at,
        afterRead: result.usable - result.nav - perf.reading?.at,
      };
      return { ...result, timings, ...perf.summary() };
    }, { timeout });
    const start = trial.socket ? trial.started : result.nav;
    Object.assign(trial, result, {
      started: start,
      prior: result.prior - start,
      usable: result.usable - start,
      waitingForControls: result.usable - result.prior,
      nav: result.nav - start,
    }, ctx.metrics());
    if (!result.usable || !result.actionable || trial.errors) trial.error = "content";
    const now = hostPressure();
    trial.hostStallMs = Object.fromEntries(
      Object.keys(pressure).filter((key) => now[key] >= pressure[key]).map((key) => [
        key,
        (now[key] - pressure[key]) / 1000,
      ]),
    );
    if (op === "traffic") {
      await wait(10000);
      Object.assign(trial, {
        idle: ctx.metrics(),
        idleSummary: await page.evaluate(() => perf.summary()),
      });
    }
    log(trial);
  } catch (e) {
    log({
      ...trial,
      ...ctx.metrics(),
      error: e.name,
      elapsed: at() - trial.started,
      ...await page.evaluate(() => globalThis.perf?.summary()).catch(() => ({})),
    });
  } finally {
    await ctx.close();
  }
}
async function main() {
  control = await bridge(size);
  try {
    const clock = await control.clock();
    offset = clock.offset;
    log({ op: "setup", clock, ...await control.call("stats") });
    if (["http", "strict", "expiry"].includes(mode)) {
      return await require("./http.cjs").measure({
        origin,
        control,
        log,
        mode,
        size,
        cap,
        at,
        n,
        variant,
        wait,
        random,
      });
    }
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
      args: [
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      ],
    });
    if (["probe", "today", "traffic", "cold", "restart", "corrupt"].includes(mode)) {
      for (let i = 0; i < n; i++) await visit(mode, i);
    } else if (["navigation", "ready", "extras", "interactive"].includes(mode)) {
      await flows(0);
    } else if (["save", "operator", "agent", "workflow"].includes(mode)) {
      await require("./write.cjs").changes({
        mode,
        condition,
        n,
        timeout,
        prepared,
        control,
        at,
        log,
        random,
        wait,
        baseline,
      });
    } else if (mode === "transfer") {
      await transfer();
    } else if (mode === "files" || mode === "ack" || mode === "receipt") {
      await require("./files.cjs").files({
        mode,
        width,
        n,
        control,
        cap,
        size,
        prepared,
        step,
        nav,
        timeout,
        at,
        log,
        baseline,
      });
    } else if (/^idle(15|90|600)$/.test(mode)) {
      await require("./return.cjs").arrivals({
        mode,
        n,
        open,
        control,
        origin,
        at,
        log,
        random,
        wait,
        size,
        timeout,
      });
    } else if (/^soak[014]$/.test(mode) || mode === "four" || mode === "four-extras") {
      await require("./load.cjs").load({
        mode,
        n,
        prepared,
        control,
        at,
        log,
        random,
        wait,
        size,
        flows,
        timeout,
      });
    } else if (
      [
        "failure",
        "delay",
        "history",
        "policy",
        "provider",
        "storage",
        "generation",
        "crash",
        "race",
      ].includes(mode)
    ) {
      await require("./faults.cjs").faults({
        mode,
        control,
        size,
        open,
        prepared,
        at,
        log,
        random,
        wait,
        origin,
      });
    } else throw Error("Unknown case");
  } finally {
    control.end();
    await browser?.close();
  }
}
async function prepared(view = "", shared, fresh = true, unread = cap) {
  const context = await open(width, shared, offset, unread);
  try {
    await context.page.goto(origin + view, { waitUntil: "commit" });
    // A preceding write can overlap two complete scans on frozen Astra.
    // This is setup only. The timer for each action starts at trusted input.
    await context.page.waitForFunction(
      (fresh) => globalThis.perf?.today && (!fresh || perf.current),
      fresh,
      { timeout: size === 500 ? 125000 : 480000 },
    );
    return context;
  } catch (e) {
    await context.close();
    throw e;
  }
}
async function step(ctx, meta, op, selector, id) {
  const { page } = ctx, started = at(), before = ctx.metrics();
  // Bound one interactive attempt without discarding it or preventing the
  // following, independent routes from getting their own samples. A long
  // censored wait is a failure, never a fast success in a percentile.
  const optional = ["ask", "stats", "discover", "files"].includes(op);
  const deadline = Math.min(timeout, condition === "limited" || optional ? 5000 : 2000);
  // The first unread visit can still commit after the interactive deadline.
  // Keep that exact page open for readback. A late frame is still a timeout.
  const observeMark = mode === "ack" && op === "files";
  try {
    const loc = typeof selector === "string" ? page.locator(selector).first() : selector;
    if (loc) await loc.scrollIntoViewIfNeeded({ timeout: deadline });
    const readyBeforeInput = await page.evaluate(async (args) => {
      // For the separate warm regression comparison only, measure how
      // long it took to obtain the prerequisite before issuing the input.
      // Never restart an action's clock once the input has been issued.
      if (args.ready) {
        const until = performance.now() + 480000;
        // Reserve time for Playwright to dispatch the actual input. This
        // only affects the extra valid-data series. The normal navigation
        // series still exercises expiry at any point in the interaction.
        while (!perf.currentFor(250)) {
          if (performance.now() >= until) throw Error("No current reading");
          await new Promise(requestAnimationFrame);
        }
      }
      beginInteraction(args);
      return !!perf.current;
    }, { op, id, timeout: observeMark ? timeout : deadline, ready: mode === "ready" });
    const setup = mode === "ready" ? at() - started : undefined;
    if (!loc) {
      if (op === "forward") await page.goForward({ waitUntil: "commit" });
      else if (op === "back") await page.goBack({ waitUntil: "commit" });
      else await page.keyboard.press("Enter");
    } else if (width <= 820) await loc.tap({ timeout: deadline });
    else await loc.click({ timeout: deadline });
    const result = await page.evaluate(() => perf.result);
    const metrics = ctx.metrics();
    const row = {
      ...(mode === "ready" ? { readyBeforeInput } : { readyAtInput: readyBeforeInput }),
      setup,
      op,
      ...meta,
      ...result,
      started,
      requests: metrics.requests - before.requests,
      bytes: metrics.bytes - before.bytes,
      errors: metrics.errors - before.errors,
    };
    if (row.errors && !row.error) row.error = "http";
    const lateMark = observeMark && !row.error && row.ms > deadline;
    if (lateMark) row.error = "timeout";
    log(row);
    // If a complete but old page arrived, the next control is real and
    // can be exercised. The stale action remains a timeout in its own
    // distribution. Never advance a receipt acknowledgement on this basis.
    return !row.error || lateMark ||
      !["ack", "receipt"].includes(mode) && row.error === "timeout" && row.hit && !!row.first;
  } catch (e) {
    log({
      op,
      ...meta,
      started,
      error: e.name,
      elapsed: at() - started,
      line: e.stack?.match(/browser.cjs:(\d+)/)?.[1],
      health: await page.evaluate(() => globalThis.perf?.summary()).catch(() => ({})),
    });
    return false;
  }
}
const nav = (id) => '[data-key="nav-' + id + '"]';
async function flows(tab, retained) {
  let ctx = retained;
  let visits = n;
  const extras = !["navigation", "ready", "four"].includes(mode);
  const normal = mode !== "extras" && mode !== "four-extras";
  // Each tab's query choices are independent of how far the others got.
  let choice = (Number(process.env.PERF_SEED || 1473121) + 7919 * tab) >>> 0;
  try {
    for (let index = 0; index < visits; index++) {
      const meta = { index, tab };
      choice = (Math.imul(1664525, choice) + 1013904223) >>> 0;
      try {
        // Keep navigation warm. On fresh browser visits to optional
        // routes, let the user click a real visible control immediately.
        // Their timer includes waiting for any renewal still in flight.
        ctx ??= await prepared("", undefined, !extras || (index === 0 && condition === "healthy"));
        const { page } = ctx;
        if (mode === "navigation" && index) {
          // A new warm series starts with valid Today data. The previous
          // interaction still includes any refresh it raced. Strict, idle,
          // load and traffic runs retain contention independently.
          await page.waitForFunction(() => perf.today && perf.current);
        }
        const go = async (op, selector, id) => {
          if (!await step(ctx, meta, op, selector, id)) throw Error("already logged");
        };
        if (normal) {
          const key = (i) => '[data-key="filter-' + i + '"]';
          const id = 2 + Math.floor(choice / 4294967296 * (cap - 1));
          await go("library", nav("library"));
          await go("all", key("all"));
          const search = page.locator("[data-key=query]");
          await search.fill("Archive " + id);
          await go("search", null, id);
          const card = page.locator("#results .record").filter({
            has: page.getByText("Archive " + id, { exact: true }),
          }).first();
          await go("detail", card, id);
          await go("back", null, id);
          await go("forward", null, id);
          await go("back", null, id);
          await go("repeat", card, id);
          await go("back", null, id);
          await search.fill("");
          await go("clear", null);
          await go("shelf", key("shelf"));
          const button = (name) =>
            page.locator("#results").getByRole("button", { name, exact: true }).first();
          await go("next", button("Next"));
          await go("previous", button("Previous"));
        }
        if (extras) {
          await step(ctx, meta, "discover", nav("discover"));
          await step(ctx, meta, "ask", '#ask button[data-go="ask"]');
        }
        await step(ctx, meta, "activity", nav("activity"));
        await step(ctx, meta, "transfers", nav("transfers"));
        if (extras) await step(ctx, meta, "stats", nav("stats"));
        await go("today", nav("today"));
      } catch (e) {
        if (e.message !== "already logged") log({ op: "prepare", ...meta, error: e.name });
        // An unavailable control can prevent the rest of this journey
        // from taking place on frozen Astra. Keep the failed input and
        // every other timing. Append independent journeys for coverage,
        // never replaying a command or replacing a timed-out sample.
        if (baseline && visits < Math.ceil(n * 1.2)) visits++;
        if (retained) {
          await ctx.page.goto(origin, { waitUntil: "commit" });
          // Wait for the replacement document only after recording the
          // failure. Repeatedly navigating away from a loading document
          // prevents the next button from ever becoming clickable.
          await ctx.page.waitForFunction(() => globalThis.perf?.today, undefined, {
            timeout: size === 500 ? 125000 : 480000,
          });
          continue;
        }
        await ctx?.close();
        ctx = undefined;
      }
      if (!retained && ctx && extras) {
        await ctx.close();
        ctx = undefined;
      }
    }
  } finally {
    if (!retained) await ctx?.close();
  }
}
async function transfer() {
  let context;
  await control.call("provider", { progress: 75 });
  try {
    context = await prepared("", undefined, condition === "healthy");
    const { page } = context;
    let last = 75;
    for (let index = 0; index < n; index++) {
      const progress = last === 94 ? 76 : last + 1;
      await wait(random() * 2900);
      const clock = await control.clock();
      const boundary = await control.call("provider", { progress });
      const trial = {
        op: "transfer",
        index,
        providerAt: boundary.time,
      };
      const result = await page.evaluate(async (progress) => {
        perf.progress = progress;
        // Include one full 30 s fallback interval on either service.
        const paint = await perf.frame(() =>
          perf.today && perf.reading.live &&
          document.querySelector('[data-key="work"] progress')?.value === progress, 40000);
        return paint && {
          paint,
          observed: perf.reading.measured,
          trace: perf.reading.trace,
          current: !!perf.current,
        };
      }, progress);
      Object.assign(trial, clockWindow(clock, await control.clock()));
      trial.started = boundary.time + trial.clockOffset;
      if (result) {
        const measured = result.observed + trial.clockOffset;
        const ms = result.paint - trial.started, observation = result.paint - measured;
        log({
          ...trial,
          ...result,
          ms,
          observation,
          detection: measured - trial.started,
          ...(observation < -trial.errorBound - 2 || measured + 1 < trial.started
            ? { error: "clock" }
            : {}),
        });
      } else log({ ...trial, error: "timeout", elapsed: at() - trial.started });
      last = progress;
    }
  } finally {
    await control.call("provider", { progress: 75 });
    await context?.close();
  }
}
main().catch((e) => {
  log({ op: "harness", error: e.name, line: e.stack?.match(/(?:browser|bridge).cjs:(\d+)/)?.[1] });
  process.exitCode = 1;
});
