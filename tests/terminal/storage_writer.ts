// Runs only in the harness. Source changes go through guarded Swamp behavior batches.
import { strict as assert } from "node:assert";
import { batch, extension, records } from "../owner_perf/seed.ts";
import { catalog } from "../../src/owner/projection.ts";
import { storageFixture } from "./storage_fixture.ts";
import { compareReaders } from "./compare_readers.ts";

const { root, repo } = await storageFixture();
const size = Number(Deno.args[0]);
assert([500, 5000].includes(size));
const compare = () => compareReaders(repo, size, () => catalog(repo), Deno.args[1], Deno.args[2]);
const result = await compare();
const id = crypto.randomUUID(), guard = crypto.randomUUID();
await Deno.writeTextFile(root + "/identity", id, { createNew: true, mode: 0o600 });
const path = repo + "/extensions/models/seed_movie_catalog.ts";
const stamp = root + "/written";
await Deno.writeTextFile(path, extension("hoardarr/movie-catalog", repo, guard, stamp), {
  createNew: true,
  mode: 0o600,
});
try {
  console.log(JSON.stringify(result));
  let pending = "";
  let wrote = false;
  for await (const part of Deno.stdin.readable.pipeThrough(new TextDecoderStream())) {
    const lines = (pending + part).split("\n");
    pending = lines.pop()!;
    for (const line of lines) {
      const { single, burst } = JSON.parse(line);
      const n = single ?? burst;
      assert(Number.isSafeInteger(n) && n > 0 && Boolean(single) !== Boolean(burst));
      const changes = [];
      for (const [spec, name, body] of records("movie-catalog", size, 1797629400000, "")) {
        const row = body as { title: string };
        changes.push([spec, name, { ...row, title: row.title + " · Cut " + n }]);
        if (changes.length === (single ? 1 : 250)) break;
      }
      // The visible sentinel (movie 1) must be the last write of the batch.
      await batch(repo, "movie-catalog", guard, changes.reverse());
      wrote = true;
      const written = Number(await Deno.readTextFile(stamp));
      assert(Number.isSafeInteger(written) && written > 0);
      await Deno.remove(stamp);
      console.log(JSON.stringify({ written }));
    }
  }
  if (wrote) console.log(JSON.stringify(await compare()));
} finally {
  await Deno.remove(path);
}
