// Faults use only the verified disposable services and the fixture's public
// HTTP contract. There is no acceleration switch or test endpoint in the image.
const assert = require("node:assert/strict");
const { bridge } = require("./bridge.cjs");

async function faults({ mode, control, size, open, prepared, at, log, random, wait, origin }) {
  const injector = await bridge(size);
  const clock = await control.clock();
  const before = await control.call("census");
  let count = before.pending;
  const call = async (op, input, available = true, timeout = 65000) => {
    const started = at();
    try {
      const r = await fetch(origin + "/api/library", {
        method: "POST",
        headers: {
          Origin: origin,
          ...(available ? { Prefer: "wait=0" } : {}),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ version: 1, op, input }),
        signal: AbortSignal.timeout(timeout),
      });
      const data = await r.json();
      const row = { status: r.status, ms: at() - started, trace: r.headers.get("x-astra-trace") };
      if (data.summary) {
        const { catalog: c, rules: p, live: l, detail: d } = data;
        Object.assign(row, {
          titles: data.summary.titles,
          revision: c.revision,
          observed: c.observed,
          stale: c.stale,
          checking: c.refreshing,
          live: !l.stale && !l.refreshing,
          policy: p?.admission,
          settings: !!p && !p.stale && !p.refreshing,
          storage: p?.storage,
          unread: data.summary.unread,
          pending: data.pendingCount,
          enabled: d?.work.actions.filter((a) => !a.disabled).length,
        });
      } else if (data.rows) row.rows = data.rows.length;
      return row;
    } catch (e) {
      return { ms: at() - started, error: e.name };
    }
  };
  const read = (latest = false) =>
    call(
      "owner.read",
      { view: "library", item: "m-1", ...(latest ? { receipt: "latest" } : {}) },
      !latest,
    );
  const healthy = ({ status, checking, stale, live, settings, policy, enabled, titles, pending }) =>
    status === 200 && !checking && !stale && live && settings && policy === "open" && enabled > 0 &&
    titles === size && pending === count;
  async function recover(kind, limit = 40000) {
    const started = at();
    let tries = 0, last;
    do {
      await wait(250);
      tries++;
      last = await read();
      if (healthy(last)) {
        log({ op: "recovery", kind, tries, elapsed: at() - started, ...last });
        return;
      }
    } while (at() - started < limit);
    log({ op: "recovery", kind, tries, ...last, error: "unconfirmed" });
    throw Error("Recovery failed");
  }
  const scenarios = {
    delay: async (page) => {
      const held = await injector.call("hold", { kind: "reader" });
      const begin = held.time + clock.offset;
      try {
        const proof = await control.call("external", {
          actor: "operator",
          label: "Held " + crypto.randomUUID(),
        });
        count++;
        assert(proof.version === 1);
        const responses = [];
        const started = at();
        await page.locator("#ask textarea").fill("Unsaved local draft");
        await page.keyboard.press("ArrowLeft");
        const typing = at() - started;
        await wait(Math.max(0, begin + 21200 - at()));
        const available = await read();
        let resolved = false;
        const strict = read(true).then((r) => {
          resolved = true;
          return r;
        });
        responses.push(available);
        await wait(Math.max(0, begin + 29700 - at()));
        const ui = await page.evaluate(() => {
          const field = document.querySelector("#ask textarea");
          return {
            draft: field?.value === "Unsaved local draft",
            focused: document.activeElement === field,
            selection: field.selectionStart === field.value.length - 1,
            markedDisabled: document.querySelector(".arrivals button")?.disabled,
            warned: /Checking catalog|Catalog unavailable/.test(
              document.querySelector("#reading").textContent,
            ),
            reads: perf.serial,
            errors: perf.errors,
          };
        });
        const blocked = !resolved;
        await wait(Math.max(0, begin + 30010 - at()));
        const end = await injector.call("release");
        const complete = await strict;
        log({
          op: "delay",
          started: begin,
          ms: end.time - held.time,
          typing,
          blocked,
          ...ui,
          early: responses[0],
          strict: complete,
          changed: proof.version,
        });
        assert(
          available.status === 200 && available.ms < 1000 && available.checking &&
            available.enabled === 0,
        );
        assert(
          blocked && healthy(complete) && ui.draft && ui.focused && ui.selection &&
            ui.markedDisabled && ui.warned,
        );
      } finally {
        await injector.call("release");
      }
    },
    history: async () => {
      const lookup = () => call("transfers.history", { subject: "e-101" });
      const first = await lookup();
      assert.equal(first.status, 200);
      await injector.call("hold", { kind: "history" });
      try {
        const slow = lookup();
        await wait(120);
        const fast = await read();
        await wait(3500);
        await injector.call("release");
        const complete = await slow;
        log({ op: "history", during: fast, slow: complete });
        assert(healthy(fast) && fast.ms < 1000 && complete.ms >= 3500 && complete.status === 200);
      } finally {
        await injector.call("release");
      }
    },
    policy: async () => {
      const start = await injector.call("hold", { kind: "policy" });
      try {
        const early = await read();
        await wait(14500);
        const late = await read();
        log({ op: "policy", elapsed: at() - start.time - clock.offset, early, late });
        assert(late.status === 200 && !late.settings && late.enabled === 0 && late.ms < 1000);
      } finally {
        await injector.call("release");
      }
    },
    provider: async () => {
      await injector.call("provider", { delay: 35 });
      try {
        await wait(8400);
        const late = await read();
        log({ op: "provider", late });
        assert(late.status === 200 && !late.live && late.ms < 1000 && late.titles === size);
      } finally {
        await injector.call("provider", { progress: 75 });
      }
    },
    storage: async () => {
      await injector.call("hold", { kind: "storage" });
      try {
        await wait(1200);
        const late = await read();
        log({ op: "storage", late });
        assert(
          late.status === 200 && late.storage === "unconfirmed" && late.enabled === 0 &&
            late.policy !== "open",
        );
      } finally {
        await injector.call("release");
      }
    },
    generation: async () => {
      await injector.call("hold", { kind: "generation" });
      try {
        await wait(1600);
        const late = await read(true);
        log({ op: "generation", late });
        assert(late.status === 503 && !late.titles);
      } finally {
        await injector.call("release");
      }
    },
    crash: async () => {
      const previous = await read(true);
      assert(healthy(previous));
      const held = await injector.call("hold", { kind: "reader" });
      try {
        const proof = await control.call("external", {
          actor: "operator",
          label: "Interrupted " + crypto.randomUUID(),
        });
        assert.equal(proof.version, 1);
        count++;
        // Confirm the read is actually blocked, even if the optional
        // history session was started earlier on another installation.
        await wait(Math.max(0, held.time + clock.offset + 21200 - at()));
        const during = await read();
        assert(
          during.status === 200 && during.checking && during.enabled === 0 &&
            during.observed === previous.observed && during.pending === count - 1,
        );
        const result = await control.call("crash");
        log({
          op: "crash",
          ...result,
          held: held.time,
          commit: proof.commit,
          version: proof.version,
          during,
        });
        assert.notEqual(result.old, result.new);
      } finally {
        await injector.call("release");
      }
    },
    race: async () => {
      const ctx = await open();
      try {
        // Bracket the held generation with independent, verified changes.
        // All boundaries below are timestamps from the same guest clock.
        const stagger = () => wait(20 + Math.floor(random() * 1050));
        const before = await control.call("external", {
          actor: "operator",
          label: "Before " + crypto.randomUUID(),
        });
        assert.equal(before.version, 1);
        count++;
        await stagger();
        const label = "Board " + crypto.randomUUID();
        const { page } = ctx;
        const result = await control.call("cold");
        assert(before.commit < result.start);
        // A fast small library can finish a cold rebuild before the second
        // writer commits. Pin this interval to the real query session so
        // both durable commits are provably inside the same rebuild.
        const held = await injector.call("hold", { kind: "reader" });
        let proof, other, released;
        try {
          await page.goto(origin, { waitUntil: "domcontentloaded" });
          await page.locator("#ask textarea").fill(label);
          await stagger();
          const response = page.waitForResponse((r) =>
            r.url().endsWith("/api/library") && r.request().postDataJSON().op === "messages.put"
          );
          await page.locator("#ask button[type=submit]").click();
          const saved = await response;
          assert.equal(saved.status(), 200);
          const input = saved.request().postDataJSON().input;
          assert.equal(input.text, label);
          const v = await saved.json();
          assert.equal(v.state, "saved");
          [proof, other] = await Promise.all([
            control.call("verify", {
              key: input.key,
              label,
              trace: saved.headers()["x-astra-trace"],
            }),
            stagger().then(() =>
              injector.call("external", {
                actor: "adapter.local",
                label: "Adapter " + crypto.randomUUID(),
              })
            ),
          ]);
          count += 2;
        } finally {
          released = await injector.call("release");
        }
        for (const write of [proof, other]) {
          assert.equal(write.version, 1);
          assert(write.commit >= held.time && write.commit <= released.time);
        }
        let current = await read(true);
        if (!healthy(current)) {
          await recover("race-strict");
          current = await read(true);
        }
        assert(healthy(current));
        const confirmed = (await control.call("clock")).time;
        await stagger();
        const after = await control.call("external", {
          actor: "operator",
          label: "After " + crypto.randomUUID(),
        });
        assert(after.commit > confirmed && after.version === 1);
        count++;
        log({
          op: "race",
          before: before.commit,
          start: result.start,
          held: held.time,
          board: proof.commit,
          external: other.commit,
          released: released.time,
          confirmed,
          after: after.commit,
          current,
        });
      } finally {
        await ctx.close();
      }
    },
  };
  const list = mode === "failure" ? Object.keys(scenarios) : [mode];
  try {
    for (const kind of list) {
      let ctx;
      try {
        // The generation replacement can leave the optional history
        // process older than the new catalog worker. Start independently.
        if (kind === "delay" || kind === "crash") await control.call("restart");
        ctx = await prepared();
        await scenarios[kind](ctx.page);
      } catch (e) {
        log({ op: "fault", kind, error: e.name, line: e.stack?.match(/faults.cjs:(\d+)/)?.[1] });
      } finally {
        await ctx?.close();
      }
      await recover(kind);
    }
    const final = await control.call("census");
    log({ op: "proof", ...final });
    assert.equal(final.pending, count);
  } finally {
    injector.end();
  }
}
module.exports = { faults };
