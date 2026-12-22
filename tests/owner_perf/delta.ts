/** Separate real CLI reader and fan-out writer in the completed disposable fixture. */
import { strict as assert } from "node:assert";
import { isDeepStrictEqual } from "node:util";
import { readConfig } from "../../src/config.ts";
import { jsonCommand } from "../../src/swamp.ts";
import { QuerySession } from "../../src/query_session.ts";
import { catalog } from "../../src/owner/projection.ts";
import { metadata, reconcile, type Snapshot, type Source } from "../../src/owner/catalog-model.ts";
import { batch, extension } from "./seed.ts";

const [repo, size] = Deno.args;
assert(["500", "5000"].includes(size));
if (repo !== "/var/lib/astra-perf-" + size + "/control") {
  const { storageFixture } = await import("../terminal/storage_fixture.ts");
  assert.equal(repo, (await storageFixture()).repo);
}
assert.equal(await Deno.realPath(repo), repo);
const config = await readConfig(repo + "/hoardarr.yaml");
assert(config.profile === "demo" && !config.guest);
assert(Object.values(config.providers).every((p) => ["fixture", "local"].includes(p)));
assert(Object.values(config.paths).every((p) => p.startsWith(repo + "/payload/")));
const token = crypto.randomUUID();
const type = "@funsaized/hoardarr/requests";
const path = repo + "/extensions/models/seed_change.ts";
const reader = new QuerySession(repo, 600000, Deno.args[2]);
let bodies = 0, inventories = 0, hints = 0, snapshot: Snapshot | undefined;
const db: Source = {
  hint() {
    hints++;
    return reader.hint();
  },
  async inventory<T>(models: Record<string, string[]>) {
    inventories++;
    return await reader.inventory<T>(models);
  },
  async query<T>(predicate: string, select: string, limit?: number) {
    const rows = await reader.query<T>(predicate, select, limit);
    if (select !== metadata) bodies += rows.length;
    return rows;
  },
};
async function take(kind: string, wanted?: number) {
  const start = performance.now();
  bodies = inventories = hints = 0;
  const previous = snapshot;
  const result = await reconcile(db, previous);
  const elapsed = performance.now() - start;
  snapshot = result.value;
  if (wanted !== undefined) {
    assert.equal(bodies, wanted);
    assert.equal(previous === snapshot, !wanted);
    if (wanted) assert.deepEqual([...result.changed], ["displayLabel"]);
  }
  console.log(
    JSON.stringify({ kind, ms: elapsed, bodies, inventories, hints, rows: snapshot.entries.size }),
  );
}
function labels(from: number, count: number) {
  return Array.from({ length: count }, (_, i) => {
    const subject = "m-" + (from + i);
    return ["displayLabel", "label-" + subject, { subject, name: "Delta " + token + " " + i }];
  });
}
try {
  await take("rebuild");
  assert(snapshot && snapshot.source.rows.length === Number(size));
  assert(!Array.from(snapshot.entries.values()).some((e) => e[0][4] === "displayLabel"));
  await take("unchanged", 0);
  await Deno.writeTextFile(path, extension(type, repo, token), { createNew: true, mode: 0o600 });
  try {
    const desc = await jsonCommand<{ methods: { name: string }[] }>([
      "behavior",
      "type",
      "describe",
      type,
    ], repo);
    assert(desc.methods.some((m) => m.name === "seedOwnerQualification"));
    for (const [first, count] of [[39, 1], [40, 250]]) {
      const start = performance.now();
      await batch(repo, "requests", token, labels(first, count));
      console.log(JSON.stringify({ kind: "writer", rows: count, ms: performance.now() - start }));
      await take(count === 1 ? "one" : "batch", count);
      await take("unchanged", 0);
    }
  } finally {
    await Deno.remove(path);
  }
  const start = performance.now();
  const expected = await catalog(repo);
  const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
  assert(isDeepStrictEqual(plain(snapshot.source), plain(expected)));
  assert.equal(
    expected.rows.filter((r) =>
      typeof r.title === "string" && r.title.startsWith("Delta " + token + " ")
    ).length,
    251,
  );
  console.log(
    JSON.stringify({
      kind: "agreement",
      rows: expected.rows.length,
      ms: performance.now() - start,
      ok: true,
    }),
  );
} finally {
  reader.close();
}
