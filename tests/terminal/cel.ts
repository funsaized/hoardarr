// Pure CEL evaluation over synthetic inputs. Match Swamp 363a1dad createQueryEnvironment().
import { Environment } from "npm:@marcbachmann/cel-js@7.6.1";
import { strict as assert } from "node:assert";
import { records } from "../owner_perf/seed.ts";
import { type Entry, fields, scope } from "../../src/owner/catalog-model.ts";
import { catalogPredicate, catalogProjection } from "../../src/owner/projection.ts";

const epoch = Date.parse("2026-12-18T21:30:00Z");
const env = new Environment({ unlistedVariablesAreDyn: true, homogeneousAggregateLiterals: false });
const include = env.parse(scope);
const select = env.parse(fields);
const direct = env.parse(catalogPredicate);
const projection = env.parse(catalogProjection);
const wire = (v: unknown) =>
  JSON.parse(JSON.stringify(v, (_, x) => typeof x === "bigint" ? Number(x) : x));

export function project(size: number, compare = false) {
  assert([500, 5000].includes(size));
  const rows: Entry[] = [], plain = [];
  let total = 0;
  for (
    const modelName of [
      "movie-catalog",
      "episode-catalog",
      "pipeline",
      "artwork",
      "requests",
    ] as const
  ) {
    const modelId = crypto.randomUUID();
    for (const [specName, name, attributes] of records(modelName, size, epoch, "AA==")) {
      const input = {
        ns: "",
        modelName,
        modelType: modelName,
        modelId,
        specName,
        name,
        attributes,
        id: crypto.randomUUID(),
        version: 1,
        createdAt: new Date(epoch + total++).toISOString(),
        size: new TextEncoder().encode(JSON.stringify(attributes)).length,
      };
      if (include(input)) rows.push(wire(select(input)));
      if (compare && direct(input)) plain.push(wire(projection(input)));
    }
  }
  assert.equal(total, size === 500 ? 1891 : 13323);
  assert.equal(rows.length, total - 1);
  return { rows, plain };
}
if (import.meta.main) {
  for (const size of [500, 5000]) {
    const t = performance.now();
    const { rows, plain } = project(size, true);
    assert.deepEqual(rows.map((x) => x[1]), plain);
    console.log({ size, rows: rows.length, ms: performance.now() - t });
  }
}
