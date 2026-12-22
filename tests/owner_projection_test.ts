import {
  deliveryEvents,
  rejectionSummary,
  sourceFailure,
  transfers,
} from "../src/owner/projection.ts";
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
Deno.test("catalog rejection details disclose only policy codes", () => {
  if (
    rejectionSummary("no-acceptable-release: low-seeders,private-locator,year-mismatch") !==
      "low-seeders, year-mismatch"
  ) throw Error("Unexpected rejection details");
});

import { reviewRows } from "../src/owner/reviews.ts";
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

import { changes, logText, stepEvents } from "../src/owner/feed.ts";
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

import { journalEntry } from "../src/owner/journal.ts";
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
  const { reviewRows, trackedIncidents } = await import("../src/owner/reviews.ts");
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
