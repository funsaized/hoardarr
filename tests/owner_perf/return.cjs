// Keep Chromium running. Close every tab and inject one uniquely identifiable
// change at a seeded random offset, using a writer outside of the board.
const assert = require("node:assert/strict");
const { clockWindow } = require("./bridge.cjs");
const widths = [1440, 390];
async function arrivals({ mode, n, open, control, origin, at, log, random, wait, size, timeout }) {
  const duration = Number(mode.slice(4)) * 1000;
  assert([90000, 600000, 15000].includes(duration));
  // Two baseline scans can overlap an independent write, causing the
  // first scan to be discarded. Retain 90 s client failures in either.
  const limit = size === 500 ? 125000 : 480000;
  const census = await control.call("census");
  let pending = census.pending;
  const bootstrap = await open();
  try {
    await bootstrap.page.goto(origin, { waitUntil: "commit" });
    await bootstrap.page.waitForFunction(
      (pending) =>
        globalThis.perf?.today && perf.current &&
        perf.reading.pending === pending,
      pending,
      { timeout: limit },
    );
  } finally {
    await bootstrap.close();
  }
  for (let index = 0; index < n; index++) {
    const closed = at();
    await wait(1000 + random() * (duration - 12000));
    const label = "Away " + crypto.randomUUID();
    const done = control.call("external", {
      actor: index % 2 ? "operator" : "adapter.local",
      label,
    });
    await wait(Math.max(0, closed + duration - at()));
    const proof = await done;
    assert(proof.version === 1);
    pending++;
    const clock = await control.clock();
    const expected = pending;
    const tabs = [];
    const returns = await Promise.all(widths.map(async (width) => {
      const ctx = await open(width, undefined, clock.offset);
      tabs.push({ ctx, width });
      const { page } = ctx;
      const row = {
        index,
        op: mode,
        width,
        started: at(),
        errorBound: clock.error,
        commit: proof.commit ? proof.commit + clock.offset : undefined,
        verified: proof.verified + clock.offset,
        created: proof.created + clock.offset,
        version: proof.version,
      };
      try {
        await page.goto(origin, { waitUntil: "commit", timeout: limit });
        const observed = await page.evaluate(async ({ expected, limit }) => {
          const result = { nav: performance.timeOrigin };
          const actionable = () => {
            const count = document.querySelector('[data-key^="go-ask-"]');
            return perf.actionable && perf.reading.pending === expected &&
              count?.textContent === "Pending conversations · " + expected &&
              !count.disabled && !!count.getClientRects().length;
          };
          await Promise.race([
            (async () => {
              if (!globalThis.perf) {
                await new Promise((resolve) =>
                  globalThis.addEventListener("DOMContentLoaded", resolve, { once: true })
                );
              }
              await Promise.all([
                perf.frame(() => perf.today).then((v) => result.prior = v),
                perf.frame(actionable).then((v) => result.usable = v),
              ]);
              result.trace = perf.reading.trace;
            })(),
            new Promise((r) => setTimeout(r, limit)),
          ]);
          return { ...result, ...perf.summary() };
        }, { expected, limit });
        Object.assign(row, observed, {
          started: observed.nav,
          away: observed.nav - closed,
          prior: observed.prior - observed.nav,
          usable: observed.usable - observed.nav,
          waitingForControls: observed.usable - observed.prior,
        }, ctx.metrics());
        assert(row.away >= duration - 1 && row.created > closed && row.verified <= observed.nav);
        assert(observed.usable && observed.actionable);
        if (row.errors) row.error = "http";
      } catch (e) {
        row.error = e.name;
        row.elapsed = at() - row.started;
      }
      log(row);
      return row;
    }));
    try {
      // Always keep the five separate idle periods. A timeout is a failure
      // even when the UI later recovers enough to exercise the safe action.
      if (returns.some((r) => r.error && r.error !== "http")) continue;
      // Send from each formerly closed context. Verify the exact key, text,
      // actor and version through independent Swamp before closing it again.
      for (const { ctx: { page }, width } of tabs) {
        const label = "Return " + crypto.randomUUID();
        const result = { index, op: "return-save", width };
        try {
          await page.locator("#ask textarea").fill(label);
          const button = page.locator("#ask button[type=submit]");
          assert(await button.isEnabled());
          const before = await control.clock();
          const saved = page.waitForResponse((r) =>
            r.url().endsWith("/api/library") &&
            r.request().postDataJSON()?.op === "messages.put", { timeout });
          await page.evaluate(() => perf.arm = true);
          await (width === 390 ? button.tap() : button.click());
          const response = await saved;
          const finished = at();
          result.started = await page.evaluate(() => performance.timeOrigin + perf.start);
          result.durable = finished - result.started;
          result.status = response.status();
          result.trace = response.headers()["x-astra-trace"];
          const { input } = response.request().postDataJSON();
          const obj = await response.json();
          assert(
            response.ok() && obj.actor === "board" && obj.state === "saved" && obj.text === label,
          );
          const proof = await control.call("verify", {
            key: input.key,
            label,
            trace: result.trace,
          });
          result.version = proof.version;
          // Log the independent commit even on the return journey. The
          // service still owes the caller a successful response within
          // the deadline. Never substitute the earlier of the two clocks.
          if (proof.commit) {
            Object.assign(result, clockWindow(before, await control.clock()));
            result.committedAt = proof.commit;
            result.created = proof.created + result.clockOffset;
            result.commit = proof.commit + result.clockOffset;
            result.verified = proof.verified + result.clockOffset;
            result.onDisk = result.commit + result.clockSpan - result.started;
          }
          pending++;
          assert(proof.version === 1);
          log(result);
        } catch (e) {
          log({ ...result, error: e.name });
          throw e;
        }
      }
    } finally {
      await Promise.all(tabs.map((t) => t.ctx.close()));
    }
  }
  assert.equal((await control.call("census")).pending, pending);
}
module.exports = { arrivals };
