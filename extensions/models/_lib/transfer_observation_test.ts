import { deepStrictEqual } from "node:assert";
import { observeTransfer } from "./transfer_observation.ts";

Deno.test("stall time requires fresh continuous byte readings from the same session", () => {
  const policy = { stallMs: 30, maxGapMs: 15 };
  const start = {
    hash: "a".repeat(40),
    observedAt: 1000,
    session: "one",
    active: true,
    networkReady: true,
    metadataReady: true,
    bytes: 1,
    total: 100,
  };
  let prior = observeTransfer(start, undefined, policy);
  const sample = (elapsed: number, overrides: Partial<typeof start> = {}) => {
    prior = observeTransfer(
      { ...start, observedAt: start.observedAt + elapsed, ...overrides },
      prior,
      policy,
    );
    return [prior.decision, prior.idleMs];
  };
  deepStrictEqual(sample(10), ["idle", 10]);
  deepStrictEqual(sample(20), ["idle", 20]);
  deepStrictEqual(sample(20), ["idle", 20]);
  deepStrictEqual(sample(30), ["stall", 30]);
  deepStrictEqual(sample(40, { bytes: 2 }), ["progress", 0]);
  deepStrictEqual(sample(50, { bytes: undefined }), ["uncertain", 0]);
  deepStrictEqual(sample(60), ["baseline", 0]);
  deepStrictEqual(sample(70, { active: false }), ["inactive", 0]);
  deepStrictEqual(sample(80, { networkReady: false }), ["inactive", 0]);
  deepStrictEqual(sample(90, { metadataReady: false }), ["metadata", 0]);
  deepStrictEqual(sample(100), ["baseline", 0]);
  deepStrictEqual(sample(110, { session: "two" }), ["baseline", 0]);
  deepStrictEqual(sample(130, { session: "two" }), ["baseline", 0]);
  deepStrictEqual(sample(140, { session: "two", bytes: 0 }), ["uncertain", 0]);
  deepStrictEqual(prior.events.length, 8);
});

Deno.test("metadata grace excludes gaps and session changes and never authorizes detachment", () => {
  const base = {
    hash: "a".repeat(40),
    observedAt: 100,
    session: "s",
    active: true,
    networkReady: true,
    metadataReady: false,
    bytes: 0,
  };
  const policy = { stallMs: 15, maxGapMs: 10, metadataGraceMs: 20 };
  let sample = observeTransfer(base, undefined, policy);
  for (const time of [110, 120]) {
    sample = observeTransfer({ ...base, observedAt: time }, sample, policy);
  }
  deepStrictEqual([sample.decision, sample.metadataMs, sample.idleMs], ["metadata-timeout", 20, 0]);
  sample = observeTransfer({ ...base, observedAt: 140 }, sample, policy);
  deepStrictEqual([sample.decision, sample.metadataMs], ["metadata", 0]);
  sample = observeTransfer({ ...base, observedAt: 150, session: "restart" }, sample, policy);
  deepStrictEqual(sample.metadataMs, 0);
  sample = observeTransfer(
    { ...base, observedAt: 160, session: "restart", metadataReady: true },
    sample,
    policy,
  );
  deepStrictEqual([sample.decision, sample.idleMs], ["baseline", 0]);
});

Deno.test("reading counts combine consecutive comparable evidence only", () => {
  const policy = { stallMs: 10, maxGapMs: 15 };
  const row = {
    hash: "c".repeat(40),
    session: "one",
    active: true,
    networkReady: true,
    metadataReady: true,
    bytes: 45,
    observedAt: 100,
  };
  let prior = observeTransfer(row, undefined, policy);
  for (const observedAt of [110, 120, 120, 130]) {
    prior = observeTransfer({ ...row, observedAt }, prior, policy);
  }
  deepStrictEqual(prior.events.at(-1), { at: 110, until: 130, decision: "stall", count: 3 });
  prior = observeTransfer({ ...row, observedAt: 160 }, prior, policy);
  prior = observeTransfer({ ...row, observedAt: 161, session: "two" }, prior, policy);
  deepStrictEqual(prior.events.slice(-2).map((r) => r.count), [1, 1]);
  prior = observeTransfer({ ...row, observedAt: 171, hash: "a".repeat(40) }, prior, policy);
  deepStrictEqual(prior.events, [{ at: 171, until: 171, decision: "baseline", count: 1 }]);
});

Deno.test("native admission requires one session and comparable counters before growth", () => {
  const base = {
    hash: "a".repeat(40),
    observedAt: 200,
    networkReady: true,
    active: true,
    metadataReady: true,
    bytes: 100,
    total: 200,
    session: "s",
    native: { status: "downloading" as const },
  };
  const policy = { maxGapMs: 15, stallMs: 20 };
  const pending = observeTransfer(
    {
      ...base,
      active: false,
      networkReady: false,
      observedAt: 100,
      native: { status: "paused", recovery: "pending", block: "vpn" },
    },
    undefined,
    policy,
  );
  const first = observeTransfer(base, pending, policy);
  deepStrictEqual(first.recovery?.state, "admitted");
  const next = { ...base, bytes: 120, observedAt: 204 };
  const growth = observeTransfer(next, first, policy);
  deepStrictEqual([
    growth.recovery?.state,
    growth.decision,
    growth.recovery?.elapsed,
    growth.recovery?.from,
  ], ["admitted", "progress", 4, 100]);
  for (
    const change of [
      { metadataReady: false },
      { networkReady: false },
      { bytes: 201 },
      { bytes: undefined },
      { total: 300 },
      { observedAt: 300 },
      { bytes: 10 },
      { session: "changed" },
    ]
  ) {
    const value = observeTransfer({ ...next, ...change }, first, policy);
    deepStrictEqual([value.recovery?.elapsed, value.idleMs, value.decision === "progress"], [
      undefined,
      0,
      false,
    ]);
  }
  deepStrictEqual(
    observeTransfer({ ...next, native: undefined }, first, policy).recovery,
    undefined,
  );
  deepStrictEqual(
    observeTransfer({ ...next, session: "changed" }, first, policy).recovery?.state,
    "unknown",
  );
});
