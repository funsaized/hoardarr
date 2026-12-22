/** Independent ordinary Swamp CLI projection, never a checkpoint or a session.
 * The private test process receives wire views on stdin. Report only counts.
 */
import { isDeepStrictEqual } from "node:util";
import { strict as assert } from "node:assert";
import { catalog, transfers } from "../../src/owner/projection.ts";
import { ownerView } from "../../src/owner_view.ts";
import { automationReading } from "../../src/automation_reading.ts";
import { readConfig } from "../../src/config.ts";
import { progress, session, transferId } from "./seed.ts";
const [repo, n] = Deno.args;
const config = await readConfig(repo + "/hoardarr.yaml");
assert(config.profile === "demo" && !config.guest);
const requests: { input: unknown; view: ReturnType<typeof ownerView> }[] = await new Response(
  Deno.stdin.readable,
).json();
const raw = progress.map((progress, i) => ({
  id: transferId(i + 1),
  name: "North Quay " + (i + 1),
  peers: 4,
  uploaded: 1000,
  progress,
  speed: progress === 100 ? 0 : 310000,
  status: progress === 100 ? "seeding" : "downloading",
  totalBytes: 1000000000,
  downloadedBytes: progress * 10000000,
}));
const readings = transfers(
  raw.filter((r) => r.progress !== 100),
  raw.filter((r) => r.progress === 100),
  [],
  undefined,
  session,
);
const start = performance.now();
const independent = await catalog(repo);
const elapsed = performance.now() - start;
const policy = await automationReading(repo, config);
const equal = (a: unknown, b: unknown) =>
  isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
const mismatches = [];
const changes = new Set<string>();
for (const [index, { view: v, input }] of requests.entries()) {
  assert(v.summary.titles === Number(n) && v.rules && !v.rules.stale && !v.rules.refreshing);
  assert(v.live && !v.live.stale && !v.catalog.stale && !v.catalog.refreshing);
  const oracle = ownerView(independent, readings, v.rules, v.catalog, v.live, input);
  if (!equal(oracle, v)) {
    const fields = Object.keys(oracle) as (keyof typeof oracle)[];
    mismatches.push({
      index,
      sections: fields.filter((k) => !equal(oracle[k] ?? null, v[k] ?? null)),
    });
  }
  changes.add(v.catalog.revision!);
}
assert(changes.size === 1);
const rulesMatch = equal(requests[0].view.rules?.weekly ?? null, policy.weekly ?? null);
console.log(
  JSON.stringify({
    size: Number(n),
    rows: independent.rows.length,
    views: requests.length,
    ms: elapsed,
    rulesMatch,
    mismatches,
    ok: !mismatches.length && rulesMatch,
  }),
);
