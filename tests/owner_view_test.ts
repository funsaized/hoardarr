import { deepStrictEqual, ok, throws } from "node:assert/strict";
import {
  artworkIndex,
  Automation,
  explain,
  OwnerQuery,
  OwnerView,
  ownerView,
  upcomingBriefs,
} from "../src/owner_view.ts";
import { fixtureRules, synthetic } from "./owner_fixture.ts";
import { permittedOperations, Request as Envelope } from "../src/library_contract.ts";
import { boardCall, libraryCall } from "../src/library_api.ts";
import { defaultConfig } from "../src/config.ts";
import { rejects } from "./helpers.ts";
import {
  BriefSettings,
  friday,
  nextFriday,
  previewBrief,
  rank,
  Sighting,
} from "../extensions/models/_lib/briefs.ts";
import { authorized, drafts, named } from "../extensions/models/_lib/owner_intent.ts";
import { ResolutionSchema } from "../extensions/models/_lib/requests.ts";
const reading = {
  observed: Date.now(),
  changed: Date.now() - 11 * 3600000,
  revision: "one",
  stale: false,
  refreshing: false,
};
const rules = Automation.parse(fixtureRules);

Deno.test("one indexed catalog keeps live progress, roles and check status local to each reply", () => {
  const { source, downloads } = synthetic(500);
  const input = { view: "library", item: "e-102" };
  const first = ownerView(source, downloads, rules, reading, reading, input);
  const original = structuredClone(first);
  ok(first.detail?.work.actions.some((action) => !action.disabled));
  const changed = downloads.map((t) => ({ ...t, progress: 22 }));
  const limited = ownerView(source, changed, rules, reading, reading, input, false);
  ok(limited.detail?.work.actions.length);
  ok(limited.detail.work.actions.every((action) => action.disabled));
  const checking = ownerView(
    source,
    changed,
    rules,
    { ...reading, refreshing: true },
    reading,
    input,
  );
  ok(checking.detail?.work.actions.every((action) => action.disabled));
  const flow = ownerView(source, changed, rules, reading, reading, { view: "transfers" });
  ok(flow.items.some((t) => t.progress === 22));
  deepStrictEqual(first, original);
  deepStrictEqual(ownerView(source, downloads, rules, reading, reading, input), original);
});

Deno.test("Today stays bounded for a large archive and never treats removal or missing telemetry as new delivery", () => {
  const { source, downloads } = synthetic(5000);
  const read = (query: unknown) => ownerView(source, downloads, rules, reading, reading, query);
  const home = read({});
  deepStrictEqual(home.summary, {
    decisions: 1,
    waiting: 3,
    verifying: 1,
    moving: 0,
    transfers: 4,
    unread: 25,
    titles: 5004,
    held: 25,
  });
  ok(
    home.items.length <= 6 && home.arrivals.length === 8 &&
      home.decisions[0].title === "The Glass Orchard",
  );
  ok(JSON.stringify(home).length < 16000);
  ok(home.catalog.changed! < home.catalog.observed!);
  const shelf = read({ view: "library" });
  ok(shelf.items.every((c) => c.phase === "held") && shelf.total === 25);
  const filtered = read({ view: "library", q: "Archive" });
  ok(filtered.total === 0 && filtered.counts.archived === 4975);
  const other = read({ view: "library", filter: "archived", q: "Archive", page: 3 });
  ok(other.items.length === 30 && other.page === 3);
  ok(read({ view: "library", filter: "all", q: "Ｓ０１Ｅ０２" }).items[0].key === "e-102");
  ok(read({ view: "library", filter: "shelf", q: "白夜", item: "m-30" }).detail?.row.archived);
  const open = read({ item: "e-101" });
  ok(
    open.detail?.work.next.includes("outside the switch list") &&
      open.detail.work.next.includes("Schedule disabled"),
  );
  ok(!read({ item: "e-103" }).detail?.work.next.includes("outside the switch list"));
  const outage = ownerView(source, [], null, reading, { ...reading, stale: true }, {
    item: "e-101",
  });
  ok(
    outage.detail?.work.phase === "unknown" && outage.summary.waiting === 0 &&
      outage.summary.held === 25,
  );
  const stale = ownerView(source, downloads, rules, reading, { ...reading, stale: true }, {
    item: "e-102",
  });
  ok(
    stale.summary.waiting === 0 &&
      stale.detail?.work.actions.find((a) => a.action === "recheck")?.disabled,
  );
  ok(stale.detail?.work.actions.some((a) => a.action === "rename" && !a.disabled));
  const oldCatalog = ownerView(source, downloads, rules, { ...reading, stale: true }, reading, {
    item: "e-102",
  });
  ok(oldCatalog.detail?.work.actions.every((a) => a.disabled));
  throws(() => OwnerView.parse({ ...home, privateKey: "never" }));
  for (
    const query of [{ view: "raw" }, { q: "a".repeat(301) }, { limit: 5000 }, { page: 0 }, {
      page: 1.1,
    }, { filter: "shell" }]
  ) throws(() => OwnerQuery.parse(query));
});

Deno.test("switch evidence, resets, fresh growth, conflicting claims and receipts have explicit precedence", () => {
  const now = Date.now(), hash = "c".repeat(40);
  const torrent = {
    id: hash,
    title: "Test",
    state: "downloading",
    bytes: 450,
    session: "private-current",
  };
  const health = {
    session: "private-current",
    decision: "stall",
    observedAt: now,
    lastProgressAt: now - 7200000,
    bytes: 450,
    idleMs: 7200000,
    alternateSearch: true,
  };
  const row = { id: "e-103", key: "e-103", hash, state: "downloading", attempts: 1, health };
  const status = (extra = {}, values = {}) =>
    explain({ ...row, ...extra }, { ...torrent, ...values }, rules);
  deepStrictEqual(status().reason, "alternate-eligible");
  const selected = status({
    search: { outcome: "selected", searchedAt: "2026-01-01", nextSearchAt: "2026-01-02" },
  });
  deepStrictEqual([selected.reason, selected.eligibleAt], ["alternate-eligible", null]);
  for (
    const hold of ["identity-mismatch", "ambiguous-episode-coverage", "release-replacement-pending"]
  ) {
    const held = status({ hold, state: "failed" }, { state: "paused" });
    deepStrictEqual([held.phase, held.reason, held.actions], ["blocked", hold, []]);
  }
  deepStrictEqual(status({ state: "failed" }, { state: "paused" }).phase, "retry");
  deepStrictEqual(
    status({ state: "failed", attempts: rules.episodeLimit }).reason,
    "attempt-limit",
  );
  deepStrictEqual(
    status({
      state: "failed",
      search: { outcome: "authentication-error", searchedAt: "2026-01-01" },
    }).actor,
    "Operator",
  );
  const quarantined = status({}, { state: "paused", recovery: "isolated" });
  ok(quarantined.phase === "recovery" && !quarantined.actions.some((a) => a.action === "resume"));
  deepStrictEqual(status({ attempts: 2 }).reason, "protected-partial");
  deepStrictEqual(status({ health: { ...health, networkReady: false } }).reason, "network");
  deepStrictEqual(
    status({ health: { ...health, observedAt: now - 3600000 } }).reason,
    "sample-gap",
  );
  deepStrictEqual(status({}, { bytes: 460 }).phase, "moving");
  deepStrictEqual(status({}, { session: "new", bytes: 460 }).reason, "sample-session");
  deepStrictEqual(status({}, { session: undefined }).phase, "baseline");
  deepStrictEqual(explain(row, torrent, rules, false, false, now - 1).phase, "baseline");
  deepStrictEqual(status({}, { bytes: 0 }).reason, "counter-reset");
  deepStrictEqual(status({ health: undefined }).phase, "baseline");
  deepStrictEqual(explain(row, torrent, rules, true).reason, "shared-hash");
  deepStrictEqual(
    status({
      releaseSwitch: {
        phase: "adding",
        createdAt: "2026-01-01",
        updatedAt: "2026-02-01",
        oldHash: hash,
        newHash: "b".repeat(40),
        rank: 1,
      },
    }).phase,
    "switching",
  );
  deepStrictEqual(status({}, { seed: true }).phase, "verifying");
  const delivered = {
    ...row,
    state: "transferred",
    verified: true,
    delivered: "2026-01-01T00:00:00.000Z",
  };
  deepStrictEqual(status({ ...delivered, verified: undefined }).reason, "unverified-delivery");
  const held = explain(delivered, { ...torrent, seed: true, state: "paused" }, rules);
  ok(held.actions.some((a) => a.action === "reseed") && held.possession === "verified");
  deepStrictEqual(status({ ...delivered, archived: true }).possession, "archived");
  const id = row.id + "@" + delivered.delivered;
  const source = {
    rows: [{ ...row, deliveries: [{ id, at: delivered.delivered, removedAt: "2026-02-02" }] }],
    receipts: [id],
  };
  const view = ownerView(source, [torrent], rules, reading, { ...reading, observed: now }, {
    view: "deliveries",
    item: row.id,
  });
  ok(!JSON.stringify(view).includes("private-current"));
  ok(
    view.summary.unread === 0 && view.detail?.work.phase === "waiting" && view.items[0].removedAt &&
      view.detail.receipts.length === 1,
  );
});

Deno.test("a reported delivery stays in history and out of arrivals until the owner reviews removal", () => {
  const at = "2026-01-01T10:00:00.000Z", key = "m-4", receipt = key + "@" + at;
  const row = {
    key,
    id: key,
    title: "A Different Picture",
    hash: "d".repeat(40),
    state: "transferred",
    delivered: at,
    cleaned: at,
    replacementRequest: "r-" + "a".repeat(64),
  };
  const read = (reported: boolean, extra = {}, policy = rules, owner = true) =>
    ownerView(
      {
        rows: [{
          ...row,
          verified: !reported,
          reported,
          deliveries: [{ id: receipt, at, reported }],
          ...extra,
        }],
        receipts: [receipt],
      },
      [{ id: row.hash, title: row.title, state: "paused", seed: true }],
      policy,
      reading,
      reading,
      { view: "deliveries", item: key },
      owner,
    );
  ok(read(false).detail?.work.actions.some((a) => a.action === "replace" && !a.disabled));
  const view = read(true);
  deepStrictEqual([view.summary.unread, view.summary.held, view.detail?.receipts[0]?.unread], [
    0,
    0,
    false,
  ]);
  deepStrictEqual(view.items[0].label, "Wrong release reported");
  const status = view.detail!.work;
  deepStrictEqual([status.reason, status.actor, status.possession], [
    "awaiting-archive",
    "Owner",
    "unknown",
  ]);
  ok(status.actions.some((a) => a.action === "remove" && !a.disabled));
  ok(!status.actions.some((a) => ["replace", "reseed", "get"].includes(a.action)));
  for (
    const guarded of [
      read(true, {}, rules, false),
      read(true, { cleaned: null }),
      read(true, {}, { ...rules, storage: "unconfirmed" }),
      read(true, {}, { ...rules, local: false }),
    ]
  ) {
    ok(!guarded.detail?.work.actions.some((a) => a.action === "remove" && !a.disabled));
  }
});

Deno.test("search history survives delivery without scheduling a retry or a phantom repair", () => {
  const searchedAt = "2026-02-10T08:00:00.000Z", nextSearchAt = "2026-02-11T08:00:00.000Z";
  const delivered = "2026-02-10T09:00:00.000Z";
  const row = {
    key: "m-101",
    id: "m-101",
    title: "The last frame",
    attempts: 1,
    search: { outcome: "selected", searchedAt, nextSearchAt, partial: true },
  };
  const file = { ...row, delivered, verified: true, state: "transferred" };
  for (const archived of [false, true]) {
    const view = ownerView({ rows: [{ ...file, archived }] }, [], rules, reading, reading, {
      view: "repairs",
      item: row.id,
    });
    deepStrictEqual(view.detail?.work.eligibleAt, null);
    deepStrictEqual(view.detail?.work.attemptsRemaining, null);
    deepStrictEqual(view.detail?.row.search?.nextSearchAt, nextSearchAt);
    ok(view.detail?.timeline.some((event) => event.source === "Search" && event.at === searchedAt));
    deepStrictEqual(view.items.length, 0);
  }
  const pending = { ...row, state: "wanted", search: { ...row.search, outcome: "no-match" } };
  const work = (change: Record<string, unknown>) =>
    explain({ ...pending, ...change }, undefined, rules);
  deepStrictEqual(work({}).eligibleAt, nextSearchAt);
  deepStrictEqual(work({ state: "selected" }).eligibleAt, null);
  for (
    const correction of [
      { replacementRequestedAt: delivered },
      { yearCorrectedAt: delivered },
      { key: "e-101", copyRequestedAt: delivered },
    ]
  ) {
    const current = work(correction);
    deepStrictEqual(current.eligibleAt, null);
    ok(!current.actions.some((action) => action.action === "retry"));
    ok(current.reason !== "no-match");
  }
  deepStrictEqual(work({ state: "deferred", eligibleAt: delivered }).eligibleAt, delivered);
});

Deno.test("direct principals have explicit capabilities and invalid frames never reach a writer", async () => {
  const config = defaultConfig("/disposable", "demo");
  for (const principal of ["board", "operator", "pi", "adapter.owner"]) {
    const operations = permittedOperations(principal);
    deepStrictEqual(
      (await libraryCall("", config, { version: 1, op: "capabilities" }, principal) as {
        operations: string[];
      }).operations,
      operations,
    );
    for (
      const op of [
        "titles.request",
        "copies.remove",
        "copies.inspect",
        "artwork.change",
        "messages.decide",
        "briefs.run",
        "follows.stop",
        "follows.finale",
      ]
    ) {
      deepStrictEqual(operations.includes(op), ["operator", "board"].includes(principal));
      if (!operations.includes(op)) {
        await rejects(() => libraryCall("", config, { version: 1, op, input: {} }, principal));
      }
    }
    for (
      const op of ["work.claim", "work.reply", "requests.accept", "cases.reply", "archives.preview"]
    ) deepStrictEqual(operations.includes(op), principal !== "board");
    for (const op of ["history.get", "archives.confirm"]) {
      deepStrictEqual(operations.includes(op), principal === "operator");
    }
  }
  throws(() => Envelope.parse({ version: 2, op: "capabilities" }));
  throws(() => Envelope.parse({ version: 1, op: "capabilities", actor: "operator" }));
  const result = await boardCall("", config, {
    version: 1,
    op: "work.claim",
    input: { actor: "operator" },
  });
  deepStrictEqual(result, { version: 1, error: "unauthorized", review: "operations" });
});

Deno.test("eligibility across daylight savings uses the local Friday with one occurrence per date", () => {
  const settings = BriefSettings.parse({
    text: "Every Friday suggest mysteries",
    cadence: "friday",
    timezone: "America/New_York",
  });
  for (
    const [at, completed, due] of [
      ["2026-03-06T14:00Z", undefined, "2026-03-06T15:00:00.000Z"],
      ["2026-03-06T15:05Z", "friday-2026-03-06", "2026-03-13T14:00:00.000Z"],
      ["2026-10-30T14:00Z", "friday-2026-10-30", "2026-11-06T15:00:00.000Z"],
    ] as const
  ) {
    deepStrictEqual(nextFriday(settings, new Date(at), completed), due);
    deepStrictEqual(friday(settings, new Date(due)), due.slice(0, 10));
    ok(!friday(settings, new Date(Date.parse(due) - 1)));
  }
  ok(previewBrief({ ...settings, text: "Every Saturday find films" }).warning);
  ok(previewBrief({ ...settings, text: "Every Friday at 2pm" }).warning);
  ok(!previewBrief({ ...settings, text: "Every Friday at 10 am suggest films" }).warning);
  for (
    const text of [
      "Every Friday at 11",
      "Every Friday at noon",
      "Every Friday evening",
      "Every two weeks",
    ]
  ) ok(previewBrief({ ...settings, text }).warning);
  throws(() => previewBrief({ ...settings, timezone: "Unknown/Region" }));
  throws(() => previewBrief({ ...settings, run: true }));
});

Deno.test("only the exact owner sentence and a unique resolved candidate can authorize inference", () => {
  const resolution = ResolutionSchema.parse({
    resolutionId: crypto.randomUUID(),
    query: "One Night",
    mediaKind: "movie",
    checkedAt: new Date().toISOString(),
    candidates: [{ mediaKind: "movie", tmdbId: 1, title: "One Night", year: 2024 }],
  });
  const selection = { scope: "movie" as const };
  ok(authorized("board", "Get One Night (2024)", resolution, selection));
  ok(!authorized("adapter", "Get One Night", resolution, selection));
  ok(!authorized("board", "Get One Night", { ...resolution, year: 2024 }, selection));
  ok(!authorized("board", "Get One Night", { ...resolution, tmdbId: 1 }, selection));
  ok(!authorized("board", "Get One Night", { ...resolution, mediaKind: "tv" }, selection));
  ok(authorized("board", "Get One Night (2024)", { ...resolution, year: 2024 }, selection));
  ok(!authorized("board", "Get One Night (2025)", resolution, selection));
  ok(
    !authorized("operator", "Get One Night", {
      ...resolution,
      candidates: [...resolution.candidates, ...resolution.candidates],
    }, selection),
  );
  for (
    const text of [
      "Could you get One Night?",
      "Find One Night",
      "Get One Night unless expensive",
      "Get One Night?",
      "Do not get One Night",
      "Download One Night S01E00",
    ]
  ) ok(!named(text));
  ok(named("Get Special S00E01")?.selection.season === 0);
  ok(
    drafts(
      "Keep up with this season, find three short mysteries every Friday, and only bother me about choices you can’t make.",
      "CA",
      "America/Toronto",
    ).length === 2,
  );
});

Deno.test("research is data, contradictory identity blocks acquisition, and aliases collapse", () => {
  const row = Sighting.parse({
    title: "<script>run()</script>",
    year: 2025,
    imdbId: "tt1234567",
    minutes: 92,
    genres: ["mystery"],
    release: { date: "2025-10-12", region: "US" },
    evidence: [{
      url: "https://example.test/film",
      claims: ["identity", "runtime", "genre", "home-release"],
      retrievedAt: new Date().toISOString(),
    }],
  });
  const settings = BriefSettings.parse({ text: "Mysteries", genres: ["Mystery"], maxMinutes: 99 });
  const results = rank(
    [row, { ...row, title: "別名", tmdbId: 1 }, {
      ...row,
      title: "Alias",
      tmdbId: 1,
      imdbId: "tt8888888",
    }],
    [],
    settings,
    "2026-01-01",
  );
  ok(results.length === 1 && !results[0].eligible && results[0].unknowns.length);
  throws(() =>
    Sighting.parse({ ...row, evidence: [{ ...row.evidence[0], url: "javascript:alert('a')" }] })
  );
});

import { episodeCoverage } from "../deploy/board/reviews.ts";
import { weeklyAdmission } from "../extensions/models/_lib/release_feed.ts";
Deno.test("unrequested provider slots never create demand, coverage counts span pages and hold through filters", () => {
  const rows = Array.from(
    { length: 45 },
    (_, i) => ({
      id: "e-" + (i + 1),
      key: "e-" + (i + 1),
      seriesKey: "s-1",
      season: 1,
      episode: i + 1,
      title: "Signal " + (i + 1),
      state: i === 44 ? "transferred" : "wanted",
      verified: i === 44,
      delivered: i === 44 ? "2026-01-01T12:00:00.000Z" : null,
    }),
  );
  const saved = rows.map((r) => ({
    showName: "Signal",
    seasonNumber: r.season,
    episodeNumber: r.episode,
    tmdbEpisodeId: r.episode,
    showTmdbId: 1,
  }));
  const observed = Array.from(
    { length: 4 },
    (_, i) => ({
      showName: "Signal",
      seasonNumber: 1,
      episodeNumber: 45 + i,
      tmdbEpisodeId: 45 + i,
      showTmdbId: 1,
      airDate: i === 3 ? "2099-12-01" : "2020-01-01",
    }),
  );
  const coverage = episodeCoverage(saved, observed, new Map());
  const view = (query: unknown) =>
    ownerView({ rows, coverage }, [], rules, reading, reading, query);
  deepStrictEqual(coverage.length, 3);
  const group = view({ view: "library", item: "s-1", season: 1, filter: "all" }).detail!;
  deepStrictEqual(group.episodes.length, 40);
  deepStrictEqual(group.coverage, {
    allHeld: 1,
    held: 1,
    missing: 44,
    allMissing: 44,
    unrequested: 3,
    unaired: 1,
  });
  deepStrictEqual(view({ view: "library", kind: "episode", filter: "wanted" }).total, 44);
  deepStrictEqual(view({ view: "library", kind: "episode", filter: "all" }).total, 48);
  deepStrictEqual(
    view({ view: "library", item: coverage[0].id }).detail?.work.label,
    "Never requested",
  );
  deepStrictEqual(view({ view: "library", item: coverage[2].id }).detail?.work.phase, "unaired");
});
Deno.test("midnight updates cached episode cards and season counts without a catalog write", () => {
  const source = {
    rows: [],
    coverage: episodeCoverage([], [{
      showName: "Signal",
      seasonNumber: 2,
      episodeNumber: 1,
      tmdbEpisodeId: 301,
      showTmdbId: 1,
      airDate: "2027-01-01",
    }], new Map()),
  };
  const input = { view: "library", item: "s-1", filter: "all", season: 2, kind: "episode" };
  const view = () => ownerView(source, [], rules, reading, reading, input);
  const original = Date;
  const midnight = original.parse("2027-01-01T00:00:00Z");
  let time = midnight - 1;
  try {
    globalThis.Date = new Proxy(original, {
      construct(target, args) {
        return Reflect.construct(target, args.length ? args : [time]);
      },
      get(target, name) {
        return name === "now" ? () => time : Reflect.get(target, name);
      },
    });
    const before = view();
    deepStrictEqual(before.items[0].phase, "unaired");
    deepStrictEqual(before.detail?.coverage?.unaired, 1);
    time = midnight;
    const after = view();
    deepStrictEqual(after.items[0].phase, "unrequested");
    deepStrictEqual(after.detail?.coverage?.unaired, 0);
    deepStrictEqual(before.detail?.coverage?.unaired, 1);
  } finally {
    globalThis.Date = original;
  }
});
Deno.test("week starts Monday UTC and only matching digital and feed admissions reduce capacity", () => {
  const evidence = {
    feed: "source",
    region: "CA",
    week: "2026-12-07",
    date: "2026-12-07",
    source: "fixture",
    observedAt: "2026-12-07T04:00:00.000Z",
  };
  const digital = [{ region: "CA", discoveredAt: "2026-12-07T06:00:00.000Z" }, {
    region: "US",
    discoveredAt: "2026-12-08T06:00:00.000Z",
  }];
  deepStrictEqual(
    weeklyAdmission("CA", 5, new Date("2026-12-13T23:59Z"), digital, [evidence, {
      ...evidence,
      region: "US",
    }, undefined]),
    { week: "2026-12-07", feeds: 1, discovered: 1, remaining: 3 },
  );
  deepStrictEqual(
    weeklyAdmission("CA", 5, new Date("2026-12-14T00:00Z"), digital, [evidence]).remaining,
    5,
  );
  const item = {
    id: "m-1",
    key: "m-1",
    state: "transferred",
    verified: true,
    delivered: "2026-01-01T12:00:00Z",
  };
  const lost = explain(item, undefined, { ...rules, storage: "unconfirmed" });
  ok(lost.reason === "volume" && lost.possession === "unknown" && !lost.actions.length);
});

import { automationHistory } from "../src/automation_reading.ts";
import { sampleHistory, SampleQuery, savedTransfers } from "../src/owner_snapshot.ts";
Deno.test("automation keeps attempted and successful checks separate and strips workflow arguments", () => {
  const earlier = "2026-10-30T10:30:00.000Z", later = "2026-10-31T10:30:00.000Z";
  const run = {
    workflowName: "media",
    status: "succeeded",
    runId: crypto.randomUUID(),
    startedAt: earlier,
    completedAt: earlier,
    inputs: { credential: "test-private" },
  };
  const recent = automationHistory({
    results: [run, {
      ...run,
      runId: crypto.randomUUID(),
      status: "failed",
      startedAt: later,
      completedAt: later,
    }, { ...run, workflowName: "unrelated-workflow" }],
  });
  deepStrictEqual(recent.components.length, 1);
  const [c] = recent.components;
  deepStrictEqual([c.lastSuccess, c.status, c.startedAt], [earlier, "failed", later]);
  ok(!JSON.stringify(recent).includes("test-private"));
});
Deno.test("a child workflow can still say running after the recorded media owner exits", () => {
  const workflowName = "hoardarr-observation";
  const runId = crypto.randomUUID();
  const startedAt = new Date(Date.now() - 60000).toISOString();
  const latest = { workflowName, runId, startedAt, status: "running", completedAt: null };
  const history = {
    results: [
      { ...latest, workflowName: "media", runId: crypto.randomUUID(), status: "interrupted" },
      latest,
    ],
  };
  const current = (runs: unknown[]) => automationHistory(history, { runs }).components[1];
  const active = {
    workflowName,
    id: runId,
    status: "running",
    stale: false,
    heartbeatAt: startedAt,
    pid: 206,
    hostname: "test-private",
    runKind: "workflow",
  };
  deepStrictEqual(current([]).tracking, "unconfirmed");
  deepStrictEqual(current([{ ...active, id: crypto.randomUUID() }]).tracking, "unconfirmed");
  deepStrictEqual(current([{ ...active, stale: true }]).tracking, "stale");
  deepStrictEqual(
    current([{ ...active, heartbeatAt: new Date(Date.now() + 60000).toISOString() }]).tracking,
    "unconfirmed",
  );
  deepStrictEqual(current([{ ...active, status: "completed" }]).tracking, "unconfirmed");
  deepStrictEqual(current([active]).tracking, "tracked");
  deepStrictEqual(current([active]).heartbeatAt, startedAt);
  ok(!JSON.stringify(current([active])).includes("test-private"));
  deepStrictEqual(automationHistory(history).components[0].tracking, undefined);
  deepStrictEqual(automationHistory(history).components[1].status, "running");
});
Deno.test("socket telemetry preserves gaps, queue rank and missing counters without opening a connection", () => {
  const now = Date.now(), capturedAt = new Date(now - 60000).toISOString();
  const sample = {
    capturedAt,
    torrents: [{ infoHash: "a".repeat(40), status: "queued" }, {
      infoHash: "b".repeat(40),
      status: "queued",
    }, { infoHash: "c".repeat(40), status: "downloading", downloadedBytes: 45, totalBytes: 100 }],
  };
  const { rows, reading } = savedTransfers(sample, 120000, now);
  deepStrictEqual([reading.source, reading.observed, reading.stale], ["saved", now - 60000, false]);
  deepStrictEqual(rows.map((r) => r.rank), [2, 1, undefined]);
  deepStrictEqual(rows[2].progress, 45);
  deepStrictEqual(rows[0].bytes, undefined);
  ok(savedTransfers(sample, 30000, now).reading.stale);
  ok(savedTransfers(undefined, 30000, now).reading.stale);
});

Deno.test("review histories show changed authority, resolved evidence and every page of candidates", () => {
  const id = "review-tracked-" + "f".repeat(32) + "-episodes";
  const candidates = Array.from(
    { length: 81 },
    (_, i) => ({ kind: "episode", provider: "TVmaze", revision: "revision-" + i, id: i + 1 }),
  );
  const review = { title: "Orbit", id, review: true, candidates };
  const decisions = [{
    action: "link",
    target: id,
    revision: "r1",
    candidate: 42,
    match: 51,
    at: "2026-03-12T14:12:00Z",
  }];
  const pending = ownerView({ rows: [review] }, [], rules, reading, reading, {
    item: id,
    candidatePage: 3,
  });
  deepStrictEqual(pending.detail?.candidateCount, 81);
  deepStrictEqual(pending.detail?.row.candidates?.map((c) => c.id), [81]);
  const closed = ownerView(
    {
      rows: [],
      decisions,
      closed: [{
        id,
        title: "Orbit",
        state: "resolved",
        observedAt: "2026-03-12T14:12:00Z",
        reason: "The earlier match has been reconciled.",
        details: [{ id: 42, reason: "Episode now linked", action: "linked" }],
      }],
    },
    [],
    rules,
    reading,
    reading,
    { view: "repairs", item: id },
  );
  deepStrictEqual(closed.summary.decisions, 0);
  deepStrictEqual(closed.items[0].phase, "resolved");
  deepStrictEqual(closed.detail?.work.trigger, "none");
  deepStrictEqual(closed.detail?.decisions, decisions);
  deepStrictEqual(closed.detail?.row.details?.[0].action, "linked");
  const { source, downloads } = synthetic();
  const delegated = ownerView(source, downloads, rules, reading, reading, { item: "e-103" }, false);
  ok(delegated.detail?.work.actions.every((a) => a.disabled?.includes("owner")));
  deepStrictEqual(delegated.detail?.work.rule, { name: "switchPolicy", revision: "3".repeat(40) });
});

import { filePage, FileRecord } from "../extensions/models/_lib/arrivals.ts";
import { BriefQuery, briefReading } from "../src/brief_reading.ts";
import { Brief, BriefRun } from "../extensions/models/_lib/briefs.ts";

Deno.test("receipt windows fit the private socket, preserve exact paths and reject traversal", () => {
  const subject = "m-123", sha256 = "a".repeat(64);
  const files = Array.from(
    { length: 81 },
    (_, i) => ({ path: "雪".repeat(495) + i, bytes: 42, sha256 }),
  );
  const rows = Array.from(
    { length: 12 },
    (_, i) => ({
      verifiedAt: new Date(i * 4000).toISOString(),
      manifest: sha256,
      dir: "Films",
      files,
    }),
  );
  const query = FileRecord.parse({ subject });
  const first = filePage(rows, query);
  ok(
    first.length === 10 && first[0].total === 12 && first[0].fileCount === 81 &&
      first[0].files.length === 40,
  );
  ok(new TextEncoder().encode(JSON.stringify(first)).length < 1024 * 1024);
  const last = filePage(rows, { ...query, offset: 10, fileOffset: 80 });
  ok(last.length === 2 && last[0].files.length === 1 && last[0].files[0].path === files[80].path);
  throws(() => FileRecord.parse({ subject, offset: -1 }));
  throws(() => filePage([{ ...rows[0], files: [{ ...files[0], path: "../other/file" }] }], query));
});

Deno.test("Discover keeps the published pick separate from current file and mount evidence", () => {
  const day = "2026-12-11", at = day + "T08:00:00.000Z";
  const brief = Brief.parse({
    id: crypto.randomUUID(),
    settings: { text: "Find movies" },
    revision: 1,
    changedAt: at,
    paused: false,
    owner: "installation",
  });
  const movie = {
    tmdbId: 5,
    title: "Here",
    year: 2025,
    remotePath: "Films/Here",
    status: "transferred",
    transferredAt: at,
    sha256: "a".repeat(64),
  };
  const sighting = Sighting.parse({
    ...movie,
    release: { date: day, region: "US" },
    evidence: [{
      url: "https://example.test/film",
      claims: ["identity", "home-release"],
      retrievedAt: at,
    }],
  });
  const picks = rank([sighting], [movie], brief.settings, day);
  const run = BriefRun.parse({
    id: "e".repeat(64),
    brief,
    occurrence: "once",
    createdAt: at,
    deadline: at,
    state: "complete",
    picks,
  });
  const artwork = artworkIndex([{
    subject: "m-5",
    source: "https://image.tmdb.org/t/p/w500/demo.jpg",
    role: "poster",
    attribution: "TMDB",
    language: null,
    digest: "a".repeat(64),
    thumbnail: "b".repeat(64),
    width: 340,
    height: 500,
    override: false,
    checkedAt: at,
    creditUrl: "https://www.themoviedb.org/movie/5?token=private",
    terms: "https://www.themoviedb.org/terms",
  }]);
  const data = { brief, runs: [run], movies: [movie], decisions: [], demand: [], artwork };
  const query = BriefQuery.parse({ id: brief.id });
  const read = (
    offline = false,
    state: "absent" | "changed" | "present" = "present",
    verifiedAt = at,
  ) =>
    briefReading({
      ...data,
      offline,
      checks: [{ subject: "m-5", checkedAt: at, verifiedAt, state }],
    }, query).runs[0].picks[0];
  ok(read().current.held && read().local);
  const wrong = briefReading({
    ...data,
    offline: false,
    movies: [{ ...movie, wrongDeliveryHash: "a".repeat(40) }],
  }, query).runs[0].picks[0];
  ok(wrong.local && !wrong.current.held && wrong.current.reported);
  deepStrictEqual(read().current.artwork?.thumbnail, "/api/artwork/" + "b".repeat(64));
  deepStrictEqual(read().current.artwork?.creditUrl, "https://www.themoviedb.org/movie/5");
  run.picks[0].evidence[0].url = "https://example.test/film?secret=legacy";
  deepStrictEqual(read().evidence[0].url, "https://example.test/film");
  run.picks[0].evidence[0].url = "https://127.0.0.1/secret";
  deepStrictEqual(read().evidence[0].url, undefined);
  deepStrictEqual(run.picks[0].evidence[0].url, "https://127.0.0.1/secret");
  ok(!read(true).current.held && read(true).current.unconfirmed);
  ok(read(false, "absent").current.missing && read(false, "absent").local);
  ok(!read(false, "changed").current.held && read(false, "changed").current.unconfirmed);
  ok(read(false, "absent", "2026-12-10T08:00:00.000Z").current.held);
});

Deno.test("retained samples use bounded session labels and exact item keys", () => {
  const rows = Array.from(
    { length: 31 },
    (_, i) => ({
      sample: {
        hash: "a".repeat(40),
        observedAt: Date.now() - i * 60000,
        session: i > 1 ? "private-old" : "private-current",
        active: true,
        networkReady: true,
        metadataReady: true,
        bytes: 129,
      },
      decision: "idle",
      idleMs: 500,
      events: [],
      private: "private",
    }),
  );
  const reading = sampleHistory("m-1", rows);
  ok(reading.rows.length === 30 && !JSON.stringify(reading).includes("private"));
  deepStrictEqual(reading.rows.slice(0, 3).map((r) => r.sample.sequence), [1, 1, 2]);
  throws(() => SampleQuery.parse({ subject: 'm-1" || true' }));
  throws(() => SampleQuery.parse({ subject: "m-1", select: "content" }));
});

Deno.test("Today puts queued searches ahead of the next local Friday and retires finished one-time work", () => {
  const now = new Date("2026-03-06T16:00:00Z");
  const at = now.toISOString();
  const base = {
    id: "done",
    text: "Find mysteries",
    timezone: "America/New_York",
    cadence: "once" as const,
    paused: false,
    revision: 1,
  };
  const first = {
    id: "one",
    createdAt: at,
    deadline: at,
    occurrence: "first",
    state: "complete" as const,
  };
  const result = upcomingBriefs([
    { ...base, latest: first },
    { ...base, id: "edit" },
    { ...base, id: "friday", cadence: "friday", lastFriday: "friday-2026-03-06" },
    { ...base, id: "paused", cadence: "friday", paused: true },
    { ...base, id: "pending", pending: { ...first, state: "queued" } },
  ], now);
  deepStrictEqual(result.map((b) => [b.id, b.next]), [["pending", null], [
    "friday",
    "2026-03-13T14:00:00.000Z",
  ]]);
});

Deno.test("a quiet shelf stays visible while a verified file seeds and gives way to pending work", () => {
  const row = {
    id: "m-1",
    key: "m-1",
    title: "Quiet",
    state: "transferred",
    verified: true,
    delivered: "2026-12-01T00:00:00Z",
    hash: "a".repeat(40),
  };
  const active = [{ id: row.hash, title: "Quiet", state: "seeding", seed: true }];
  const today = (others: unknown[]) =>
    ownerView({ rows: [row, ...others] }, active, rules, reading, reading, {});
  const home = today([]);
  deepStrictEqual(home.items.map((c) => c.phase), ["held"]);
  deepStrictEqual(home.summary.held, 1);
  deepStrictEqual(home.summary.transfers, 1);
  deepStrictEqual(
    today([{ id: "m-2", key: "m-2", title: "Next", state: "wanted" }]).items.map((c) => c.id),
    ["m-2"],
  );
});

import { indexRemovals } from "../src/removal_reading.ts";

Deno.test("interrupted removal withholds possession until a fresh check without losing history", () => {
  const at = "2026-12-10T00:00:00.000Z",
    verifiedAt = "2026-12-09T00:00:00.000Z",
    id = crypto.randomUUID();
  const targets = [{ key: "m-5", verifiedAt }];
  const removals = indexRemovals([{
    at,
    acceptedAt: at,
    id,
    owner: true,
    status: "needs-review",
    targets,
  }]).get("m-5");
  const row = {
    key: "m-5",
    id: "m-5",
    title: "Example",
    delivered: verifiedAt,
    verified: true,
    state: "transferred",
    removals,
  };
  const check = (checkedAt: string) => ({
    subject: "m-5",
    checkedAt,
    verifiedAt,
    state: "present" as const,
  });
  const before = { ...row, copyCheck: check(verifiedAt) };
  const stale = ownerView({ rows: [before] }, [], rules, reading, reading, { item: row.id });
  deepStrictEqual(stale.summary.held, 0);
  deepStrictEqual(stale.detail?.work.reason, "removal-review");
  ok(stale.detail?.timeline.some((t) => t.command === id && t.revision === verifiedAt));
  ok(
    stale.detail?.work.actions.some((a) => a.action === "inspect") &&
      !stale.detail.work.actions.some((a) => a.action === "remove"),
  );
  const after = "2026-12-11T00:00:00.000Z";
  deepStrictEqual(
    explain({ ...row, copyCheck: check(after) }, undefined, rules).possession,
    "verified",
  );
  deepStrictEqual(explain({ ...row, delivered: after }, undefined, rules).possession, "verified");
});

Deno.test("an alternate visible before commit remains one transfer with the original journal", () => {
  const oldHash = "a".repeat(40), newHash = "b".repeat(40);
  const row = {
    id: "e-103",
    key: "e-103",
    hash: oldHash,
    state: "downloading",
    releaseSwitch: {
      newHash,
      oldHash,
      phase: "adding",
      rank: 2,
      bytes: 450000,
      updatedAt: new Date().toISOString(),
    },
  };
  const t = { id: newHash, title: "Alternate", state: "downloading", bytes: 10000 };
  const view = (rows: unknown[]) =>
    ownerView({ rows }, [t], rules, reading, reading, { view: "transfers", item: "e-103" });
  const active = view([row]);
  deepStrictEqual(active.total, 1);
  deepStrictEqual(active.detail?.work.phase, "switching");
  deepStrictEqual(active.detail?.transfer?.id, newHash);
  deepStrictEqual(active.detail?.row.releaseSwitch?.bytes, 450000);
  const conflict = view([row, { id: "e-104", key: "e-104", hash: newHash }]);
  deepStrictEqual(conflict.detail?.work.reason, "shared-hash");
  const earlier = { ...row, releaseSwitch: { ...row.releaseSwitch, phase: "retained" } };
  deepStrictEqual(
    view([earlier, { id: "e-104", key: "e-104", hash: newHash.toUpperCase() }]).detail?.work.reason,
    "shared-hash",
  );
  deepStrictEqual(view([earlier]).detail?.transfer?.id, undefined);
  const revoked = ownerView(
    { rows: [row] },
    [t],
    { ...rules, installed: { ...rules.installed!, enabled: false } },
    reading,
    reading,
    { item: "e-103" },
  );
  deepStrictEqual(revoked.detail?.work.reason, "switch-journal");
  ok(revoked.detail?.work.next.includes("saved attempt can still finish"));
});

Deno.test("storage loss keeps historical receipts separate from demand and scoped absence", () => {
  const { source, downloads } = synthetic(118);
  const read = (input: unknown) =>
    ownerView(source, downloads, { ...rules, storage: "unconfirmed" }, reading, reading, input);
  const shelf = read({ view: "library" });
  deepStrictEqual([shelf.total, shelf.counts.wanted, shelf.counts.checks, shelf.counts.archived], [
    0,
    4,
    25,
    93,
  ]);
  const all = read({ view: "library", filter: "checks" });
  ok(all.items.length === 25 && all.items.every((c) => c.label === "Volume unavailable"));
  ok(read({}).items.every((c) => c.kind === "episode"));
  const first = source.rows[0];
  if (!("delivered" in first)) throw Error("Missing movie fixture");
  const row = {
    ...first,
    copyCheck: {
      subject: first.key,
      verifiedAt: first.delivered,
      checkedAt: new Date().toISOString(),
      state: "absent",
    },
  };
  const restored = { ...source, rows: [row, ...source.rows.slice(1)] };
  const fresh = ownerView(restored, downloads, rules, reading, reading, {
    view: "library",
    filter: "checks",
    item: row.key,
  });
  deepStrictEqual([fresh.total, fresh.counts.wanted, fresh.counts.shelf, fresh.summary.unread], [
    1,
    4,
    24,
    24,
  ]);
  deepStrictEqual(fresh.detail?.work.possession, "missing");
  deepStrictEqual(fresh.detail?.receipts[0].unread, false);
  const deliveries = ownerView(restored, downloads, rules, reading, reading, {
    view: "deliveries",
  });
  deepStrictEqual(deliveries.items[0].label, "Missing at last check");
});

Deno.test("Library also searches original titles and the provider's episode title after rename", () => {
  const { source, downloads } = synthetic();
  const changed = {
    ...source,
    rows: source.rows.map((r) =>
      "episodeTitle" in r
        ? { ...r, providerEpisodeTitle: r.episodeTitle, episodeTitle: "A new name" }
        : r
    ),
    intents: [{
      id: "r-fiction",
      selection: { scope: "movie" },
      revision: "only",
      acceptedAt: new Date().toISOString(),
      title: "Winter",
      originalTitle: "白い夜",
      targets: ["m-1"],
    }],
  };
  for (const [q, key] of [["白い夜", "m-1"], ["Harbour", "e-101"]]) {
    const result = ownerView(changed, downloads, rules, reading, reading, {
      view: "library",
      filter: "all",
      q,
    });
    deepStrictEqual(result.items.map((c) => c.key), [key]);
  }
});

Deno.test("a pinned receipt has its own unread and removal evidence across history page boundaries", () => {
  const deliveries = Array.from({ length: 82 }, (_, i) => {
    const at = new Date(Date.UTC(2025, 8, 30 - i)).toISOString();
    return {
      id: "m-34@" + at,
      at,
      bytes: 1200,
      removedAt: i === 45 ? new Date(Date.UTC(2025, 8, 2)).toISOString() : null,
    };
  });
  const row = {
    key: "m-34",
    id: "m-34",
    title: "Copies",
    state: "transferred",
    verified: true,
    delivered: deliveries[0].at,
    deliveries,
  };
  const source = { rows: [row], receipts: deliveries.map((d) => d.id) };
  const read = (receipt: string, detailPage: number) =>
    ownerView(source, [], rules, reading, reading, { item: row.id, receipt, detailPage }).detail!;
  const page = read(deliveries[80].at, 1);
  ok(!page.receipts.some((entry) => entry.at === deliveries[80].at));
  deepStrictEqual(page.selectedReceipt?.id, deliveries[80].id);
  ok(page.selectedReceipt?.unread);
  const deleted = read(deliveries[45].at, 3);
  ok(deleted.selectedReceipt?.removedAt && !deleted.selectedReceipt.unread);
  const latest = read("latest", 2);
  deepStrictEqual(latest.selectedReceipt?.id, deliveries[0].id);
  deepStrictEqual(latest.receipts[0].id, deliveries[40].id);
  deepStrictEqual(read("2022-01-01T00:00:00Z", 1).selectedReceipt, undefined);
  throws(() => read("untrusted timestamp", 1));
});
