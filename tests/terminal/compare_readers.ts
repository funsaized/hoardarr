// Compare the complete catalog and versioned resource inventory. Never log record bodies.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readConfig } from "../../src/config.ts";
import { QuerySession } from "../../src/query_session.ts";
import { type Descriptor, metadata, reconcile, scope } from "../../src/owner/catalog-model.ts";
import { pagedSource } from "../../src/owner/paged-source.ts";
import { catalog } from "../../src/owner/projection.ts";

const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

export async function compareReaders(
  repo: string,
  size: number,
  independent: () => ReturnType<typeof catalog>,
  official?: string,
  companion?: string,
) {
  const session = new QuerySession(repo, 60000, companion);
  const external = !!(official && Deno.env.get("SWAMP_CONTROL_PLANE_DIR"));
  // The independent CLI oracle opens thousands of 9p bodies serially.
  // Give the export the same I/O budget as catalog(). Neither timeout is
  // available to the shared service or its freshness calculations.
  const paged = pagedSource(repo, official, external ? 600000 : undefined);
  try {
    const start = performance.now();
    const a = (await reconcile(session)).value;
    const sessionMs = performance.now() - start;
    const next = performance.now();
    const b = (await reconcile(paged)).value;
    const pagedMs = performance.now() - next;
    const directStart = performance.now();
    const direct = await independent();
    const directMs = performance.now() - directStart;
    const census = await paged.query<Descriptor>(scope, metadata);
    assert.equal(census.length, size === 500 ? 1890 : 13322);
    assert.equal(new Set(census.map((d) => d[6])).size, census.length);
    assert(
      isDeepStrictEqual([...a.entries.values()].map(([d]) => d), census),
      "Session descriptor mismatch",
    );
    assert(
      isDeepStrictEqual([...a.entries], [...b.entries]),
      "Paged descriptor or projection mismatch",
    );
    assert(isDeepStrictEqual(plain(a.source), plain(direct)), "Direct catalog mismatch");
    assert.equal(a.source.rows.length, size);
    assert.equal((await reconcile(paged, b)).value, b);
    return {
      size,
      resources: census.length,
      sessionMs,
      pagedMs,
      directMs,
      oracle: external ? "9p direct export" : "paged",
      descriptorsSha256: digest(census),
      projectionSha256: digest(plain(direct)),
      entriesSha256: digest([...b.entries]),
    };
  } finally {
    session.close();
    paged.close();
  }
}

// Only for a separately authorized, already seeded, offline Astra qualification guest.
// Accept no user-provided repository or executable. Never bootstrap or import a login.
if (import.meta.main) {
  const size = Number(Deno.args[1]);
  assert(Deno.args[0] === "--offline-demo" && [500, 5000].includes(size));
  const repo = "/var/lib/astra-perf-" + size + "/control";
  assert.equal(Deno.realPathSync(repo), repo);
  assert.equal(Deno.env.get("HOARDARR_SWAMP"), "/usr/local/bin/swamp");
  assert(!Deno.env.get("SWAMP_REPO_DIR"));
  const config = await readConfig(repo + "/hoardarr.yaml");
  assert(config.profile === "demo" && !config.guest);
  assert(Object.values(config.providers).every((p) => ["fixture", "local"].includes(p)));
  assert(Object.values(config.paths).every((p) => p.startsWith(repo + "/payload/")));
  console.log(JSON.stringify(await compareReaders(repo, size, () => catalog(repo))));
}
