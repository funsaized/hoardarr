// No host Swamp executable or repository. Only a private fixture and its pipe/process doubles.
import { strict as assert } from "node:assert";
import { QuerySession } from "../../src/query_session.ts";
import {
  type Entry,
  metadata,
  reconcile,
  scope,
  type Source,
} from "../../src/owner/catalog-model.ts";
import { catalogEngine } from "../../src/owner/catalog-engine.ts";
import { catalogNotices } from "../../src/owner/catalog-notices.ts";
import { pagedSource } from "../../src/owner/paged-source.ts";
import { joinCatalog } from "../../src/owner/projection.ts";
import { Window } from "../../src/owner/protocol.ts";
import { compareReaders } from "./compare_readers.ts";
import { project } from "./cel.ts";
import { publish, setup, start } from "./fixture.ts";

Deno.test("writer sequences coalesce and repair gaps without trusting a replay or a late poll", async () => {
  const read = Promise.withResolvers<number>();
  let calls = 0, invalidations = 0;
  const next = () => {
    switch (++calls) {
      case 1:
        return read.promise;
      case 2:
        return Promise.reject(Error("missing hint"));
      default:
        return Promise.resolve(9);
    }
  };
  const signals = catalogNotices(2, next, () => invalidations++);
  try {
    const pending = signals.check();
    await signals.check();
    assert.equal(calls, 1);
    for (const seq of [0, 2, 5, 5, 3, -2, 5.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      signals.observe(seq);
    }
    read.resolve(4);
    await pending;
    assert.equal(invalidations, 1);
    await signals.check();
    assert.equal(invalidations, 1);
    await signals.check();
    assert.equal(invalidations, 2);
    signals.observe(9);
    signals.observe(8);
    const final = signals.check();
    signals.close();
    await final;
    signals.observe(10);
    assert.equal(invalidations, 2);
  } finally {
    signals.close();
  }
  assert.throws(() => catalogNotices(-1, next, () => {}));
});

Deno.test("a lost immediate notice reaches the observer once through a later heartbeat", async () => {
  let seq = 0, invalidations = 0;
  const repaired = Promise.withResolvers<void>();
  const signals = catalogNotices(0, () => Promise.resolve(seq), () => {
    invalidations++;
    repaired.resolve();
  });
  try {
    await signals.check();
    assert.equal(invalidations, 0);
    seq = 12;
    await repaired.promise;
    signals.observe(10);
    await signals.check();
    assert.equal(invalidations, 1);
  } finally {
    signals.close();
  }
});

for (const size of [500, 5000]) {
  Deno.test("session and paged snapshots match the direct CEL reading at " + size, async () => {
    const root = Deno.makeTempDirSync({ dir: "/tmp" });
    const previous = Deno.env.get("HOARDARR_SWAMP");
    try {
      const seed = await setup(root, size);
      const { binding } = start(root);
      const db = new QuerySession(root), pages = pagedSource(root);
      const direct = joinCatalog(project(size, true).plain);
      const reader = catalogEngine({
        source: db,
        binding: () => Promise.resolve(binding),
        publish() {},
      });
      try {
        const page = async () =>
          Window.parse(
            await reader.request({
              kind: "window",
              available: false,
              query: { view: "library", sort: "title", q: "Winter", offset: 0, limit: 30 },
            }),
          );
        const match = await compareReaders(root, size, () => Promise.resolve(direct));
        assert.equal(match.resources, seed.length);
        const first = await page();
        assert.equal(first.freshness, "current");
        assert.equal(reader.pollDelay(true), 400);
        const a = (await reconcile(db)).value;
        assert.deepEqual([...a.entries.values()].map((e) => e[0]), seed.map((e) => e[0]));
        assert.equal((await page()).revision, first.revision);
        publish(root, { burst: 1 });
        const delta = (await reconcile(db, a)).value, paged = (await reconcile(pages, a)).value;
        assert.deepEqual([...delta.entries], [...paged.entries]);
        assert.equal([...delta.entries].filter(([key, e]) => e !== a.entries.get(key)).length, 250);
        await reader.refresh();
        const next = await page();
        assert.notEqual(next.revision, first.revision);
        assert.equal(next.items[0].id, first.items[0].id);
        assert.match(next.items[0].title, /Cut 1/);
        assert(Date.parse(next.observedAt) >= Date.parse(first.observedAt));
        // The CLI may return fewer metadata rows than requested per page.
        publish(root, { burst: 1, pageSize: 1000 });
        const multi = (await reconcile(pages, paged)).value;
        assert.deepEqual([...multi.entries], [...paged.entries]);
        for (const fault of ["incomplete", "repeat", "malformed"]) {
          publish(root, { fault });
          await assert.rejects(reconcile(pages, paged), /Incomplete/);
        }
      } finally {
        reader.close();
        pages.close();
      }
    } finally {
      if (previous === undefined) Deno.env.delete("HOARDARR_SWAMP");
      else Deno.env.set("HOARDARR_SWAMP", previous);
      Deno.removeSync(root, { recursive: true });
    }
  });
}

Deno.test("a paged read cannot publish across a moving inventory", async () => {
  const { rows } = project(500);
  const changed = structuredClone(rows);
  changed[0][0][6] = crypto.randomUUID();
  changed[0][0][7]++;
  changed[0][1].title = "Updated";
  let calls = 0;
  const db: Source = {
    paged: true,
    hint: () => Promise.resolve(null),
    query<T>(predicate: string, select: string) {
      if (select === metadata) {
        return Promise.resolve((calls++ === 0 ? rows : changed).map(([d]) => d) as T[]);
      }
      const result: Entry[] = predicate.includes("id in [") ? [changed[0]] : rows;
      return Promise.resolve(structuredClone(result) as T[]);
    },
  };
  const { value } = await reconcile(db);
  assert.equal(calls, 4);
  assert.equal([...value.entries.values()][0][1].title, "Updated");
});

Deno.test("only a notified session without hints defers the next full inventory", async () => {
  const { rows } = project(500);
  let inventories = 0;
  const engine = catalogEngine({
    binding: () =>
      Promise.resolve({ installation: "test", generation: "fixture", uid: Deno.uid()! }),
    source: {
      hint: () => Promise.resolve(null),
      inventory<T>() {
        inventories++;
        return Promise.resolve(rows.map(([d]) => d) as T[]);
      },
      query<T>() {
        return Promise.resolve(structuredClone(rows) as T[]);
      },
      close() {},
    },
    publish() {},
  });
  try {
    await engine.refresh();
    assert.equal(inventories, 1);
    assert.equal(engine.pollDelay(false), 400);
    const repair = engine.pollDelay(true);
    assert(repair > 400 && repair <= 5000);
    await engine.request({ kind: "invalidate", reason: "write" });
    await engine.request({ kind: "check" });
    assert.equal(inventories, 2);
  } finally {
    engine.close();
  }
});

Deno.test("a thousand window changes cannot cause or postpone the worker's next census", async () => {
  const { rows } = project(500);
  const clock = Date.now;
  for (const mode of ["session", "companion", "paged"]) {
    let now = clock();
    const calls = { hints: 0, inventories: 0, bodies: 0 };
    const descriptors = <T>() => {
      calls.inventories++;
      return Promise.resolve(rows.map(([d]) => d) as T[]);
    };
    const engine = catalogEngine({
      renew: true,
      binding: () =>
        Promise.resolve({ installation: "test", generation: "fixture", uid: Deno.uid()! }),
      source: {
        paged: mode === "paged",
        comparable: mode === "companion",
        hint() {
          calls.hints++;
          return Promise.resolve(null);
        },
        inventory: mode === "paged" ? undefined : descriptors,
        query<T>(_predicate: string, select: string) {
          if (select === metadata) return descriptors<T>();
          calls.bodies++;
          return Promise.resolve(structuredClone(rows) as T[]);
        },
        close() {},
      },
      publish() {},
    });
    Date.now = () => now;
    try {
      await engine.refresh();
      const initial = { ...calls };
      assert.equal(initial.inventories, mode === "paged" ? 2 : 1);
      // The fake clock crosses the repair deadline. Only the explicit tick
      // may check the source while this reading is still valid.
      for (let i = 0; i < 1000; i++) {
        now += 14;
        const page = Window.parse(
          await engine.request({
            kind: "window",
            available: i % 2 === 0,
            query: {
              view: i % 2 ? "explore" : "library",
              sort: i % 3 ? "title" : "title-desc",
              offset: i % 5 * 30,
              q: "Archive " + i % 100,
              limit: 30,
            },
          }),
        );
        assert.equal(page.freshness, "current");
      }
      assert.deepEqual(calls, initial);
      await engine.tick();
      assert.equal(calls.inventories, initial.inventories * 2);
      assert.equal(calls.bodies, initial.bodies);
    } finally {
      engine.close();
      Date.now = clock;
    }
  }
});

Deno.test("a clock step at the inventory or its final fence cannot supply current evidence", async () => {
  const clock = Date.now;
  let now = clock();
  Date.now = () => now;
  try {
    for (const step of ["inventory", "fence", "none"]) {
      let pass = 0;
      const read = reconcile({
        query: () => Promise.resolve([]),
        inventory: () => {
          now += step === "inventory" ? -100 : 120;
          return Promise.resolve([]);
        },
        hint: () => {
          if (++pass === 2 && step === "fence") now -= 100;
          return Promise.resolve(null);
        },
      });
      if (step === "none") {
        const result = await read;
        assert.equal(result.verified - result.observed, 120);
      } else {
        await assert.rejects(read, /Clock stepped back/);
      }
    }
  } finally {
    Date.now = clock;
  }
});

Deno.test("a clock correction leaves a dated window until a fresh inventory succeeds", async () => {
  const { rows } = project(500);
  const clock = Date.now;
  let now = clock(), reads = 0;
  const engine = catalogEngine({
    renew: true,
    binding: () =>
      Promise.resolve({ installation: "test", generation: "fixture", uid: Deno.uid()! }),
    source: {
      query: <T>() => Promise.resolve(structuredClone(rows) as T[]),
      inventory<T>() {
        if (++reads === 2) now -= 100;
        return Promise.resolve(rows.map(([d]) => d) as T[]);
      },
      hint: () => Promise.resolve(null),
      close() {},
    },
    publish() {},
  });
  const view = async (available: boolean) =>
    Window.parse(
      await engine.request({
        kind: "window",
        available,
        query: { view: "library", sort: "title", q: "Winter", offset: 0, limit: 30 },
      }),
    );
  Date.now = () => now;
  try {
    const original = await view(false);
    now += 2000;
    await engine.refresh();
    const stale = await view(true);
    assert.equal(stale.freshness, "stale");
    assert.equal(stale.observedAt, original.observedAt);
    await assert.rejects(view(false), /Unconfirmed/);
    now += 1000;
    const recovered = await view(false);
    assert.equal(reads, 3);
    assert.equal(recovered.freshness, "current");
    assert.equal(recovered.revision, original.revision);
    assert.notEqual(recovered.observedAt, stale.observedAt);
  } finally {
    engine.close();
    Date.now = clock;
  }
});

Deno.test("unchanged session checks still fence hints and reject bad descriptors", async () => {
  const { rows } = project(500);
  const initial = rows.map(([d]) => d);
  let raw: unknown[] = initial;
  let hints = 0, reads = 0;
  const db: Source = {
    hint: () => Promise.resolve(++hints === 3 ? "during write" : "stable"),
    inventory<T>() {
      reads++;
      return Promise.resolve(structuredClone(raw) as T[]);
    },
    query<T>() {
      return Promise.resolve(structuredClone(rows) as T[]);
    },
  };
  const previous = (await reconcile(db)).value;
  const result = await reconcile(db, previous, () => 23);
  assert.equal(result.value, previous);
  assert.equal(result.generation, 23);
  assert.equal(reads, 3);
  assert.equal(result.changed.size, 0);
  raw = [...initial.slice(0, -1), [...initial.at(-1)!, "extra"]];
  await assert.rejects(reconcile(db, previous), /Too big/);
  raw = [...initial.slice(0, -1), initial[0]];
  await assert.rejects(reconcile(db, previous), /Duplicate descriptor/);
  raw = initial.slice(0, -1);
  const shortened = (await reconcile(db, previous)).value;
  assert.notEqual(shortened, previous);
  assert.equal(shortened.entries.size, previous.entries.size - 1);
});

Deno.test("exact comparisons are immutable, scoped and connection-local, and malformed matches close the session", async () => {
  const root = Deno.makeTempDirSync({ dir: "/tmp" });
  const exe = new URL("./session.mjs", import.meta.url).pathname;
  const session = new QuerySession(root, 10000, exe);
  try {
    await setup(root, 500);
    const scope = { a: ["b"] };
    publish(root, { comparable: true });
    const first = await session.inventory(scope);
    assert(session.comparable && Object.isFrozen(first) && Object.isFrozen(first[0]));
    assert.equal(first, await session.inventory(scope));
    const different = await session.inventory({ a: ["d"] });
    assert.notEqual(first, different);
    assert.deepEqual(first, different);
    assert.equal(Deno.readTextFileSync(root + "/reads").split("matched").length, 2);
    session.close();
    assert.equal(session.comparable, false);
    for (const broken of ["id", "count", "limited"]) {
      publish(root, { comparable: true, broken });
      const next = await session.inventory(scope);
      assert.notEqual(first, next);
      await assert.rejects(session.inventory(scope), /Incomplete Swamp inventory/);
      assert.equal(session.comparable, false);
    }
  } finally {
    session.close();
    Deno.removeSync(root, { recursive: true });
  }
});

async function frozenHint(size: 500 | 5000, period: number) {
  const root = Deno.makeTempDirSync({ dir: "/tmp" });
  const exe = new URL("./session.mjs", import.meta.url).pathname;
  const session = new QuerySession(root, 10000, exe);
  const clock = Date.now;
  let now = clock();
  const events: string[] = [];
  await setup(root, size);
  publish(root, { comparable: true });
  const engine = catalogEngine({
    renew: true,
    source: session,
    binding: () =>
      Promise.resolve({ installation: "test", generation: "fixture", uid: Deno.uid()! }),
    publish: (kind) => events.push(kind),
    revoke: () => events.push("revoke"),
  });
  const strict = async () =>
    Window.parse(
      await engine.request({
        kind: "window",
        available: false,
        query: { view: "library", sort: "title", q: "Winter", offset: 0, limit: 30 },
      }),
    );
  Date.now = () => now;
  try {
    const initial = await strict();
    assert.equal(engine.pollDelay(true), 200);
    now += 200;
    await engine.tick();
    assert.equal((await strict()).observedAt, initial.observedAt);
    now += period - 250;
    await engine.tick();
    assert.equal((await strict()).observedAt, initial.observedAt);
    assert.equal(engine.pollDelay(true), 50);
    now += 50;
    await engine.tick();
    assert.notEqual((await strict()).observedAt, initial.observedAt);
    assert.deepEqual(events, ["catalog"]);
    publish(root, { comparable: true, single: 5, loseHint: true });
    now += period;
    await engine.tick();
    const updated = await strict();
    assert.notEqual(initial.revision, updated.revision);
    assert.match(updated.items[0].title, /Cut 5/);
    assert.equal(initial.items[0].id, updated.items[0].id);
    assert.deepEqual(events, ["catalog", "revoke", "catalog"]);
    const trace = Deno.readTextFileSync(root + "/reads").split("\n");
    assert.equal(trace.filter((r) => r === "matched").length, 1);
    assert.equal(trace.filter((r) => r === "target 1").length, 2);
    assert.equal(trace.filter((r) => r === "full").length, 1);
    // Repeated late notices carry neither version nor content. Reconcile once.
    await Promise.all(
      Array.from({ length: 10 }, () => engine.request({ kind: "invalidate", reason: "write" })),
    );
    const confirmed = await strict();
    assert.equal(confirmed.revision, updated.revision);
    assert.equal(confirmed.freshness, "current");
    assert.equal(Deno.readTextFileSync(root + "/reads").split("inventory").length - 1, 4);
  } finally {
    engine.close();
    Date.now = clock;
    Deno.removeSync(root, { recursive: true });
  }
}

Deno.test("a missing notice and frozen hint cannot renew a changed catalog or skip the body check", async () => {
  await frozenHint(500, 750);
  await frozenHint(5000, 1000);
});

Deno.test("a bulk delta respects Swamp's 1,000-element CEL limit on both reader paths", async () => {
  const { rows } = project(500);
  for (const paged of [false, true]) {
    let visible: Entry[] = [];
    const reads: number[] = [];
    const db: Source = {
      paged,
      hint: () => Promise.resolve(null),
      inventory: paged ? undefined : <T>() => Promise.resolve(visible.map(([d]) => d) as T[]),
      query<T>(predicate: string, select: string) {
        let batch = visible;
        if (predicate !== scope) {
          const ids = new Set<string>(JSON.parse(predicate.split("id in ")[1]));
          assert.ok(ids.size <= 1000);
          reads.push(ids.size);
          batch = visible.filter(([d]) => ids.has(d[6]));
        }
        return Promise.resolve(
          structuredClone(select === metadata ? batch.map(([d]) => d) : batch) as T[],
        );
      },
    };
    const empty = (await reconcile(db)).value;
    visible = rows;
    const delta = (await reconcile(db, empty)).value;
    assert.deepEqual(reads, paged ? [1000, 890] : [1000, 1000, 890, 890]);
    assert.deepEqual(delta, (await reconcile(db)).value);
  }
});

Deno.test("the paged fast path fences even unchanged, empty and replaced snapshots", async () => {
  const { rows } = project(500);
  let calls = 0, visible: Entry[] = [];
  const db: Source = {
    paged: true,
    hint: () => Promise.resolve(null),
    query<T>(predicate: string, select: string) {
      if (select === metadata) {
        if (++calls === 4) visible = rows.slice(0, 1);
        return Promise.resolve(visible.map(([d]) => d) as T[]);
      }
      return Promise.resolve(
        structuredClone(visible.filter(([d]) => predicate.includes(d[6]))) as T[],
      );
    },
  };
  const empty = (await reconcile(db)).value;
  assert.equal(calls, 2);
  const next = (await reconcile(db, empty)).value;
  assert.equal(next.entries.size, 1);
  assert.equal(calls, 6);
  assert.equal((await reconcile(db, next)).value, next);
  assert.equal(calls, 8);
  visible = structuredClone(rows.slice(0, 2));
  visible[1][0][6] = visible[0][0][6];
  await assert.rejects(reconcile(db, next), /Duplicate descriptor/);
});

Deno.test("a late or duplicate transfer poll cannot roll back evidence for a new subscriber", async () => {
  const { nextSamples } = await import("../../src/owner/protocol.ts");
  const stamp = Date.now() - 1000;
  const sample = (age: number, bytes: number, hash = "a") => ({
    hash: hash.repeat(40),
    bytes,
    total: 100,
    observedAt: new Date(stamp - age).toISOString(),
  });
  const current = nextSamples([], [sample(0, 50)]);
  assert.equal(nextSamples(current, [sample(20, 40)]), current);
  assert.equal(nextSamples(current, [sample(0, 50)]), current);
  assert.throws(() => nextSamples(current, [sample(0, 50), sample(30, 40)]), /Duplicate/);
  assert.throws(() => nextSamples(current, [sample(0, 101)]));
  const mixed = nextSamples(current, [sample(20, 80), sample(0, 10, "b")]);
  assert.deepEqual(mixed, [sample(0, 50), sample(0, 10, "b")]);
  // A newer poll may legitimately report fewer bytes after a recheck.
  assert.deepEqual(nextSamples(mixed, [sample(-1, 40)]), [sample(-1, 40)]);
  assert.deepEqual(nextSamples(mixed, []), []);
  const future = nextSamples([], [sample(-100000, 99)]);
  assert.deepEqual(nextSamples(future, current), current);
});

Deno.test("a moving revision revokes immediately and folds a burst into one new census", async () => {
  const root = Deno.makeTempDirSync({ dir: "/tmp" });
  const exe = new URL("./session.mjs", import.meta.url).pathname;
  const source = new QuerySession(root, 10000, exe);
  const revoked = Promise.withResolvers<void>();
  const events: string[] = [];
  const engine = catalogEngine({
    renew: true,
    source,
    binding: () =>
      Promise.resolve({ installation: "test", generation: "fixture", uid: Deno.uid()! }),
    publish: (kind) => events.push(kind),
    revoke: () => {
      events.push("revoked");
      revoked.resolve();
    },
  });
  const page = async (available = false) =>
    Window.parse(
      await engine.request({
        kind: "window",
        available,
        query: { view: "library", sort: "title", q: "Winter", offset: 0, limit: 30 },
      }),
    );
  try {
    await setup(root, 500);
    publish(root, { comparable: true });
    const original = await page();
    publish(root, { comparable: true, single: 3 });
    const pending = engine.tick();
    await revoked.promise;
    const old = await page(true);
    assert.equal(old.revision, original.revision);
    assert.equal(old.freshness, "stale");
    publish(root, { comparable: true, burst: 4 });
    await pending;
    const next = await page();
    assert.equal(next.freshness, "current");
    assert.match(next.items[0].title, /Cut 4/);
    const reads = Deno.readTextFileSync(root + "/reads").split("\n");
    assert.equal(reads.filter((s) => s === "inventory").length, 2);
    assert.equal(reads.filter((s) => s === "target 250").length, 2);
    assert.deepEqual(events, ["catalog", "revoked", "catalog"]);
  } finally {
    engine.close();
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("a long burst stays stale, retries a fresh inventory and avoids superseded body reads", async () => {
  const root = Deno.makeTempDirSync({ dir: "/tmp" });
  const session = new QuerySession(root, 10000, new URL("./session.mjs", import.meta.url).pathname);
  const revoked = Promise.withResolvers<void>();
  const events: string[] = [];
  let remaining = 0;
  const engine = catalogEngine({
    renew: true,
    source: {
      comparable: true,
      query: session.query.bind(session),
      inventory: session.inventory.bind(session),
      hint() {
        // Keep changing beyond the initial bounded quiet period, including
        // during the first inventory. The next complete reading must win.
        if (remaining) publish(root, { comparable: true, single: 19 - remaining-- });
        return session.hint();
      },
      close: () => session.close(),
    },
    binding: () =>
      Promise.resolve({ installation: "test", generation: "fixture", uid: Deno.uid()! }),
    publish: (kind) => events.push(kind),
    revoke: () => {
      events.push("revoked");
      revoked.resolve();
    },
  });
  const page = async (available = false) =>
    Window.parse(
      await engine.request({
        kind: "window",
        available,
        query: { view: "library", sort: "title", q: "Winter", offset: 0, limit: 30 },
      }),
    );
  try {
    await setup(root, 500);
    publish(root, { comparable: true });
    const original = await page();
    remaining = 18;
    const pending = engine.tick();
    await revoked.promise;
    const old = await page(true);
    assert.equal(old.revision, original.revision);
    assert.equal(old.freshness, "stale");
    await pending;
    const reads = Deno.readTextFileSync(root + "/reads").split("\n");
    const censuses = reads.filter((s) => s === "inventory").length;
    const targets = reads.filter((s) => s === "target 1").length;
    assert.deepEqual({ censuses, targets, remaining }, { censuses: 3, targets: 2, remaining: 0 });
    const next = await page();
    assert.equal(next.freshness, "current");
    assert.match(next.items[0].title, /Cut 18/);
    assert.deepEqual(events, ["catalog", "revoked", "catalog"]);
  } finally {
    engine.close();
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("the untracked session watches one scoped ID but only a fresh inventory can confirm a change", async () => {
  const root = Deno.makeTempDirSync({ dir: "/tmp" });
  const session = new QuerySession(root, 10000, new URL("./session.mjs", import.meta.url).pathname);
  const clock = Date.now;
  let now = clock();
  const events: string[] = [];
  const engine = catalogEngine({
    renew: true,
    sourceNotices: true,
    source: session,
    binding: () =>
      Promise.resolve({ installation: "test", generation: "fixture", uid: Deno.uid()! }),
    publish: (kind) => events.push(kind),
    revoke: () => events.push("revoked"),
  });
  const page = async (available = false) =>
    Window.parse(
      await engine.request({
        kind: "window",
        available,
        query: { view: "library", sort: "title", q: "Winter", offset: 0, limit: 30 },
      }),
    );
  const reads = (what: string) =>
    Deno.readTextFileSync(root + "/reads").split("\n").filter((s) => s === what).length;
  try {
    Date.now = () => now;
    await setup(root, 500);
    publish(root, { untracked: true });
    const installed = await page();
    assert.equal(engine.pollDelay(), 500);
    now += 500;
    await engine.tick();
    assert.equal((await page()).observedAt, installed.observedAt);
    assert.equal(reads("latest"), 1);
    assert.equal(reads("inventory"), 1);
    // Advance the newest record without a notice.
    publish(root, { untracked: true, single: 1, newestFirstMovie: true });
    now += 500;
    await engine.tick();
    const changed = await page();
    assert.match(changed.items[0].title, /Cut 1/);
    assert.notEqual(changed.revision, installed.revision);
    assert.equal(reads("inventory"), 2);
    assert.equal(reads("target 1"), 2);
    assert.deepEqual(events, ["catalog", "revoked", "catalog"]);
    // Change a non-head record. The stable head must not renew the proof.
    publish(root, {
      untracked: true,
      single: 1,
      second: 2,
      newestFirstMovie: true,
    });
    now += 4950;
    await engine.tick();
    assert.equal(engine.pollDelay(), 50);
    assert.equal((await page()).observedAt, changed.observedAt);
    assert.equal(reads("inventory"), 2);
    now += 50;
    await engine.tick();
    const repaired = await page();
    assert.equal(repaired.freshness, "current");
    assert.notEqual(repaired.revision, changed.revision);
    assert.equal(reads("inventory"), 3);
    assert.equal(reads("target 1"), 4);
    assert.deepEqual(events.slice(-2), ["revoked", "catalog"]);
    publish(root, { untracked: true, badHead: true });
    now += 500;
    await engine.tick();
    assert.equal((await page(true)).freshness, "stale");
    await assert.rejects(page());
    assert.equal(reads("inventory"), 3);
  } finally {
    engine.close();
    Date.now = clock;
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("a write while a latest-ID poll is pending still forces a fresh inventory", async () => {
  const { rows } = project(500);
  const pending = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  let inventories = 0;
  const engine = catalogEngine({
    renew: true,
    sourceNotices: true,
    binding: () =>
      Promise.resolve({ installation: "test", generation: "fixture", uid: Deno.uid()! }),
    source: {
      hint: () => Promise.resolve(null),
      inventory<T>() {
        inventories++;
        return Promise.resolve(rows.map(([d]) => d) as T[]);
      },
      async recent<T>(predicate: string, select: string, limit: number) {
        pending.resolve();
        await reply.promise;
        assert.equal(predicate, scope);
        assert.equal(select, "id");
        assert.equal(limit, 1);
        return [rows.at(-1)![0][6]] as T[];
      },
      query<T>() {
        return Promise.resolve(structuredClone(rows) as T[]);
      },
      close() {},
    },
    publish() {},
  });
  try {
    await engine.refresh();
    const tick = engine.tick();
    await pending.promise;
    await engine.request({ kind: "invalidate", reason: "write" });
    reply.resolve();
    await tick;
    assert.equal(inventories, 2);
  } finally {
    engine.close();
  }
});
Deno.test("invalidate or close releases a coalesced read before another probe", async () => {
  const { rows } = project(500);
  for (const closing of [false, true]) {
    const revoked = Promise.withResolvers<void>();
    const events: string[] = [];
    let token = "before";
    let inventories = 0;
    const engine = catalogEngine({
      renew: true,
      binding: () =>
        Promise.resolve({ installation: "test", generation: "fixture", uid: Deno.uid()! }),
      source: {
        comparable: true,
        hint: () => {
          events.push("hint");
          return Promise.resolve(token);
        },
        inventory<T>() {
          inventories++;
          return Promise.resolve(rows.map(([d]) => d) as T[]);
        },
        query<T>() {
          return Promise.resolve(structuredClone(rows) as T[]);
        },
        close() {},
      },
      publish: () => events.push("catalog"),
      revoke() {
        events.push("revoked");
        revoked.resolve();
      },
    });
    try {
      await engine.refresh();
      events.length = 0;
      token = "after";
      const tick = engine.tick();
      await revoked.promise;
      if (closing) engine.close();
      else await engine.request({ kind: "invalidate", reason: "write" });
      await tick;
      assert.equal(inventories, closing ? 1 : 2);
      assert.deepEqual(
        events,
        closing ? ["hint", "revoked"] : ["hint", "revoked", "hint", "hint", "catalog"],
      );
    } finally {
      engine.close();
    }
  }
});

Deno.test("revoke before a delayed target probe and never install a body overtaken during projection", async () => {
  const root = Deno.makeTempDirSync({ dir: "/tmp" });
  const session = new QuerySession(root, 10000, new URL("./session.mjs", import.meta.url).pathname);
  const events: string[] = [];
  let changing = false;
  const engine = catalogEngine({
    renew: true,
    binding: () =>
      Promise.resolve({ installation: "test", generation: "fixture", uid: Deno.uid()! }),
    source: {
      async inventory<T>(models: Record<string, string[]>) {
        const rows = await session.inventory<T>(models);
        if (changing) events.push("new descriptors");
        return rows;
      },
      async query<T>(filter: string, select: string, limit?: number) {
        const data = await session.query<T>(filter, select, limit);
        if (changing && select !== metadata) {
          changing = false;
          events.push("raced");
          publish(root, { single: 2 });
        }
        return data;
      },
      hint() {
        if (events.at(-1) === "revoked") events.push("probe");
        return session.hint();
      },
      close: () => session.close(),
    },
    publish: () => events.push("catalog"),
    revoke: () => events.push("revoked"),
  });
  try {
    await setup(root, 500);
    await engine.refresh();
    changing = true;
    publish(root, { single: 1 });
    await engine.refresh();
    const page = Window.parse(
      await engine.request({
        kind: "window",
        available: false,
        query: { view: "library", sort: "title", q: "Winter", offset: 0, limit: 30 },
      }),
    );
    assert.match(page.items[0].title, /Cut 2/);
    assert.deepEqual(events, [
      "catalog",
      "new descriptors",
      "revoked",
      "probe",
      "raced",
      "catalog",
    ]);
    const trace = Deno.readTextFileSync(root + "/reads").split("\n");
    // The descriptor for the superseded body disappeared before verification.
    assert.equal(trace.filter((s) => s === "target 0").length, 1);
    assert.equal(trace.filter((s) => s === "target 1").length, 3);
  } finally {
    engine.close();
    Deno.removeSync(root, { recursive: true });
  }
});
Deno.test("projection work bounds the original reader without rotating on quiet inventories", async () => {
  const root = Deno.makeTempDirSync({ dir: "/tmp" });
  const db = new QuerySession(root, 10000, new URL("./session.mjs", import.meta.url).pathname);
  const launches = () =>
    Deno.readTextFileSync(root + "/reads").split("\n").filter((s) => s === "launch").length;
  try {
    const seed = await setup(root, 500);
    const names = { a: ["b"] };
    const predicate = "id in " + JSON.stringify(seed.slice(0, 1024).map(([d]) => d[6]));
    for (const comparable of [false, true]) {
      db.close();
      publish(root, { comparable });
      const before = await db.query("true", metadata);
      const base = launches();
      assert.equal(before.length, seed.length);
      // Neither a cold projection nor more than 8,192 quiet descriptors consume the budget.
      for (let i = 0; i < 6; i++) assert.equal((await db.inventory(names)).length, seed.length);
      assert.equal(launches(), base);
      for (let i = 0; i < 4; i++) assert.equal((await db.query(predicate, metadata)).length, 1024);
      assert.equal(launches(), base);
      await db.hint();
      assert.equal(launches(), base);
      db.recycle();
      publish(root, { comparable, single: 6 });
      const next = await db.inventory<unknown[]>(names);
      assert.equal(launches(), base + Number(!comparable));
      assert.notEqual(next[0][6], seed[0][0][6]);
      assert.equal(db.comparable, comparable);
      await db.hint();
      assert.equal(launches(), base + Number(!comparable));
    }
  } finally {
    db.close();
    Deno.removeSync(root, { recursive: true });
  }
});
