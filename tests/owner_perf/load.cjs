// The traffic generators have independent SSH streams and monotonic deadlines.
// Neither the foreground nor a slow workflow is allowed to pace the next tick.
const { bridge, clockWindow } = require("./bridge.cjs");
const assert = require("node:assert/strict");
async function load({ mode, n, prepared, control, at, log, random, wait, size, flows, timeout }) {
  const active = mode === "four" || mode === "four-extras";
  const viewers = active ? 4 : Number(mode.slice(4));
  const tabs = [], timers = [], running = new Set();
  const meter = await bridge(size), provider = await bridge(size), writer = await bridge(size);
  let stopped = false, failed = false, last = 75, writes = 0;
  const stop = () => {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
  };
  const sequence = (op, due, period, run) => {
    let index = 0;
    const arm = (scheduled) => {
      if (stopped) return;
      const timer = setTimeout(() => {
        if (stopped) return;
        const current = index++;
        arm(scheduled + period());
        const task = run({ op, scheduled, index: current, started: at() }).catch((e) => {
          log({ op, index: current, error: e.name, scheduled });
          if (op === "job") failed = true;
        }).finally(() => running.delete(task));
        running.add(task);
      }, Math.max(0, scheduled - at()));
      timers.push(timer);
    };
    arm(due);
  };
  const resources = async (row) => {
    const values = await meter.call("stats");
    log({ ...row, ...values, tabs: tabs.map((t) => t.metrics()) });
    return values.time;
  };
  try {
    await provider.call("provider", { progress: 75 });
    const census = await control.call("census");
    log({ op: "census", ...census });
    for (let tab = 0; tab < viewers; tab++) tabs.push(await prepared("", tabs[0]?.context));
    const clock = await control.clock();
    if (!active) await wait(n < 120 ? 3000 : 60000);
    const start = at();
    const guestStart = await resources({ op: "warm", started: start, clock });
    sequence("resources", start + 10000, () => 10000, resources);
    if (active) {
      sequence("progress", start + 700, () => 6200 + random() * 1300, async (r) => {
        const progress = 76 + r.index % 19;
        const before = await provider.clock();
        const result = await provider.call("provider", { progress });
        const timing = clockWindow(before, await provider.clock());
        last = progress;
        log({
          ...r,
          ...timing,
          progress,
          providerAt: result.time,
          time: result.time + timing.clockOffset,
        });
      });
      sequence("job", start + 1200, () => 35000 + random() * 2000, async (r) => {
        if (failed) throw Error("Previous job failed");
        const before = await writer.clock();
        const v = await writer.call("job", { label: "Concurrent " + crypto.randomUUID() });
        const timing = clockWindow(before, await writer.clock());
        assert.equal(v.version, 1);
        writes++;
        log({
          ...r,
          ...timing,
          keyVersion: v.version,
          pending: census.pending + 1 + r.index,
          created: v.created + timing.clockOffset,
          committedAt: v.commit,
          commit: v.commit ? v.commit + timing.clockOffset : undefined,
          completed: v.completed + timing.clockOffset,
          verified: v.verified + timing.clockOffset,
        });
      });
      await Promise.all(tabs.map((t, i) => flows(i, t)));
    } else {
      // Resource counters use the guest clock. The host timer can end a
      // few milliseconds before a full guest interval under load.
      await wait(n * 1000);
      const remaining = guestStart + n * 1000 - (await meter.call("clock")).time;
      if (remaining > 0) await wait(Math.ceil(remaining) + 1);
    }
    stop();
    await Promise.all(running);
    await resources({
      op: "end",
      started: at(),
      elapsed: at() - start,
      clock: await control.clock(),
    });
    const result = await control.call("census");
    log({ op: "recensus", ...result });
    assert.equal(result.pending, census.pending + writes);
    if (active) {
      await Promise.all(tabs.map(async ({ page }, tab) => {
        try {
          await page.waitForFunction(
            ({ pending, last }) =>
              perf.reading.pending === pending && perf.current && perf.today &&
              perf.reading.progress === last,
            { pending: result.pending, last },
            { timeout },
          );
          await page.evaluate(() => perf.frame(() => perf.current && perf.today));
          log({ op: "caught-up", tab, pending: result.pending, progress: last });
        } catch (e) {
          log({ op: "caught-up", tab, error: e.name });
        }
      }));
    }
    for (let tab = 0; tab < tabs.length; tab++) {
      const ctx = tabs[tab];
      const summary = await ctx.page.evaluate(() => ({
        ...perf.summary(),
        transitions: perf.transitions,
      }));
      for (const event of summary.transitions) log({ op: "observed", tab, ...event });
      delete summary.transitions;
      log({ op: "tab", tab, ...ctx.metrics(), ...summary });
    }
  } finally {
    stop();
    await Promise.allSettled(running);
    await Promise.allSettled(tabs.reverse().map((t) => t.close()));
    if (active) await control.call("provider", { progress: 75 });
    for (const b of [meter, provider, writer]) b.end();
  }
}
module.exports = { load };
