/** Reproduction on the pre-overhaul service. One invalidation inside the query loses its work. */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { strict as assert } from "node:assert";
const { cache }: typeof import("../../deploy/board/service.ts") = await import(
  pathToFileURL(resolve(Deno.args[0], "deploy/board/service.ts")).href
);
const blocked = Promise.withResolvers<number>();
const second = Promise.withResolvers<number>();
let calls = 0;
const reader = cache(
  async () => ++calls === 1 ? await blocked.promise : await second.promise,
  () => 20000,
);
const first = reader();
await Promise.resolve();
assert.equal(calls, 1);
reader.invalidate();
blocked.resolve(1);
const during = await first;
second.resolve(2);
const after = await reader();
assert.equal(calls, 2);
assert(during.stale && after.rows === 2 && !after.stale);
console.log(JSON.stringify({ calls, discarded: 1, stale: during.stale }));
