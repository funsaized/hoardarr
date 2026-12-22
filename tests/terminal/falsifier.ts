import { strict as assert } from "node:assert";
import { catalogClient } from "../../src/owner/catalog-client.ts";
import { publish, setup, start } from "./fixture.ts";
import { digest } from "../../extensions/models/_lib/briefs.ts";
import type { OwnerView } from "../../src/owner_view.ts";
const root = Deno.makeTempDirSync({ dir: "/tmp" }), draw = Deno.stdout.isTerminal();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
try {
  const seed = await setup(root, 5000);
  const key = crypto.randomUUID(), id = "r-" + digest([key]);
  const example = seed.find(([[, , , , spec], row]) =>
    spec === "request" && row.data.intent.media.tmdbId === 37
  )!;
  const choose = (k: string, revision: number) => {
    const prior = JSON.parse(Deno.readTextFileSync(root + "/overlay"));
    if (prior.key === k) return prior.decision;
    if ((prior.revision ?? 1) !== revision) throw Error("stale");
    const decision = structuredClone(example);
    decision[0][5] = "request-" + id;
    decision[0][6] = crypto.randomUUID();
    decision[1].data.id = id;
    publish(root, { burst: 1, revision: revision + 1, key: k, decision });
    return decision;
  };
  let controller = new AbortController(), notifications = 0, stalled = false;
  const seen = [0, 0];
  const connect = () =>
    catalogClient(start(root), () => {
      notifications++;
      seen[0]++;
      if (!stalled) seen[1]++;
    }, controller.signal);
  let t = performance.now(), reader = connect();
  const read = async (q = "") => {
    const v = await reader.request({
      kind: "owner",
      rules: null,
      live: {
        revision: "demo",
        stale: true,
        refreshing: false,
        observed: Date.now(),
        changed: Date.now(),
        source: "live",
      },
      commands: [],
      downloads: [],
      available: false,
      input: { view: "library", filter: "all", q, item: "m-37" },
    }) as ReturnType<typeof OwnerView.parse>;
    assert(!v.catalog.stale && !v.catalog.refreshing);
    if (draw) console.log(v.items.map((c) => c.title).join(" | "));
    return v;
  };
  const [a, b] = await Promise.all([read(), read("Archive")]);
  assert.equal(a.catalog.revision, b.catalog.revision);
  const cold = performance.now() - t;
  await wait(600);
  const reads = () => Deno.readTextFileSync(root + "/reads").trim().split("\n");
  const before = reads().filter((s) => s === "inventory").length;
  stalled = true;
  const times = [];
  for (let i = 0; i < 100; i++) {
    const t = performance.now();
    await read("Archive " + (i + 1));
    times.push(performance.now() - t);
  }
  assert.equal(reads().filter((s) => s === "inventory").length, before);
  t = performance.now();
  choose(key, 1); // deliberately lose the reply
  assert.throws(() => choose(crypto.randomUUID(), 1), /stale/);
  while (seen[0] === seen[1] && performance.now() - t < 4000) await wait(10);
  const after = await read("Cut 1");
  assert.equal(after.total, 250);
  assert.notEqual(a.catalog.revision, after.catalog.revision);
  const lag = performance.now() - t;
  controller.abort();
  t = performance.now();
  stalled = false;
  controller = new AbortController();
  reader = connect();
  const restored = await read("Cut 1");
  const strict = performance.now() - t;
  controller.abort();
  const state = JSON.parse(Deno.readTextFileSync(root + "/overlay"));
  assert.equal(state.revision, 2);
  assert.deepEqual(choose(key, 1), state.decision);
  assert.equal(restored.total, 250);
  assert.equal(restored.detail?.intents.filter((intent) => intent.id === id).length, 1);
  assert.equal([...seed, state.decision].filter(([, b]) => b.data?.id === id).length, 1);
  console.error(
    JSON.stringify({
      draw,
      cold,
      lag,
      strict,
      notifications,
      seen,
      search95: times.sort((a, b) => a - b)[94],
      reads: reads(),
    }),
  );
  assert(cold < 13000 && lag < 3000 && strict < 3000);
} finally {
  Deno.removeSync(root, { recursive: true });
}
