import assert from "node:assert/strict";
import test from "node:test";
import { createJournal } from "../../terminal/owner-journal.mjs";

function harness() {
  const m = { stack: [] }, jobs = [], receipts = [];
  const brief = (text, run, detail) => ({ text, run, detail });
  const panel = (heading, lines, items, extra) => {
    const value = { i: 0, heading, lines, items: items.filter(Boolean), ...extra };
    m.stack.push(value);
    return value;
  };
  const request = (op, input) => {
    assert.equal(op, "library.stats");
    const p = Promise.withResolvers();
    jobs.push({ ...p, ...input });
    return p.promise;
  };
  const journal = createJournal({
    m,
    brief,
    panel,
    request,
    repaint() {},
    files(...args) {
      receipts.push(args);
    },
  });
  const top = () => m.stack.at(-1);
  const sync = () => journal.syncStats();
  const back = () => {
    m.stack.pop();
    sync();
  };
  function choose(label) {
    const item = top().items.find((x) => x.text.includes(label));
    assert(item, label);
    item.run();
    sync();
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  async function finish(i, title = "Archived", transfers = 1) {
    const key = "m-" + (i + 1);
    const t = 1700000000000 + i * 1000;
    jobs[i].resolve({
      range: jobs[i].range,
      start: t - 3600000,
      end: t,
      active: [],
      activeCount: 0,
      transfers,
      observedSince: null,
      verifiedBytes: 2,
      coveragePct: 100,
      bytes: null,
      buckets: [{ start: t - 1000, end: t, bytes: null, activeMs: null }],
      deliveryPage: jobs[i].page,
      recent: [{ key, at: t, title, bytes: 2 }],
    });
    await settle();
  }
  function close() {
    m.exit = true;
    sync();
  }
  return {
    m,
    open: () => journal.desk("stats"),
    sync,
    top,
    choose,
    back,
    settle,
    finish,
    jobs,
    receipts,
    close,
  };
}

test("the hour, day and week keep distinct totals across repeated range changes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1700000000000 });
  const h = harness();
  try {
    const counts = { "1h": 1, "24h": 4, "7d": 9 };
    h.open();
    await h.finish(0, "Day", counts["24h"]);
    let prior = "24h";
    for (const range of ["1h", "24h", "7d", "1h", "24h", "7d", "1h", "7d"]) {
      const seen = h.jobs.some((job) => job.range === range);
      const requests = h.jobs.length;
      h.choose(range + " range");
      assert.equal(h.jobs.length, requests + Number(!seen));
      const sheet = h.top();
      const focus = sheet.i;
      if (!seen) {
        assert.match(sheet.lines.join(" "), /Refreshing/);
        assert.ok(sheet.lines.join(" ").includes(counts[prior] + " verified deliveries"));
        await h.finish(requests, range, counts[range]);
      }
      assert.equal(h.top(), sheet);
      assert.equal(sheet.i, focus);
      assert.equal(sheet.items[sheet.i].text, "✓  " + range + " range");
      assert.ok(sheet.lines.join(" ").includes(counts[range] + " verified deliveries"));
      assert.match(sheet.lines.join(" "), /Current reading/);
      prior = range;
    }
    assert.deepEqual(h.jobs.map((job) => job.range), ["24h", "1h", "7d"]);
    t.mock.timers.tick(15000);
    assert.equal(h.jobs.length, 4);
    assert.equal(h.jobs[3].range, "7d");
  } finally {
    h.close();
    // Deno's node:test shares the clock between tests in this module.
    t.mock.timers.reset();
  }
});

test("switches retain dated evidence, failed ranges stay labeled, and hidden replies lose authority", async () => {
  const h = harness();
  try {
    h.open();
    await h.finish(0);
    const day = h.top();
    assert.match(day.lines.join(" "), /24h.*gap/);
    h.choose("1h range");
    assert.match(h.top().lines.join(" "), /Refreshing 1h.*24h/);
    h.choose("7d range");
    await h.finish(1, "Stale");
    assert.match(h.top().lines.join(" "), /Refreshing 7d.*24h/);
    h.jobs[2].reject(Error("lost"));
    await h.settle();
    assert.match(h.top().lines.join(" "), /7d unavailable.*24h.*Last known.*Live count unknown/);
    h.back();
    h.back();
    assert.equal(h.top(), day);
    assert.equal(h.jobs.length, 4);
    await h.finish(3);
    assert.match(h.top().lines.join(" "), /Current reading/);
    h.choose("Verified deliveries");
    h.choose("Archived");
    assert.deepEqual(h.receipts, [["m-1", "2023-11-14T22:13:20.000Z"]]);
  } finally {
    h.close();
  }
});

test("a visible refresh cannot retarget an open receipt list or a cursor", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness();
  try {
    h.open();
    await h.finish(0);
    t.mock.timers.tick(15000);
    assert.equal(h.jobs.length, 2);
    h.choose("Verified deliveries");
    await h.finish(1, "Changed");
    h.choose("Archived");
    assert.equal(h.receipts[0][0], "m-1");
    t.mock.timers.tick(60000);
    assert.equal(h.jobs.length, 2);
    h.back();
    h.choose("Cursor readings");
    assert.match(h.top().items[0].text, /gap/);
  } finally {
    h.close();
    t.mock.timers.reset();
  }
});

test("retry preserves the cursor, coalesces repeated keys and never reuses a failed cache as current", async () => {
  const h = harness();
  const retry = () => {
    h.m.stack.pop().refresh();
    h.sync();
  };
  try {
    h.open();
    await h.finish(0);
    h.top().i = 4;
    retry();
    retry();
    assert.equal(h.top().i, 4);
    assert.match(h.top().lines.join(" "), /Refreshing 24h/);
    assert.equal(h.jobs.length, 2);
    h.jobs[1].reject(Error("offline"));
    await h.settle();
    assert.match(h.top().lines.join(" "), /24h unavailable.*Last known/);
    h.choose("7d range");
    h.back();
    assert.equal(h.jobs.length, 4);
    assert.match(h.top().lines.join(" "), /Refreshing 24h.*Last known/);
    await h.finish(3);
    assert.match(h.top().lines.join(" "), /Current reading/);
    await h.finish(2);
    assert.equal(h.top().i, 4);
    assert.match(h.top().lines.join(" "), /^24h/);
  } finally {
    h.close();
  }
});
