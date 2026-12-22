/** Extra race overlay. No shipped method and no live catalog or provider. */
import { strict as assert } from "node:assert";
import { storageFixture } from "./storage_fixture.ts";
import { batch, extension } from "../owner_perf/seed.ts";
import { jsonCommand } from "../../src/swamp.ts";

const { repo, root } = await storageFixture();
const [mode] = Deno.args;
assert(["seed", "burst", "late"].includes(mode));
const permit = root + "/offline-salt";
const model = "movie-catalog";
const type = "hoardarr/movie-catalog";
const file = repo + "/extensions/models/seed_late_movie.ts";
const guard = crypto.randomUUID();
function movie(i: number) {
  const text = i === 4000 && mode !== "seed"
    ? "A Better Salt"
    : i === 4001
    ? "Cold Salt"
    : i === 4002
    ? "Radio Salt"
    : i === 4100
    ? "Snow Line"
    : i === 4399 && mode === "late"
    ? "A Later Salt"
    : "West Station " + i + (mode === "seed" ? "" : " · Edition 2");
  return ["movie", "catalog-movie-" + i, {
    tmdbId: i,
    title: text,
    year: i === 4002 ? 1986 : 2001,
    discoveredAt: "2026-12-18T20:30:00.000Z",
    releaseDate: i === 4002 ? "1986-01-01" : "2001-04-12",
    status: i === 4002 ? "wanted" : "ignored",
    attempts: 0,
    infoHash: null,
    releaseName: null,
    localPath: null,
    remotePath: null,
    bytes: null,
    sha256: null,
    noMatchReason: null,
    completedAt: null,
    transferredAt: null,
    localCleanedAt: null,
    error: null,
  }];
}
if (mode === "seed") {
  const { results } = await jsonCommand<{ results: unknown[] }>([
    "data",
    "query",
    "true",
    "--select",
    "id",
    "--limit",
    "1",
  ], repo);
  assert.equal(results.length, 0);
  await Deno.writeTextFile(permit, repo, { createNew: true, mode: 0o600 });
}
assert.equal(await Deno.readTextFile(permit), repo);
await Deno.writeTextFile(file, extension(type, repo, guard), { createNew: true, mode: 0o600 });
try {
  const rows = mode === "seed"
    ? Array.from({ length: 5000 }, (_, n) => movie(n + 1))
    : mode === "burst"
    ? Array.from({ length: 250 }, (_, n) => movie(3751 + n))
    : [movie(4399)];
  for (let i = 0; i < rows.length; i += 1000) {
    await batch(repo, model, guard, rows.slice(i, i + 1000));
  }
  console.log(JSON.stringify({ mode, rows: rows.length }));
} finally {
  await Deno.remove(file);
}
