import {
  cache,
  deliveryEvents,
  localCommandRequest,
  rejectionSummary,
  sourceFailure,
  transfers,
} from "../deploy/board/service.ts";
import { boardChanges } from "../deploy/board/changes.ts";
import { explain } from "../src/owner_view.ts";
import { strictEqual } from "node:assert";
import { queryPages } from "../src/swamp.ts";

Deno.test("a finished download keeps a visible handoff until its receipt arrives", () => {
  const row = { id: "m-1", key: "m-1", state: "downloading" };
  const seed = { id: "a".repeat(40), title: "Title", state: "seeding", seed: true };
  const verification = explain(row, seed, null);
  strictEqual(verification.phase, "verifying");
  strictEqual(verification.possession, "none");
  strictEqual(explain(row, { ...seed, state: "paused" }, null).phase, "verifying");
  strictEqual(explain({ ...row, state: "transfer-ready" }, undefined, null).phase, "verifying");
  const receipt = { ...row, state: "transferred", delivered: "2026-12-10T20:30:00Z" };
  strictEqual(explain(receipt, seed, null).phase, "blocked");
  const held = explain({ ...receipt, verified: true }, seed, null);
  strictEqual(held.phase, "held");
  strictEqual(held.possession, "verified");
  strictEqual(explain({ ...row, state: "failed" }, seed, null).phase, "blocked");
  strictEqual(explain({ ...row, archived: true }, seed, null).phase, "archived");
});

Deno.test("catalog cursors continue in order and reject an incomplete or repeating page", async () => {
  const args: string[][] = [];
  const results = await queryPages("predicate", "projection", 2, (a) => {
    args.push(a);
    return Promise.resolve(
      args.length === 1
        ? { results: [1, 2], limited: true, nextCursor: "page-two" }
        : { results: [3], limited: false },
    );
  });
  strictEqual(results.join(","), "1,2,3");
  strictEqual(args[1].slice(-2).join(" "), "--cursor page-two");
  for (const nextCursor of [undefined, "cycle"]) {
    let n = 0;
    try {
      await queryPages("a", "b", 1, () => {
        if (++n > 2) throw Error("Unbounded reads");
        return Promise.resolve({ results: [], limited: true, nextCursor });
      });
      throw Error("Incomplete data returned");
    } catch (e) {
      strictEqual((e as Error).message, "Incomplete Swamp data page");
    }
  }
});

Deno.test("a slow board subscriber cannot block catalog and live updates for other clients", async () => {
  const changes = boardChanges();
  const connect = () => changes.stream({ "Cache-Control": "no-store" }).body!.getReader();
  const left = connect(), right = connect(), slow = connect();
  const next = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
    const { value, done } = await reader.read();
    if (done) throw Error("Change subscription closed");
    const frame = new TextDecoder().decode(value);
    const [id, data] = frame.trim().split("\n");
    return { id, kind: JSON.parse(data.replace(/^data: /, "")).kind };
  };
  const [a, b] = await Promise.all([next(left), next(right)]);
  if (!changes.watching || a.kind !== "sync" || a.id !== b.id) throw Error("Missing initial sync");
  changes.publish("catalog");
  const [one, two] = await Promise.all([next(left), next(right)]);
  if (one.id !== two.id || one.id === a.id || one.kind !== "catalog" || two.kind !== "catalog") {
    throw Error("Subscribers missed a revision");
  }
  if ((await next(slow)).kind !== "sync" || !(await slow.read()).done) {
    throw Error("A lagging subscriber accumulated a backlog");
  }
  await left.cancel();
  changes.publish("live");
  const live = await next(right);
  const returning = connect();
  const sync = await next(returning);
  if (live.kind !== "live" || live.id === one.id || sync.kind !== "sync" || sync.id !== live.id) {
    throw Error("A reconnect did not receive the current revision");
  }
  await Promise.all([right.cancel(), returning.cancel()]);
  if (changes.watching) throw Error("Disconnected clients still trigger catalog sampling");
});

Deno.test("invalidating an in-flight catalog read publishes only the new generation", async () => {
  const oldRead = Promise.withResolvers<number[]>(), freshRead = Promise.withResolvers<number[]>();
  const freshStarted = Promise.withResolvers<void>();
  const committed: number[][] = [];
  let calls = 0;
  const read = cache(
    () => {
      if (++calls === 1) return oldRead.promise;
      freshStarted.resolve();
      return freshRead.promise;
    },
    () => 60000,
    (value) => committed.push(value),
  );
  const pending = read();
  await Promise.resolve();
  read.invalidate();
  read.invalidate();
  oldRead.resolve([1]);
  await freshStarted.promise;
  const stale = await pending;
  if (stale.observed || stale.revision || committed.length) {
    throw Error("Published invalidated rows");
  }
  const other = read();
  freshRead.resolve([2]);
  const final = await other;
  if (calls !== 2 || committed.flat().join() !== "2" || final.rows[0] !== 2 || !final.revision) {
    throw Error("Invalidations did not share a fresh catalog read");
  }
});
Deno.test("a failed background read cannot keep a replaced generation current", async () => {
  const slow = Promise.withResolvers<number[]>(), fresh = Promise.withResolvers<number[]>();
  const started = Promise.withResolvers<void>();
  let loads = 0, failures = 0;
  const read = cache(
    () => {
      if (++loads === 1) return Promise.resolve([1]);
      if (loads === 2) return slow.promise;
      started.resolve();
      return fresh.promise;
    },
    () => loads === 1 ? 0 : 60000,
    undefined,
    undefined,
    () => failures++,
  );
  const original = await read();
  const prior = await read("available");
  strictEqual(prior.observed, original.observed);
  strictEqual(prior.refreshing, true);
  read.invalidate();
  slow.reject(Error("obsolete check failed"));
  await started.promise;
  strictEqual((await read(false)).stale, true);
  const afterWrite = read("available");
  fresh.resolve([2]);
  const current = await afterWrite;
  strictEqual(current.rows[0], 2);
  strictEqual(current.stale, false);
  strictEqual(current.refreshing, false);
  strictEqual(loads, 3);
  strictEqual(failures, 0);
});

Deno.test("archiving and replacing a movie retains verified delivery IDs and dates", () => {
  const first = "2026-11-10T12:00:00Z", second = "2026-11-15T13:00:00Z";
  const original = deliveryEvents("m-42", { transferredAt: first })[0];
  const history = [{ at: first, removedAt: second }];
  const pending = deliveryEvents("m-42", { previousDeliveries: history });
  const completed = deliveryEvents("m-42", {
    previousDeliveries: [...history, { at: first }, {}],
    transferredAt: second,
  });
  if (
    pending.length !== 1 || completed.length !== 2 || completed[0].id !== original.id ||
    completed[0].removedAt !== second || completed[1].id === original.id
  ) throw Error("Lost delivery identity");
});
Deno.test("queue ranks skip active items and seeds replace completed transfers", () => {
  const item = (id: string, status: string) => ({ id, name: id, status });
  const rows = transfers(
    [
      item("new", "queued"),
      item("active", "downloading"),
      item("old", "queued"),
      item("done", "completed"),
    ],
    [item("done", "seeding")],
    [],
  );
  if (
    rows.length !== 4 || rows[0].rank !== 2 || rows[2].rank !== 1 || rows[3].state !== "seeding"
  ) throw Error("Incorrect projection");
});
Deno.test("recovering downloads show the blocker and preserve intentional pauses", () => {
  const rows = transfers(
    [
      { id: "waiting", name: "Waiting", status: "paused", recovery: "pending" },
      { id: "isolated", name: "Isolated", status: "paused", recovery: "isolated" },
      { id: "manual", name: "Manual", status: "paused" },
    ],
    [],
    [],
    "vpn",
  );
  if (rows[0].state !== "queued" || rows[0].recoveryBlock !== "vpn") {
    throw Error("Recovery is missing from the transfer queue");
  }
  if (rows[1].state !== "paused" || rows[1].recovery !== "isolated" || rows[2].recovery) {
    throw Error("Isolated and intentional pauses were not preserved");
  }
});
Deno.test("concurrent readers share a load and retain the last reading on failure", async () => {
  let calls = 0;
  const read = cache(async () => {
    await Promise.resolve();
    if (++calls > 1) throw Error();
    return [42];
  }, () => 0);
  const [first, second] = await Promise.all([read(), read()]);
  if (first.observed !== second.observed || first.stale || calls !== 1) {
    throw Error("Duplicate load");
  }
  const later = await read();
  if (!later.stale || later.rows[0] !== 42 || later.observed !== first.observed) {
    throw Error("Lost last reading");
  }
});
Deno.test("a cold catalog does not block live transfer updates", async () => {
  const load = Promise.withResolvers<number[]>();
  const read = cache(() => load.promise, () => 60000);
  const cold = await read(false);
  if (cold.observed !== null || !cold.refreshing) throw Error("Expected a pending first reading");
  load.resolve([7]);
  const warm = await read();
  if (warm.rows[0] !== 7 || warm.stale || warm.refreshing) throw Error("Expected fresh catalog");
});
Deno.test("transfer polls reuse a catalog revision through a failed refresh", async () => {
  let calls = 0;
  const read = cache(() => {
    if (++calls === 2) throw Error("Unavailable");
    return Promise.resolve({ rows: [], shows: [] });
  }, () => 0);
  const first = await read();
  if (!first.revision || Array.isArray(first.rows)) throw Error("Missing initial catalog");
  const failed = await read();
  strictEqual(failed.stale, true);
  strictEqual(failed.rows, first.rows);
  strictEqual(failed.revision, first.revision);
  strictEqual(failed.observed, first.observed);
  strictEqual((await read()).stale, true);
  strictEqual(calls, 2);
  read.invalidate();
  const recovered = await read();
  strictEqual(recovered.stale, false);
  if (!recovered.revision || recovered.revision === first.revision) throw Error("No new snapshot");
});

Deno.test("catalog rejection details disclose only policy codes", () => {
  if (
    rejectionSummary("no-acceptable-release: low-seeders,private-locator,year-mismatch") !==
      "low-seeders, year-mismatch"
  ) throw Error("Unexpected rejection details");
});

Deno.test("commands require the exact loopback host and browser origin", () => {
  const host = "127.0.0.1:9184", origin = "http://" + host;
  for (
    const [h, o, expected] of [
      [host, origin, true],
      [host, undefined, false],
      [host, "null", false],
      [host, "https://" + host, false],
      ["localhost:9184", origin, false],
      [host, "https://remote.test", false],
    ] as const
  ) {
    if (localCommandRequest(new Headers({ host: h, ...(o ? { origin: o } : {}) })) !== expected) {
      throw Error("Unexpected command admission");
    }
  }
});

import { reviewRows } from "../deploy/board/reviews.ts";
Deno.test("series and episodes with the same provider ID retain distinct review labels", () => {
  const list = {
    trackedList: "tracked-a",
    sourceShow: { id: 42, name: "Orbit" },
    episodes: [
      {
        id: 42,
        name: "Pilot",
        season: 1,
        number: 1,
        airdate: "2026-01-01",
        airstamp: "2026-01-01T00:00:00Z",
      },
      { id: 43, name: "Special", season: 1, number: 1 },
    ],
  };
  const reviews = reviewRows([list, {
    reviewKey: "first",
    title: "Orbit",
    provider: "tvmaze",
    ids: [42, 43, 44],
  }, {
    reviewKey: "second",
    reason: "Confirm series alias against the existing catalog",
    provider: "tvmaze",
    ids: [42],
  }]);
  const [ep, other, unknown] = reviews[0].candidates;
  if (
    ep.name !== "Pilot" || !ep.note?.includes("Another episode") ||
    !other.note?.includes("Air time") || unknown.name || reviews[1].candidates[0].name !== "Orbit"
  ) throw Error("Incorrect provider projection");
});

import { changes, logText, stepEvents } from "../deploy/board/feed.ts";
Deno.test("only an enrolled HTTPS host and its matching browser origin can write", () => {
  const origin = "https://board.example",
    h = (host: string, o: string) => new Headers({ host, origin: o });
  if (
    !localCommandRequest(h("board.example", origin), origin) ||
    localCommandRequest(h("board.example", "https://other.example"), origin) ||
    localCommandRequest(h("other.example", origin), origin) ||
    localCommandRequest(h("board.example", origin))
  ) throw Error("Unexpected admission");
});
Deno.test("item timeline preserves real state changes and gives delivery steps their recorded item", () => {
  const run = "b26f236a-ce70-4412-aec5-dc79b67f04ee", at = "2026-11-25T10:00:00Z";
  const rows = ["wanted", "downloading", "downloading", "transferred"].map((state, i) => ({
    name: "catalog-movie-3",
    state,
    at,
    run,
    version: i,
  }));
  if (changes(rows, "m-3").map((r) => r.label).join() !== "transferred,downloading,wanted") {
    throw Error("Unexpected transitions");
  }
  if (
    stepEvents({
      id: run,
      workflowName: "hoardarr-delivery",
      inputs: { item: { key: "m-3" } },
      jobs: [{ name: "main", steps: [{ name: "publish", status: "succeeded", completedAt: at }] }],
    })[0].item !== "m-3"
  ) throw Error("Lost execution scope");
  if (
    logText("ready") !== "ready" || logText("GET https://private.example/resource") !== null ||
    logText("Bearer private-token") !== null
  ) throw Error("Unexpected log projection");
});
Deno.test("episode resolution requires matching provider evidence and an unambiguous catalog slot", () => {
  const rec = {
    trackedList: "tracked-key",
    sourceShow: { id: 10, name: "Orbit" },
    trackedTmdbId: 20,
    episodes: [{
      id: 31,
      name: "Lift",
      season: 1,
      number: 2,
      type: "regular",
      airdate: "2026-03-04",
      airstamp: "2026-03-04T00:00:00Z",
    }],
  };
  const cat = {
    showTmdbId: 20,
    showName: "Orbit",
    seasonNumber: 1,
    episodeNumber: 2,
    tmdbEpisodeId: 27,
    episodeTitle: "Takeoff",
  };
  const issue = {
    reviewKey: "review-tracked-key",
    title: "Orbit",
    provider: "tvmaze",
    entityType: "episode" as const,
    ids: [31],
  };
  const candidate = reviewRows([rec, cat, issue])[0].candidates[0];
  if (candidate.match?.id !== 27 || !candidate.revision) throw Error("Missing suggested slot");
  const decision = {
    operatorDecision: {
      action: "exclude",
      target: issue.reviewKey,
      candidate: 31,
      revision: candidate.revision,
    },
  };
  if (
    reviewRows([rec, cat, issue, decision]).length ||
    !reviewRows([
      { ...rec, episodes: [{ ...rec.episodes[0], name: "Changed" }] },
      cat,
      issue,
      decision,
    ]).length
  ) throw Error("Stale disposition");
});

import { journalEntry } from "../deploy/board/journal.ts";
Deno.test("stream only Swamp service messages and associate a run only when the message names it", () => {
  const id = "b26f236a-ce70-4412-aec5-dc79b67f04ee";
  const raw = {
    _SYSTEMD_UNIT: "hoardarr-swamp.service",
    __CURSOR: "one",
    __REALTIME_TIMESTAMP: "1800000000000000",
    MESSAGE: ' system │ Scheduled run completed for workflow "media" (run: "' + id + '")',
    PRIORITY: "6",
  };
  const event = journalEntry(JSON.stringify(raw));
  if (event?.run !== id || !event.label.includes("media") || event.source !== "Log") {
    throw Error("Lost actual Swamp message");
  }
  for (
    const change of [
      { _SYSTEMD_UNIT: "another.service" },
      { MESSAGE: "Authorization: Bearer abc" },
      { MESSAGE: "https://private.invalid/file" },
    ]
  ) if (journalEntry(JSON.stringify({ ...raw, ...change }))) throw Error("Unexpected disclosure");
});

Deno.test("tracked provider failures share one incident until a later successful check", async () => {
  const { reviewRows, trackedIncidents } = await import("../deploy/board/reviews.ts");
  const records = Array.from(
    { length: 20 },
    (_, i) => ({
      reviewKey: "tracked-" + i + "-status",
      title: "Series " + i,
      reason: "unavailable",
      observedAt: "2026-11-27T15:00:00Z",
      retryAt: "2026-11-27T16:00:00Z",
    }),
  );
  const issues = trackedIncidents(records);
  if (reviewRows(records).length || issues.length !== 1 || issues[0].affected.length !== 20) {
    throw Error("Expected one TVmaze incident");
  }
  const restored = records.map((_, i) => ({
    trackedList: "tracked-" + i + "-episodes",
    observedAt: "2026-11-27T17:00:00Z",
  }));
  strictEqual(trackedIncidents([...records, restored[0]])[0].affected.length, 19);
  strictEqual(trackedIncidents([...records, ...restored]).length, 0);
  const retryAt = new Date(Date.now() + 3600000).toISOString();
  strictEqual(trackedIncidents(records, retryAt)[0].nextProbeAt, retryAt);
  strictEqual(trackedIncidents([], retryAt)[0].kind, "rate-limit");
  strictEqual(sourceFailure("429 https://private.invalid/key"), "rate-limit");
  strictEqual(sourceFailure("Missing API key"), "credentials");
  strictEqual(sourceFailure("HTTP 403"), "credentials");
  strictEqual(sourceFailure("stopped"), "unavailable");
});
