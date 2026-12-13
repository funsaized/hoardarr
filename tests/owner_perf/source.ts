/** Cost of each documented Swamp CLI strategy. Emit measurements, never the rows or query. */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { strict as assert } from "node:assert";
import { readConfig } from "../../src/config.ts";
import { queryPages } from "../../src/swamp.ts";

const [root, repo, samples = "1"] = Deno.args;
const config = await readConfig(repo + "/hoardarr.yaml");
assert(config.profile === "demo" && !config.guest);
assert(Object.values(config.providers).every((p) => ["fixture", "local"].includes(p)));
const module = (name: string) => pathToFileURL(resolve(root, name)).href;
const { catalogPredicate, catalogProjection, catalog }:
  typeof import("../../deploy/board/service.ts") = await import(module("deploy/board/service.ts"));
const { catalogIndex }: typeof import("../../src/owner_view.ts") = await import(
  module("src/owner_view.ts")
);
const metadata = "[ns,modelName,modelType,modelId,specName,name,id,version,createdAt,size]";
const movie = 'modelName == "movie-catalog" && specName == "movie"';
const terms = [
  ["launch", "false", "id"],
  ["full", catalogPredicate, catalogProjection],
  ["inventory", 'specName != ""', metadata],
  ["narrow-index", movie, metadata],
  ["narrow", movie, catalogProjection],
  ["one", movie + ' && name in ["catalog-movie-1"]', catalogProjection],
  [
    "batch",
    movie + " && name in " +
    JSON.stringify(Array.from({ length: 250 }, (_, i) => "catalog-movie-" + (i + 1))),
    catalogProjection,
  ],
];
for (let sample = 0; sample < Number(samples); sample++) {
  for (const [kind, predicate, select] of terms) {
    const pages: { childMs: number; decodeMs: number; rows: number; bytes: number }[] = [];
    const start = performance.now();
    const rows = await queryPages(predicate, select, 5000, async (args) => {
      const t = performance.now();
      const result = await new Deno.Command(Deno.env.get("HOARDARR_SWAMP") ?? "swamp", {
        cwd: repo,
        args: [...args, "--json"],
        stderr: "null",
        signal: AbortSignal.timeout(600000),
      }).output();
      const childMs = performance.now() - t;
      if (!result.success) throw Error("Query failed: " + kind);
      const decode = performance.now();
      const page = JSON.parse(new TextDecoder().decode(result.stdout));
      pages.push({
        childMs,
        decodeMs: performance.now() - decode,
        rows: page.results.length,
        bytes: result.stdout.byteLength,
      });
      return page;
    });
    console.log(
      JSON.stringify({ kind, sample, rows: rows.length, ms: performance.now() - start, pages }),
    );
  }
  const start = performance.now();
  const source = await catalog(repo);
  const queryMs = performance.now() - start;
  catalogIndex(source);
  console.log(
    JSON.stringify({
      kind: "end-to-end",
      sample,
      ms: performance.now() - start,
      queryMs,
      rows: source.rows.length,
    }),
  );
}
