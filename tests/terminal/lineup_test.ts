import assert from "node:assert/strict";
import { lineup, LineupQuery, type LineupRow, week } from "../../src/owner/lineup.ts";
import { BriefRun, digest } from "../../extensions/models/_lib/briefs.ts";

const scope = { region: "US", language: "en", limit: 20, regional: true, local: true };
const zone = "America/New_York", now = new Date("2026-12-19T02:30:00.000Z");
const at = "2026-12-18T00:30:00.000Z", monday = "2026-12-14", sha = digest(["fixture"]);
const brief = crypto.randomUUID();
const row = (spec: string, data: Record<string, unknown>): LineupRow => ({ spec, data });
function film(n: number, when = at, archived = false): LineupRow[] {
  const title = "Parcel " + n, path = "Parcel-" + n;
  return [
    row("movie", {
      tmdbId: n,
      title,
      year: 2025,
      status: "transferred",
      remotePath: path,
      transferredAt: when,
      bytes: 63,
      sha256: sha,
      ...archived ? { archivedAt: when } : {},
    }),
    row("deliveryReceipt", { target: "m-" + n, at: when, sha, bytes: 63, path, valid: true }),
  ];
}
const digital = (tmdbId: number) =>
  row("digitalReleaseMovie", { tmdbId, region: "US", discoveredAt: at });
function request(n: number) {
  return row("request", {
    id: "demand" + n,
    acceptedAt: at,
    intent: { media: { tmdbId: n, mediaKind: "movie" } },
  });
}
function decision(n: number, action: string) {
  return row("briefDecision", {
    run: sha,
    pick: digest([n]),
    brief,
    revision: 1,
    changedAt: at,
    decision: action,
    subject: "m-" + n,
    actor: action === "get" ? "automation" : "terminal-owner",
    shared: action === "get",
  });
}

Deno.test("Friday at 21:30 EST distinguishes the closed 16 + 4 scan from actual local receipts and separate named requests", () => {
  const records = [
    ...Array.from({ length: 16 }, (_, i) => digital(i + 1)),
    row("digitalReleaseRun", { region: "US", language: "en", completedAt: at }),
    ...Array.from({ length: 15 }, (_, i) => film(i + 1)).flat(),
    ...[21, 22, 23, 24].flatMap((n) => film(n, "2026-12-15T16:30:00.000Z")),
    ...[17, 18, 19, 20].map((n) =>
      row("movie", {
        tmdbId: n,
        releaseEvidence: {
          region: "US",
          week: monday,
          date: monday,
          source: "Demo",
          feed: "review",
          observedAt: at,
        },
      })
    ),
    request(31),
    request(32),
    decision(3, "get"),
  ];
  const result = week(records, scope, zone, now);
  assert.equal(result.start, monday);
  assert.equal(result.local, monday);
  assert.equal(result.completedAt, at);
  assert.deepEqual(result.budget, { week: monday, discovered: 16, feeds: 4, remaining: 0 });
  assert.equal(result.regionalTargets.length, 20);
  assert.equal(result.auto.length, 20);
  assert.deepEqual(result.friday, ["m-3"]);
  assert.equal(result.shared, 1);
  assert.equal(result.named, 2);
  assert.equal(result.recent.length, 19);
  assert.equal(result.unique, 19);
  assert.equal(result.receipts, 19);
  assert.equal(result.both.length, 15);
  assert.deepEqual(result.earlier, ["m-21", "m-22", "m-23", "m-24"]);
  assert.deepEqual(result.waiting, ["m-16", "m-17", "m-18", "m-19", "m-20"]);
  assert.equal(result.reset, "2026-12-21");
  assert.deepEqual(result.resetLocal, { date: "2026-12-20", time: "19:00", zone: "EST" });
  assert.deepEqual(result.held, []);
  const sunday = week(records, scope, zone, new Date("2026-12-21T00:00:00Z"));
  assert.equal(sunday.start, result.reset);
  assert.equal(sunday.local, result.local);
  assert.equal(sunday.recent.length, 19);
  assert.equal(sunday.budget.remaining, 20);
  assert(!sunday.completedAt);
  const raised = week(records, { ...scope, limit: 25 }, zone, now);
  assert.equal(raised.completedAt, at);
  assert.equal(raised.budget.remaining, 5);
});

Deno.test("Calendar counts receipts once per event, holds missing proofs, preserves verified provider aliases", () => {
  const [movie, receipt] = film(1);
  const [past, old] = film(1, "2026-12-14T05:00:00Z", true);
  movie.data.previousDeliveries = [past.data];
  movie.data.catalogId = 97;
  receipt.data.target = old.data.target = "m-97";
  const rows = [
    movie,
    receipt,
    old,
    digital(1),
    ...film(7, at, true),
    ...film(33, "2026-12-14T04:59:59Z"),
  ];
  const result = week(rows, scope, zone, now);
  assert.equal(result.receipts, 3);
  assert.equal(result.unique, 2);
  assert.equal(result.removed, 2);
  assert.deepEqual(result.recent.map((r) => r.subject), ["m-97"]);
  assert.deepEqual(result.both, ["m-97"]);
  const corrupt = structuredClone(rows);
  corrupt[1].data.bytes = 64;
  assert.deepEqual(week(corrupt, scope, zone, now).held, ["m-97"]);
  assert.deepEqual(week([...rows, receipt], scope, zone, now).held, ["m-97"]);
  assert.throws(() => week([...rows, movie], scope, zone, now));
  assert.deepEqual(week(rows, { ...scope, local: false }, zone, now).recent, []);
  assert.equal(week([], scope, zone, new Date("2026-03-08T15:00:00Z")).resetLocal.time, "20:00");
  assert.equal(week([], scope, zone, new Date("2026-11-01T15:00:00Z")).resetLocal.time, "19:00");
});

function edition(numbers: number[], salt = "first") {
  return row(
    "briefRun",
    BriefRun.parse({
      id: digest([salt]),
      createdAt: at,
      deadline: at,
      state: "complete",
      occurrence: salt,
      brief: {
        id: brief,
        revision: 1,
        owner: "installation",
        paused: false,
        changedAt: at,
        settings: { text: "Parcels", limit: 12 },
      },
      picks: numbers.map((n) => ({
        id: digest([n]),
        title: "Parcel " + n,
        year: 2025,
        tmdbId: n,
        local: false,
        eligible: true,
        unknowns: [],
        matched: ["Fiction"],
        genres: n % 2 ? ["Fiction"] : ["Comedy"],
        evidence: [{ url: "https://example.invalid/" + n, claims: ["identity"], retrievedAt: at }],
      })),
    }),
  );
}
Deno.test("Different twenty draws from dated editions only, never makes demand and freezes prior IDs across filters", () => {
  const numbers = Array.from({ length: 45 }, (_, i) => i + 1);
  const records = [
    ...Array.from({ length: 4 }, (_, i) => edition(numbers.slice(12 * i, 12 * (i + 1)), String(i))),
    ...film(1, at, true),
    request(2),
    decision(3, "pass"),
    decision(4, "save"),
    digital(5),
    digital(6),
  ];
  const before = structuredClone(records);
  const args = LineupQuery.parse({ zone });
  const first = lineup(records, scope, args, now);
  assert.deepEqual(records, before);
  assert.equal(first.rows.length, 20);
  assert.equal(first.grant, false);
  assert(first.rows.every((p) => Number(p.target.slice(2)) > 6));
  const key = crypto.randomUUID();
  const saved = row("ownerCommand", {
    installation: crypto.randomUUID(),
    generation: crypto.randomUUID(),
    key,
    nonce: crypto.randomUUID(),
    actor: "terminal-owner",
    uid: 1000,
    op: "lineups.save",
    digest: sha,
    started: at,
    finished: at,
    outcome: { state: "complete", result: JSON.parse(JSON.stringify({ ...first, draft: false })) },
  });
  const second = lineup([...records, saved], scope, args, now);
  assert.equal(second.previous, key);
  assert.equal(second.rows.length, 19);
  assert(!second.rows.some((p) => first.rows.some((q) => q.target === p.target)));
  assert.equal(new Set(second.rows.map((p) => p.target)).size, 19);
  const filtered = lineup(
    [...records, saved],
    scope,
    { ...args, genre: "comedy", taste: true },
    now,
  );
  assert(
    filtered.rows.length > 0 && filtered.rows.every((r) => Number(r.target.slice(2)) % 2 === 0),
  );
  assert.notEqual(second.revision, filtered.revision);
  assert.throws(() => lineup(records, scope, { ...args, previous: key }, now));
  assert(!LineupQuery.safeParse({ zone, automatic: true }).success);
  const wrong = edition([9], "other");
  const changed = BriefRun.parse(wrong.data);
  changed.picks[0].year++;
  const overlap = lineup([edition([9, 10]), row("briefRun", changed)], scope, args, now);
  assert.deepEqual(overlap.rows.map((p) => p.target), ["m-10"]);
});
