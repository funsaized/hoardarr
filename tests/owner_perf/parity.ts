/** Frozen Astra is the oracle. This comparison includes every field and action in wire order. */
import { strict as assert } from "node:assert";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fixtureRules, synthetic } from "../owner_fixture.ts";
import { Automation, ownerView, withOwnerSummary } from "../../src/owner_view.ts";
import { permittedOperations } from "../../src/library_contract.ts";
import { catalog } from "../../deploy/board/service.ts";
import { readConfig } from "../../src/config.ts";
import { savedTransfers } from "../../src/owner_snapshot.ts";

const [root, repo] = Deno.args;
const from = (file: string) => pathToFileURL(resolve(root, file)).href;
const old: typeof import("../../src/owner_view.ts") = await import(from("src/owner_view.ts"));
const ops: typeof import("../../src/library_contract.ts") = await import(
  from("src/library_contract.ts")
);
const agent: typeof import("../../src/owner_snapshot.ts") = await import(
  from("src/owner_snapshot.ts")
);
const at = Date.now();
let checks = 0;
for (const role of ["operator", "board", "pi", "adapter.local", "agent", "adapter", "unknown"]) {
  assert.deepEqual(permittedOperations(role), ops.permittedOperations(role));
  checks++;
}
for (const gap of [99, 101]) {
  const capturedAt = new Date(at - 100).toISOString();
  const source = {
    capturedAt,
    telemetrySession: crypto.randomUUID(),
    torrents: [{
      status: "downloading",
      infoHash: "a".repeat(40),
      downloadedBytes: 12,
      totalBytes: 15,
    }],
  };
  assert.deepEqual(savedTransfers(source, gap, at), agent.savedTransfers(source, gap, at));
  checks++;
}
const variants = [synthetic(0), synthetic(181)];
const inputs: unknown[] = [];
for (
  const view of [
    "today",
    "library",
    "requests",
    "transfers",
    "repairs",
    "decisions",
    "deliveries",
    "automation",
  ]
) {
  for (const item of [undefined, "m-1", "m-31", "e-101", "s-1", "unknown"]) {
    inputs.push({ view, item, receipt: "latest" }, {
      view,
      item,
      page: 3,
      detailPage: 3,
      season: 1,
      q: "Ｓ０１",
    });
  }
}
for (const filter of ["shelf", "wanted", "archived", "followed", "checks", "saved", "all"]) {
  for (const sort of ["title", "title-desc", "release", "delivery"]) {
    for (const [i, q] of ["", "白夜", "archive", "Ｓ０１Ｅ０２", "nonsense", ""].entries()) {
      inputs.push({
        view: "library",
        sort,
        q,
        filter,
        kind: ["all", "movie", "all", "episode", "series", "all"][i],
        page: [1, 2, 3, 1, 1, 49999][i],
      });
    }
  }
}
const reading = { revision: "fixed", changed: at, observed: at, stale: false, refreshing: false };
const rules = Automation.parse(fixtureRules);
function compare(source: object, downloads: unknown, queries: unknown[]) {
  for (const [i, input] of queries.entries()) {
    for (
      const [n, config] of [rules, null, { ...rules, storage: "unconfirmed" as const }, {
        ...rules,
        refreshing: true,
      }].entries()
    ) {
      const policy = n === 1 ? { ...reading, stale: true } : reading;
      const live = n === 3 ? { ...reading, stale: true } : reading;
      const args = [source, downloads, config, policy, live, input, i % 2 === 0] as const;
      assert.deepEqual(
        JSON.parse(JSON.stringify(ownerView(...args))),
        JSON.parse(JSON.stringify(old.ownerView(...args))),
      );
      checks++;
    }
  }
}
for (const v of variants) compare(v.source, v.downloads, inputs);
const mixed = synthetic(75);
const torrents = [...mixed.downloads, { ...mixed.downloads[0], id: "b".repeat(40) }];
Object.assign(mixed.source.rows[0], { hash: torrents[0].id });
Object.assign(mixed.source.rows[2], {
  hash: torrents[2].id,
  releaseSwitch: {
    phase: "adding",
    oldHash: torrents[2].id,
    newHash: torrents[4].id,
    attemptId: crypto.randomUUID(),
    rank: 2,
    updatedAt: new Date(at).toISOString(),
    bytes: 0,
    createdAt: new Date(at).toISOString(),
  },
});
compare(mixed.source, torrents, inputs.slice(0, 96));

// Exercise the actual incremental branch as well as rebuilding each fixture.
// Hold on to every published generation, then read them in reverse order to
// detect a later acknowledgement or inbox change leaking into an older view.
const sample = synthetic(94);
const inbox = Array.from({ length: 34 }, (_, i) => ({
  id: "message-" + i,
  createdAt: new Date(at - i * 1000).toISOString(),
  waiting: i % 3 === 0,
  actor: "board",
  question: "Question " + i,
  subject: i % 4 ? "m-1" : "e-101",
}));
const first = {
  ...sample.source,
  messages: inbox,
  marks: [] as string[],
  arrivals: { seen: [] as string[], through: null as string | null },
};
const chain = [first];
const routes = [
  {},
  { view: "decisions" },
  { view: "library", item: "m-1", receipt: "latest" },
  { view: "library", item: "e-101" },
  { view: "deliveries", page: 2 },
  { view: "transfers" },
];
for (let i = 0; i < 12; i++) {
  const current = chain[i];
  const live = sample.downloads.map((t, j) => ({
    ...t,
    progress: j ? t.progress : 76 + i,
    peers: i % 4,
  }));
  compare(current, live, routes);
  chain.push(withOwnerSummary(current, {
    messages: i % 2 ? inbox.slice(i) : [],
    marks: first.receipts.slice(0, i + 1),
    arrivals: {
      through: i % 3 ? new Date(at - (10 + i) * 3600000).toISOString() : null,
      seen: first.receipts.slice(16, 16 + i),
    },
    remaining: 12 - i,
  }));
}
for (const generation of chain.reverse()) compare(generation, sample.downloads, routes);
if (repo) {
  const config = await readConfig(repo + "/hoardarr.yaml");
  assert(config.profile === "demo" && !config.guest);
  const source = await catalog(repo);
  const { catalog: original }: typeof import("../../deploy/board/service.ts") = await import(
    from("deploy/board/service.ts")
  );
  assert.deepEqual(source, await original(repo));
  compare(source, synthetic(1).downloads, inputs.filter((_, i) => i % 6 === 0));
}
console.log(JSON.stringify({ checks }));
