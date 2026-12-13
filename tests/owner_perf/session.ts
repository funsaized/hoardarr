import { strict as assert } from "node:assert";
import { QuerySession } from "../../src/query_session.ts";
import { readConfig } from "../../src/config.ts";
import { catalogPredicate, catalogProjection } from "../../deploy/board/service.ts";
const [repo, n = "5"] = Deno.args;
const config = await readConfig(repo + "/hoardarr.yaml");
assert(config.profile === "demo" && !config.guest);
const client = new QuerySession(repo, 600000);
const movie = 'modelName == "movie-catalog" && specName == "movie"';
const metadata = "[ns,modelName,modelType,modelId,specName,name,id,version,createdAt,size]";
const terms = [
  ["launch", "false", "id"],
  ["inventory", 'specName != ""', metadata],
  ["full", catalogPredicate, catalogProjection],
  ["narrow-index", movie, metadata],
  ["one", movie + ' && name in ["catalog-movie-1"]', catalogProjection],
  [
    "batch",
    movie + " && name in " +
    JSON.stringify(Array.from({ length: 250 }, (_, i) => "catalog-movie-" + (i + 1))),
    catalogProjection,
  ],
];
try {
  for (let sample = 0; sample < Number(n); sample++) {
    for (const [kind, predicate, select] of terms) {
      const start = performance.now();
      const rows = await client.query(predicate, select);
      console.log(
        JSON.stringify({ kind, sample, rows: rows.length, ms: performance.now() - start }),
      );
    }
  }
} finally {
  client.close();
}
