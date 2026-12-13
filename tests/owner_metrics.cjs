// Compare the archived client with the replacement using the same fixtures and loopback sources.
// Run with node, an installed Playwright, a previous deploy/board directory and a private output dir.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const assert = require("node:assert/strict");
const [previous, output, tries = "5"] = process.argv.slice(2);
assert.ok(previous && output && Number(tries) > 0);
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
// The recovery suite runs several separate servers from 17971 through 17975.
const port = "17978", current = "http://127.0.0.1:" + port;
function archive(fixture) {
  // Mirror the former revision-aware protocol, including omission of unchanged sample bodies.
  fixture.catalog.rows = fixture.catalog.rows.map(({ verified: _verified, health, ...row }) => {
    if (!health) return row;
    const { session: _session, ...old } = health;
    return { ...row, health: old };
  });
  fixture.live.rows = fixture.live.rows.map(({ session: _session, ...row }) => row);
  const clients = new Set();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const route = url.pathname;
    function send(data, type = "application/json") {
      res.setHeader("Content-Type", type);
      res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
    }
    if (route === "/api/feed/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("event: entries\ndata: []\n\n");
      return;
    }
    if (route === "/api/changes") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"kind":"sync"}\n\n');
      clients.add(res);
      res.on("close", () => clients.delete(res));
      return;
    }
    if (route === "/api/board") {
      const revision = (reading, name) => {
        if (url.searchParams.get(name) !== reading.revision) return reading;
        const { revision, observed, stale } = reading;
        return { revision, observed, stale, refreshing: false };
      };
      return send({
        ...fixture,
        catalog: revision(fixture.catalog, "catalog"),
        live: revision(fixture.live, "live"),
      });
    }
    if (route === "/api/library") {
      let body = "";
      req.on("data", (part) => body += part);
      return req.on(
        "end",
        () => send(JSON.parse(body).op === "arrivals.get" ? { through: null, seen: [] } : []),
      );
    }
    if (route.startsWith("/api/operate")) return send({ status: "succeeded" });
    if (route.startsWith("/api/")) return send({ entries: [] });
    const file = path.resolve(previous, route === "/" ? "index.html" : "." + route);
    if (
      !file.startsWith(path.resolve(previous) + path.sep) ||
      !fs.statSync(file, { throwIfNoEntry: false })?.isFile()
    ) {
      res.writeHead(404);
      return res.end();
    }
    const type = {
      ".js": "text/javascript",
      ".css": "text/css",
      ".html": "text/html",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
      ".webp": "image/webp",
      ".json": "application/json",
    }[path.extname(file)];
    send(fs.readFileSync(file), type);
  });
  return {
    server,
    change() {
      fixture.live.rows[0] = {
        ...fixture.live.rows[0],
        progress: 81,
        bytes: 810000000,
        speed: 1234000,
      };
      fixture.live.revision = "L2";
      for (const res of clients) res.write('data: {"kind":"live"}\n\n');
    },
  };
}
async function pair(browser, size, width, iteration, fixture) {
  const { server, change } = archive(fixture(size));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const old = "http://127.0.0.1:" + server.address().port;
  const app = spawn("deno", [
    "run",
    "--cached-only",
    "--allow-all",
    "tests/owner_server.ts",
    port,
    String(size),
  ], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    const [m] = await once(app.stderr, "data");
    assert.match(String(m), /Listening on/);
    app.stderr.on("data", () => {});
    const results = [];
    const measure = async (which) => {
      const origin = which === "before" ? old : current;
      const p = await browser.newPage({
        viewport: { width, height: width === 390 ? 844 : 900 },
        isMobile: width === 390,
        hasTouch: width === 390,
        locale: "en-US",
        reducedMotion: "reduce",
      });
      const errors = [], requests = [], initial = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        assert.ok(r.url().startsWith(origin + "/"));
        requests.push(r);
      });
      p.on("response", (r) => {
        if (!r.ok()) errors.push([r.status(), r.url()]);
        if (r.request().resourceType() !== "eventsource") {
          initial.push(r);
        }
      });
      p.setDefaultTimeout(8500);
      await p.addInitScript(() => {
        window.EventSource = class extends EventSource {
          constructor(url, opts) {
            super(url, opts);
            this.addEventListener("message", (ev) => {
              if (JSON.parse(ev.data).kind === "live" && window.monitor && !window.changed) {
                window.changed = performance.now();
              }
            });
          }
        };
        window.shifts = [];
        new PerformanceObserver((list) => {
          for (const s of list.getEntries()) if (!s.hadRecentInput) window.shifts.push(s.value);
        }).observe({ type: "layout-shift", buffered: true });
      });
      await p.goto(origin);
      try {
        const usable = await p.evaluate(async () => {
          for (;;) {
            const text = document.body.innerText;
            if (
              text.includes("The Glass Orchard") && text.includes("75%") &&
              text.includes("New arrivals")
            ) break;
            if (performance.now() > 8000) throw Error("No usable summary: " + text.slice(0, 300));
            await new Promise(requestAnimationFrame);
          }
          await new Promise(requestAnimationFrame);
          return performance.now();
        });
        await p.waitForTimeout(500);
        const title = p.getByText("The Glass Orchard", { exact: true });
        const top = (await title.first().boundingBox()).y;
        const commands = () => requests.filter((r) => r.url().includes("/api/operate/"));
        const count = requests.length;
        if (which === "after") {
          for (const response of initial) {
            const url = new URL(response.url());
            if (!url.pathname.startsWith("/api/")) continue;
            assert.match(response.headers()["cache-control"] ?? "", /\bno-store\b/);
            if (url.pathname === "/api/library") {
              assert.equal(response.request().postDataJSON().op, "owner.read");
            }
          }
        }
        const sizes = await Promise.all(initial.map(async (r) => (await r.body()).length));
        const bytes = sizes.reduce((a, b) => a + b, 0);
        const result = {
          iteration,
          size,
          which,
          width,
          usable,
          bytes,
          count,
          top,
          questions: await title.count(),
          shift: await p.evaluate(() => window.shifts.reduce((a, b) => a + b, 0)),
          initialCommands: commands().length,
        };
        result.reads = requests.filter((r) => r.url().includes("/api/")).map((r) =>
          r.postDataJSON()?.op ?? new URL(r.url()).pathname
        );
        if (iteration === 0) {
          await p.screenshot({
            path: path.join(output, which + "-" + size + "-" + width + ".png"),
          });
        }
        assert.equal(result.questions, 1);
        assert.equal(result.initialCommands, 0);
        const first = which === "before"
          ? title.first()
          : p.getByRole("button", { name: "Review", exact: true }).first();
        result.reviewTop = (await first.boundingBox()).y;
        if (which === "after") {
          assert.ok(result.reviewTop > 0 && result.reviewTop + 44 < (width === 390 ? 700 : 800));
        }
        await p.evaluate(() => window.monitor = true);
        if (which === "before") change();
        else {
          assert.ok(
            (await p.context().request.post(current + "/proof/growth", { headers: { origin } }))
              .ok(),
          );
        }

        result.lag = await p.evaluate(async () => {
          const start = performance.now();
          while (!document.body.innerText.includes("81%")) {
            if (performance.now() - start > 18000) throw Error("No growth sample");
            await new Promise(requestAnimationFrame);
          }
          await new Promise(requestAnimationFrame);
          return performance.now() - window.changed;
        });
        assert.ok(Number.isFinite(result.lag));
        const link = p.getByRole("button", {
          name: which === "before" ? "Link episode" : "Link records",
          exact: true,
        }).first();
        const targets = [
          first,
          ...(which === "before"
            ? [p.locator('details[data-key="season-review-S02"] summary')]
            : []),
          link,
          p.locator("#apply-decision"),
        ];

        const activate = (target) => width === 390 ? target.tap() : target.click();
        for (const target of targets.slice(0, -1)) await activate(target);
        const [response] = await Promise.all([
          p.waitForResponse((r) => r.url().endsWith("/api/operate/resolve")),
          activate(targets.at(-1)),
        ]);
        assert.ok(response.ok());
        result.presses = targets.length;
        result.posts = commands().length;
        assert.equal(result.posts, 1);
        assert.deepEqual(errors, []);
        results.push(result);
      } catch (error) {
        console.error(which, width, errors, (await p.locator("body").innerText()).slice(-400));
        await p.screenshot({ path: path.join(output, "failure.png") });
        throw error;
      } finally {
        await p.close();
      }
    };
    for (const which of iteration % 2 ? ["after", "before"] : ["before", "after"]) {
      await measure(which);
    }
    return results;
  } finally {
    server.closeAllConnections();
    server.close();
    if (app.exitCode === null && app.signalCode === null) {
      app.kill();
      await once(app, "exit");
    }
  }
}
(async () => {
  const { fixture } = await import("./owner_fixture.ts");
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
  });
  const rows = [];
  try {
    for (let i = 0; i < Number(tries); i++) {
      for (const size of [117, 4999]) {
        // The first client has just changed the telemetry and resolved the case.
        // Start both servers afresh for the next viewport.
        for (const width of [1440, 390]) {
          rows.push(...await pair(browser, size, width, i, fixture));
          fs.writeFileSync(path.join(output, "measurements.json"), JSON.stringify(rows, null, 2));
        }
      }
    }
    for (const { size, width, which } of rows.filter((r) => !r.iteration)) {
      const group = rows.filter((r) => r.size === size && r.width === width && r.which === which);
      const med = (k) => group.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(group.length / 2)];
      console.log({
        size,
        width,
        which,
        median: Object.fromEntries(
          [
            "usable",
            "bytes",
            "count",
            "top",
            "reviewTop",
            "questions",
            "shift",
            "lag",
            "presses",
            "posts",
          ].map(
            (k) => [k, med(k)],
          ),
        ),
      });
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
