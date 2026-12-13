/** Compare the incremental and independent v1 projections on a real demo. */
import { strict as assert } from "node:assert";
import { isDeepStrictEqual } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readConfig } from "../../src/config.ts";
import { QuerySession } from "../../src/query_session.ts";
import { reconcile } from "../../deploy/board/catalog-model.ts";
import { boardLibrary, indexedReads } from "../../deploy/board/catalog-library.ts";
import { checkpoint } from "../../deploy/board/catalog-state.ts";
import { libraryCall } from "../../src/library_api.ts";
import { permittedOperations } from "../../src/library_contract.ts";
import { Automation, ownerView } from "../../src/owner_view.ts";
import { fixtureRules } from "../owner_fixture.ts";
import { briefId, progress, session, transferId } from "./seed.ts";
const [root, repo, dir] = Deno.args;
const config = await readConfig(repo + "/hoardarr.yaml");
assert(config.profile === "demo" && !config.guest);
const from = (file: string) => pathToFileURL(resolve(root, file)).href;
const old: typeof import("../../deploy/board/service.ts") = await import(
  from("deploy/board/service.ts")
);
const roles: typeof import("../../src/library_api.ts") = await import(from("src/library_api.ts"));
const views: typeof import("../../src/owner_view.ts") = await import(from("src/owner_view.ts"));
const db = new QuerySession(repo, 600000);
const eq = (a: unknown, b: unknown) =>
  assert(isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b))));
const principals = ["operator", "board", "pi", "adapter.local", "agent"];
const routes = [
  { view: "today" },
  { view: "library", page: 2 },
  { view: "library", q: "白夜" },
  { view: "library", filter: "all", item: "m-1", receipt: "latest" },
  { view: "library", item: "e-101", season: 1 },
  { view: "library", filter: "followed", kind: "series" },
  { view: "requests" },
  { view: "transfers" },
  { view: "repairs" },
  { view: "decisions" },
  { view: "deliveries" },
  { view: "automation" },
];
const transfers = progress.map((progress, i) => ({
  id: transferId(i + 1),
  session,
  title: "North Quay " + (i + 1),
  state: progress === 100 ? "seeding" : "downloading",
  seed: progress === 100,
  progress,
  bytes: progress * 10000000,
  total: 1e9,
  speed: progress === 100 ? 0 : 310000,
  peers: 4,
}));
try {
  const { value, observed } = await reconcile(db);
  const clean = await reconcile(db, value);
  assert(clean.value === value && clean.changed.size === 0);
  const expected = await old.catalog(repo);
  eq(value.source, expected);
  const read = boardLibrary(value.entries);
  const reading = { revision: "v1", changed: observed, observed, stale: false, refreshing: false };
  const configView = Automation.parse(fixtureRules);
  const all = permittedOperations("operator");
  let denied = 0;
  for (const principal of principals) {
    const frame = { version: 1, op: "capabilities" };
    eq(
      await libraryCall(repo, config, frame, principal),
      await roles.libraryCall(repo, config, frame, principal),
    );
    const allowed = permittedOperations(principal);
    for (const op of all) {
      if (!indexedReads.has(op)) {
        eq(read(op, {}, false), { version: 1, error: "unauthorized", review: "operations" });
      }
      if (!allowed.includes(op)) {
        for (const call of [libraryCall, roles.libraryCall]) {
          await assert.rejects(
            () => call(repo, config, { ...frame, op, input: {} }, principal),
            /Operation unavailable/,
          );
        }
        denied++;
      }
    }
    const owner = principal === "operator" || principal === "board";
    const visible = (source: typeof expected) =>
      owner ? source : { ...source, messages: [], saved: [], briefs: [] };
    const current = visible(value.source), prior = visible(expected);
    for (const route of routes) {
      const args = [transfers, configView, reading, reading, route, owner] as const;
      eq(ownerView(current, ...args), views.ownerView(prior, ...args));
    }
  }
  console.log(JSON.stringify({
    principals: principals.length,
    views: routes.length * principals.length,
    denied,
  }));
  const checks: [string, object][] = [
    ["messages.list", {}],
    ["messages.list", { offset: 40, limit: 21 }],
    ["messages.get", { id: value.source.messages[0].id }],
    ["briefs.list", {}],
    ["briefs.get", { id: briefId }],
    ["briefs.get", { id: briefId, section: "picks" }],
    ["files.get", { subject: "m-1" }],
    ["files.get", { subject: "m-2", verifiedAt: "2020-01-01T12:00:00.000Z" }],
    ["arrivals.get", {}],
  ];
  assert.deepEqual(new Set(checks.map(([op]) => op)), indexedReads);
  for (const [op, input] of checks) {
    const actual = read(op, input, false);
    const wanted = await roles.boardCall(repo, config, { version: 1, op, input });
    eq(actual, wanted);
    assert(!Object.hasOwn(actual!, "error"));
    console.log(JSON.stringify({ op, ok: true }));
  }
  const store = checkpoint(dir + "/restart", {
    installation: session,
    generation: "demo",
    uid: Deno.uid()!,
  });
  await store.write({ value, observed, changed: observed, revision: crypto.randomUUID() });
  const saved = await store.read();
  assert(saved);
  const restored = await reconcile(db, saved.value);
  eq(restored.value.source, expected);
  console.log(JSON.stringify({ rows: expected.rows.length, recovered: true }));
} finally {
  db.close();
}
