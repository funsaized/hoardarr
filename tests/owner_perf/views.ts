/** Measure the exact projection in the selected source tree. Run in a fresh process per pair. */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { strict as assert } from "node:assert";
import { fixtureRules, synthetic } from "../owner_fixture.ts";

const [root, output, size = "25000", kind = "shelf", n = "100", load = "steady"] = Deno.args;
const { Automation, catalogIndex, ownerView }: typeof import("../../src/owner_view.ts") =
  await import(pathToFileURL(resolve(root, "src/owner_view.ts")).href);
const count = Number(size), samples = Number(n);
assert(["steady", "changing", "concurrent"].includes(load));
assert(["shelf", "stock"].includes(kind));
const { source, downloads } = synthetic(count);
if (kind === "shelf") {
  source.rows.forEach((r, i) => {
    if ("archived" in r && i % 4) {
      r.archived = false;
      r.removedAt = null;
      for (const delivery of r.deliveries) delivery.removedAt = null;
    }
  });
}
const rules = Automation.parse(fixtureRules);
const reading = (revision: string) => ({
  observed: Date.now(),
  revision,
  stale: false,
  changed: null,
  refreshing: false,
});
const library = reading("C"), live = reading("L");
const queries = {
  today: () => ({}),
  library: () => ({ view: "library" }),
  search: () => ({ view: "library", filter: "all", q: "Archive" }),
  transfers: () => ({ view: "transfers" }),
  detail: () => ({ view: "library", item: "m-30" }),
  term: (i: number) => ({ view: "library", filter: "all", q: "Archive " + (30 + i) }),
  selection: (i: number) => ({ view: "library", item: "m-" + (30 + i) }),
};
const clock = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
const producer = load === "concurrent"
  ? new Worker(new URL("./transfer-worker.ts", import.meta.url).href, { type: "module" })
  : null;
if (producer) {
  assert.ok(downloads.length);
  await new Promise<void>((resolve, reject) => {
    producer.onerror = reject;
    producer.onmessage = () => resolve();
    producer.postMessage(clock);
  });
}
const start = performance.now();
catalogIndex(source);
const validationMs = performance.now() - start;
const series: Record<string, number[]> = {};
const sizes: Record<string, number> = {};
const warmups = 4;
let buildMs = 0;
let change = 0;
const overlaps: Record<string, number> = {};
for (let i = 0; i < samples + warmups; i++) {
  for (const [label, make] of Object.entries(queries)) {
    if (load !== "steady" && downloads.length) {
      // Capture one coherent transfer revision. Wait for fresh input outside
      // the measured span, even when the reader outruns the producer.
      if (producer) {
        assert.notEqual(Atomics.wait(clock, 0, change, 1000), "timed-out");
        change = Atomics.load(clock, 0);
      } else change++;
      const transfer = downloads[0];
      transfer.progress = 1 + (change % 98);
      transfer.bytes = transfer.progress * 10000000;
      live.revision = "sample-" + change;
      live.observed = Date.now();
    }
    const q = make(i);
    const before = Atomics.load(clock, 0);
    const t = performance.now();
    const value = ownerView(source, downloads, rules, library, live, q);
    const encoded = JSON.stringify(value);
    const elapsed = performance.now() - t;
    if (producer && i >= warmups && Atomics.load(clock, 0) > before) {
      overlaps[label] = (overlaps[label] ?? 0) + 1;
    }
    if (i === 0 && label === "today") buildMs = performance.now() - start;
    assert.equal(value.summary.titles, count ? count + 4 : 0);
    assert.equal(value.summary.decisions, count ? 1 : 0);
    assert.ok(value.items.length <= 30);
    if (load !== "steady" && downloads.length && ["today", "transfers"].includes(label)) {
      assert.equal(
        value.items.find((item) => item.id === "e-101")?.progress,
        downloads[0].progress,
      );
    }
    if ("item" in q && count >= 30 + i) assert.equal(value.detail?.row.id, q.item);
    if (label === "search") assert.equal(value.total, Math.max(0, count - 25));
    if (i >= warmups) (series[label] ??= []).push(elapsed);
    sizes[label] = Math.max(sizes[label] ?? 0, new TextEncoder().encode(encoded).length);
  }
}
if (producer) {
  producer.terminate();
  for (const label of Object.keys(queries)) {
    assert.ok(overlaps[label] > 0, "No concurrent observation during " + label);
  }
}
let failed = false;
for (const [label, values] of Object.entries(series)) {
  const limit = ["today", "transfers"].includes(label) ? 10 : 25;
  const p95 = values.toSorted((a, b) => a - b)[Math.ceil(samples * .95) - 1];
  console.log(count, kind, label, p95.toFixed(3), p95 <= limit ? "PASS" : "FAIL");
  if (count === 25000 && p95 > limit) failed = true;
}
await Deno.writeTextFile(
  output,
  JSON.stringify({
    version: 1,
    count,
    kind,
    samples,
    load,
    change,
    overlaps,
    warmups,
    validationMs,
    buildMs,
    series,
    sizes,
    runtime: Deno.version,
    memory: Deno.memoryUsage(),
  }),
  { createNew: true, mode: 0o600 },
);
if (failed) Deno.exit(1);
