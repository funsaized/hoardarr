import { equal, ok, rejects } from "node:assert/strict";
import type { Policy } from "../../src/owner_policy.ts";
import { settings } from "../../src/owner/settings.ts";
import { Automation, ownerView } from "../../src/owner/view.ts";
import { libraryStats, TransferMeter } from "../../src/owner/stats.ts";
import { fixtureRules, synthetic } from "../owner_fixture.ts";

const sample = (at: number, storage = "confirmed"): Policy => ({
  rules: Automation.parse({ ...fixtureRules, storage, checkedAt: new Date(at).toISOString() }),
});

Deno.test("waiting behind a busy writer cannot make a late setting current", async () => {
  let wall = Date.now(), elapsed = 0, checks = 0;
  const next = Promise.withResolvers<Policy>();
  const s = settings(
    () => ++checks === 2 ? next.promise : Promise.resolve(sample(wall)),
    () => wall,
    () => elapsed,
  );
  const first = await s.get();
  elapsed += 6999;
  equal(await s.get(), first);
  equal(checks, 1);
  elapsed++;
  ok(!s.current(first));
  const a = s.get(), b = s.get();
  equal(checks, 2);
  elapsed += 7000;
  next.resolve(sample(wall));
  for (const value of await Promise.all([a, b])) {
    ok(value.rules.stale);
    equal(value.rules.admission, "unknown");
    equal(value.rules.storage, "unconfirmed");
    ok(!s.current(value));
  }
  wall++;
  elapsed += 1000;
  const fresh = await s.get();
  equal(checks, 3);
  ok(s.current(fresh));
  wall--;
  ok(!s.current(fresh));
});

Deno.test("first settings failure has no fallback or authority", async () => {
  const empty = settings(() => Promise.reject(Error("private")));
  await rejects(empty.get(), /Settings unavailable/);
  await rejects(empty.get(), /Settings unavailable/);
  await rejects(settings(() => Promise.resolve(sample(0))).get(), /Settings unavailable/);
});

Deno.test("settings loss keeps possessions unconfirmed, actions closed and Stats dated", async () => {
  let now = Date.now(), checks = 0;
  const s = settings(
    async () => {
      if (++checks === 2) throw Error("offline");
      return sample(now, checks === 1 ? "unconfirmed" : "confirmed");
    },
    () => now,
    () => now,
  );
  const { source, downloads } = synthetic();
  const reading = { observed: now, changed: now, revision: "one", stale: false, refreshing: false };
  const project = (p: Policy) =>
    ownerView(
      source,
      downloads,
      p.rules,
      reading,
      reading,
      { view: "library", item: "m-1" },
      !p.rules.stale,
    );
  const first = project(await s.get());
  equal(first.summary.held, 0);
  now += 7000;
  const failed = project(await s.get());
  equal(failed.rules?.stale, true);
  equal(failed.rules?.admission, "unknown");
  equal(failed.rules?.checkedAt, first.rules?.checkedAt);
  equal(failed.summary.held, 0);
  equal(failed.detail?.work.reason, "volume");
  ok(failed.detail?.work.actions.every((a) => a.disabled));
  const { rules } = await s.get();
  const stats = libraryStats(
    "7d",
    new TransferMeter(),
    source.rows,
    downloads,
    !!rules.stale,
    false,
    now,
    { volumeUnavailable: rules.storage === "unconfirmed" },
  );
  equal(stats.catalogStale, true);
  equal(stats.localCopies, null);
  equal(checks, 2);
  now += 1000;
  const restored = project(await s.get());
  equal(restored.summary.held, 25);
  equal(restored.rules?.admission, "open");
  ok(!restored.rules?.stale);
});

Deno.test("a superseded settings read cannot reopen access or cancel its successor", async () => {
  for (const completeFirst of [false, true]) {
    const now = Date.now();
    const old = Promise.withResolvers<Policy>();
    const active = Promise.withResolvers<Policy>();
    let reads = 0;
    const s = settings(() => ++reads === 1 ? old.promise : active.promise, () => now);
    const a = s.get();
    s.invalidate();
    const b = s.get();
    const paused = sample(now);
    paused.rules.admission = "paused";
    if (completeFirst) active.resolve(paused);
    old.resolve(sample(now));
    await rejects(a, /Settings changed/);
    const c = s.get();
    equal(reads, 2);
    active.resolve(paused);
    equal(await b, paused);
    equal(await c, paused);
    ok(s.current(paused));
    s.invalidate();
    ok(!s.current(paused));
  }
});

import { guard } from "../../src/owner/guard.ts";

Deno.test("a missing mount cannot reopen admission or restore a copy", async () => {
  const policy = sample(Date.now());
  let available = true;
  const read = guard("/fictional", async () => {
    if (!available) throw Error("unmounted");
    return { owner: null, admission: "open", storage: "confirmed" };
  });
  equal((await read(policy)).rules.admission, "open");
  available = false;
  const failed = await read(policy);
  equal(failed.rules.admission, "unknown");
  equal(failed.rules.storage, "unconfirmed");
  ok(failed.rules.stale);
  available = true;
  equal((await read(failed)).rules.admission, "unknown");
  const paused = sample(Date.now(), "unconfirmed");
  paused.rules.admission = "paused";
  equal((await read(paused)).rules.admission, "paused");
  equal((await read(paused)).rules.storage, "unconfirmed");
  equal((await read(policy)).rules.admission, "open");
});

Deno.test("concurrent readers share a native probe and discard a blocked result", async () => {
  const policy = sample(Date.now());
  let checks = 0, elapsed = 10;
  const read = guard(
    "/fictional",
    async () => {
      checks++;
      return { owner: "media", admission: "open", storage: "confirmed" };
    },
    Date.now,
    () => elapsed,
  );
  const a = read(policy), b = read(policy);
  equal(checks, 1);
  elapsed += 2500;
  equal((await a).rules.storage, "unconfirmed");
  equal((await b).rules.owner, null);
  equal((await read(policy)).rules.owner, "media");
  equal(checks, 2);
});
