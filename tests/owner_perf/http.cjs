// Node is outside the guest. Include socket transit, status, complete serialization, transfer and
// decoding, with an independent CLI census. Never persist a response body or an input frame.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
async function measure({ origin, control, log, mode, size, cap, at, n, wait, random }) {
  const census = await control.call("census");
  assert.equal(census.movies + census.episodes, size);
  const epoch = Number(readFileSync(process.env.PERF_PROJECT + "/epoch", "utf8"));
  let clock = await control.clock();
  const warm = 4;
  const cases = {
    home: {},
    shelf: { view: "library" },
    find: { view: "library", filter: "all", q: "Archive 42" },
    transfers: { view: "transfers" },
    latest: { view: "library", item: "m-1", receipt: "latest" },
  };
  const start = at();
  let last;
  const load = async (op, index, input, scheduled, skip = false) => {
    const row = { op, index, started: at(), scheduled };
    const sent = clock, previous = last?.sourceTime;
    try {
      const r = await fetch(origin + "/api/library", {
        headers: { Origin: origin, "content-type": "application/json" },
        method: "POST",
        body: JSON.stringify({ version: 1, op: "owner.read", input }),
        signal: AbortSignal.timeout(300000),
      });
      const body = await r.arrayBuffer();
      const data = JSON.parse(new TextDecoder().decode(body));
      Object.assign(row, {
        ms: at() - row.started,
        bytes: body.byteLength,
        status: r.status,
        trace: r.headers.get("x-astra-trace"),
      });
      assert(r.ok);
      const { summary: t, live: l, catalog: c, detail: d, rules: p } = data;
      Object.assign(row, {
        observed: c.observed + sent.offset,
        sourceTime: c.observed,
        age: at() - c.observed - sent.offset,
        enabled: d?.work?.actions?.filter((a) => !a.disabled).length,
        policy: Date.parse(p?.checkedAt) + sent.offset,
        revision: c.revision,
      });
      assert(t.titles === size && t.transfers === 6 && t.unread === cap && t.decisions === 1);
      assert(
        !c.stale && !c.refreshing && !l.stale && !l.refreshing && p && !p.stale && !p.refreshing &&
          p.admission === "open",
      );
      assert(data.pendingCount === census.pending);
      if (input.receipt) {
        assert(
          d && d.selectedReceipt.at === new Date(epoch - 60000).toISOString() &&
            d.row.key === "m-1",
        );
        assert(row.enabled > 0);
      }
      if (op === "find") assert(data.items.some((x) => x.title === "Archive 42"));
      if (op === "shelf") assert(data.items.length === 30);
      if (op === "transfers") assert(data.items.length === 6);
      if (last) assert.equal(c.revision, last.revision);
      if (op === "due") {
        row.prior = previous;
        row.errorBound = sent.error;
        row.clockOffset = sent.offset;
        row.expiredFor = row.started - sent.offset - previous - 20000;
        assert(row.expiredFor >= -sent.error && row.sourceTime > row.prior && row.age < 20000);
      }
      if (!last || row.sourceTime >= last.sourceTime) last = row;
      // On the original appliance policy can expire while the catalog
      // command is running. Keep its timing, without calling it usable.
      row.policyAge = at() - row.policy;
      if (!(row.age < 20000 && row.policyAge < 60000)) row.error = "expired";
    } catch (e) {
      row.error = e.name;
      row.ms = at() - row.started;
      row.line = e.stack?.match(/http.cjs:(\d+)/)?.[1];
    }
    if ((!skip || row.error) && !(mode === "expiry" && op === "due")) log(row);
    return row;
  };
  const prepare = async () => {
    for (let i = 0; i < warm; i++) {
      const row = await load("preflight", i, cases.latest, start, true);
      if (row.error && row.error !== "expired") return false;
    }
    return true;
  };
  if (mode === "expiry") {
    // Use only owner.read on a fresh service. An older, unused history
    // session can otherwise be mistaken for the catalog process. Stay below
    // the 25-minute session lifetime and verify the hold on the guest clock.
    for (let index = 0; index < n; index++) {
      if (index % 50 === 0) {
        last = undefined;
        const boot = await control.call("restart");
        log({ op: "expiry-setup", index, start: boot.start, socket: boot.socket });
        clock = await control.clock();
        if (!await prepare()) return;
      }
      let pending, releasing, released;
      const held = (await control.call("hold", { kind: "reader" })).time;
      try {
        clock = await control.clock();
        const due = last.sourceTime + 20000;
        const scheduled = due + clock.offset + 10 + Math.round(random() * 30);
        await wait(Math.max(0, scheduled - at()));
        while ((await control.call("clock")).time < due) await wait(1);
        clock = await control.clock();
        pending = load("due", index, cases.latest, scheduled);
        await wait(10);
        releasing = (await control.call("clock")).time;
      } finally {
        released = (await control.call("release")).time;
      }
      const row = await pending;
      const after = (await control.call("clock")).time;
      if (!(row.sourceTime >= Math.floor(releasing))) row.error ??= "renewed-under-hold";
      log({ ...row, held, releasing, released, after });
    }
    return;
  }
  if (!await prepare()) return;
  if (mode === "strict") {
    // At most one new request per 20 s. Never wait for an already slow
    // response before scheduling an independent strict reader. Use the
    // latest completed observation, including any renewal while we sleep.
    const pending = [];
    let next = 0;
    for (let index = 0; index < n; index++) {
      const jitter = Math.round(random() * 100);
      let scheduled;
      do {
        scheduled = Math.max(next, last.sourceTime + clock.offset + 20000) + jitter;
        await wait(Math.max(0, scheduled - at()));
        // VM wall time and the host monotonic clock can diverge over the
        // half-hour run. Also account for completions during this sleep.
        clock = await control.clock();
      } while (at() - clock.offset < last.sourceTime + 20000);
      next = at() + 20000;
      pending.push(load("due", index, cases.latest, scheduled));
    }
    await Promise.all(pending);
    return;
  }
  const keys = Object.keys(cases);
  for (let index = 0; index < n; index++) {
    for (let k = 0; k < keys.length; k++) {
      const op = keys[(k + index) % keys.length];
      await load(op, index, cases[op], at());
    }
  }
}
module.exports = { measure };
