import {
  episodeRevision,
  Resolution,
  resolveAttention,
} from "../extensions/models/_lib/attention.ts";
import { trackedKey } from "../extensions/models/_lib/tracked_tv.ts";
import type { RecordData, RunResult } from "../extensions/models/_lib/runtime.ts";
import { deepStrictEqual, rejects } from "node:assert/strict";

Deno.test("Swamp can pass pipeline globals alongside resolution arguments", () => {
  const command = { action: "retry", target: "m-1", revision: "2026-11-25T18:00:00.000Z" };
  const parsed = Resolution.parse({ movies: "movie-catalog", batchLimit: 10, ...command });
  if (JSON.stringify(parsed) !== JSON.stringify(command)) throw Error("Unexpected command fields");
});

Deno.test("review decisions validate current evidence before writing and release the owner", async () => {
  const tracked = { name: "Orbit", tmdbId: 20, category: "tv" as const },
    review = "review-" + trackedKey(tracked) + "-episodes";
  const episode = {
    id: 31,
    name: "Lift",
    season: 1,
    number: 2,
    type: "regular",
    airdate: "2026-03-04",
    airstamp: "2026-03-04T04:00:00Z",
  };
  const records: Record<string, RecordData[]> = {
    episodeList: [{
      name: review.slice(7),
      attributes: {
        tracked,
        show: { id: 10, name: "Orbit", premiered: null, externals: { imdb: null, thetvdb: null } },
        episodes: [episode],
        observedAt: "2026-03-04T10:00:00Z",
      },
    }],
    episodeReview: [{
      name: review,
      attributes: { provider: "tvmaze", ids: [31], entityType: "episode" },
    }],
    operatorDecision: [],
  };
  const methods: string[] = [];
  const ctx = {
    repoDir: ".",
    signal: new AbortController().signal,
    globalArgs: {
      episodes: "episode-catalog",
      movies: "movie-catalog",
      downloadProvider: "torlink",
      trackedShows: [tracked],
    },
    readModelData: (_name: string, spec?: string) => Promise.resolve(records[spec ?? ""] ?? []),
    runModel: (call: { method: string }): Promise<RunResult> => {
      methods.push(call.method);
      return Promise.resolve({ ok: true, resources: [] });
    },
    writeResource: (spec: string, name: string, attributes: Record<string, unknown>) => {
      records[spec].push({ name, attributes });
      return Promise.resolve({ name });
    },
  };
  const input = {
    action: "exclude" as const,
    target: review,
    candidate: 31,
    revision: episodeRevision(10, episode),
  };
  let rejected = false;
  try {
    await resolveAttention({ ...input, revision: "expired" }, ctx, async () => {});
  } catch {
    rejected = true;
  }
  if (!rejected || records.operatorDecision.length !== 0) throw Error("Stale review was accepted");
  await resolveAttention(input, ctx, async () => {});
  await resolveAttention(input, ctx, async () => {});
  if (
    Number(records.operatorDecision.length) !== 1 ||
    methods.join() !== "acquire,release,acquire,release,acquire,release"
  ) throw Error("Duplicate decision or leaked lease");
  await rejects(
    () => resolveAttention({ ...input, action: "link", match: 2 }, ctx, async () => {}),
    /decision changed/,
  );
  records.operatorDecision = [];
  records.episode = [{ name: "catalog-episode-2", attributes: { tvmazeEpisodeId: 31 } }];
  await rejects(() => resolveAttention(input, ctx, async () => {}), /decision changed/);
  if (
    records.operatorDecision.length ||
    methods.slice(-4).join() !== "acquire,release,acquire,release"
  ) throw Error("Competing answer was accepted");
});

Deno.test("direct transfer and retry commands recheck claims, journal holds, deadlines and budget under the lease", async () => {
  const hash = "e".repeat(40), other = "a".repeat(40);
  const at = "2026-06-10T11:00:00.000Z", later = "2026-06-11T11:00:00.000Z";
  const episode = { catalogId: 4, status: "downloading", infoHash: hash, attempts: 1 };
  const records: Record<string, RecordData[]> = {
    episode: [{ name: "episode-4", attributes: episode }],
    movie: [{ name: "movie-1", attributes: { catalogId: 1, infoHash: hash.toUpperCase() } }],
    searchState: [{
      name: "searchState-current",
      attributes: {
        attempts: { "4": { outcome: "no-match", searchedAt: at, nextSearchAt: later } },
      },
    }],
  };
  const calls: string[] = [];
  let paused = true;
  const session = crypto.randomUUID();
  let before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
  const ctx = {
    repoDir: ".",
    signal: new AbortController().signal,
    globalArgs: {
      episodes: "episodes",
      movies: "movies",
      downloadProvider: "torlink",
      expectedInterface: "test0",
      maxMovieAttempts: 3,
      maxEpisodeAttempts: 2,
    },
    readModelData: (_name: string, spec?: string) => Promise.resolve(records[spec ?? ""] ?? []),
    runModel: (call: { method: string }): Promise<RunResult> => {
      calls.push(call.method);
      if (call.method === "invoke") paused = false;
      return Promise.resolve({
        ok: true,
        resources: call.method === "sampleTransfers"
          ? [{
            name: "telemetry-current",
            attributes: {
              telemetrySession: session,
              capturedAt: new Date().toISOString(),
              network: { online: true, interface: "test0", address: "192.0.2.1" },
              torrents: [{ infoHash: hash, status: paused ? "paused" : "downloading" }],
              ...(paused ? before : after),
            },
          }]
          : [],
      });
    },
    writeResource: (spec: string, name: string) => {
      calls.push(spec);
      return Promise.resolve({ name });
    },
  };
  const control = (action: "resume" | "retry" | "recheck") =>
    resolveAttention(
      {
        target: "e-4",
        action,
        revision: action === "retry" ? at : hash,
      },
      ctx,
      async () => {
        calls.push("checked");
      },
    );
  const blocked = async (action: "resume" | "retry" | "recheck") => {
    calls.length = 0;
    await rejects(() => control(action));
    deepStrictEqual(calls, ["acquire", "release"]);
  };
  await blocked("resume");
  await blocked("recheck");
  records.movie = [];
  records.releaseSwitch = [{
    name: "switch-m-1",
    attributes: {
      key: "m-1",
      phase: "adding",
      oldHash: other,
      candidate: { infoHash: hash },
    },
  }];
  await blocked("resume");
  records.releaseSwitch[0].attributes = { key: "e-4", phase: "prepared", oldHash: hash };
  await blocked("recheck");
  records.releaseSwitch = [];
  const change = (overrides: Record<string, unknown>) =>
    records.episode[0].attributes = { ...episode, ...overrides };
  for (const error of ["identity-mismatch", "ambiguous-episode-coverage"]) {
    change({ status: "failed", error });
    await blocked("resume");
    await blocked("retry");
  }
  change({ status: "wanted", copyRequestedAt: later });
  await blocked("retry");
  change({ status: "failed", attempts: 2 });
  await blocked("retry");
  calls.length = 0;
  change({ status: "failed" });
  await control("retry");
  deepStrictEqual(calls, ["acquire", "searchState", "operatorDecision", "release"]);
  change({});
  for (
    before of [
      { capturedAt: at },
      { capturedAt: new Date(Date.now() - 16000).toISOString() },
      { network: { online: true, interface: "test0", address: null } },
      { telemetrySession: undefined },
      { network: { online: true, interface: "wrong0" } },
      { recoveryBlock: "storage" },
      { torrents: [{ infoHash: hash, status: "paused", recovery: "isolated" }] },
    ]
  ) {
    calls.length = 0;
    await rejects(() => control("resume"));
    deepStrictEqual(calls, ["acquire", "sampleTransfers", "release"]);
  }
  before = {};
  for (
    after of [{ telemetrySession: crypto.randomUUID() }, { capturedAt: at }, {
      network: { online: false, interface: "test0" },
    }, { torrents: [{ infoHash: hash, status: "paused" }] }]
  ) {
    calls.length = 0;
    paused = true;
    await rejects(() => control("resume"));
    deepStrictEqual(calls, ["acquire", "sampleTransfers", "invoke", "sampleTransfers", "release"]);
  }
  after = {};
  paused = true;
  calls.length = 0;
  await control("resume");
  deepStrictEqual(calls, [
    "acquire",
    "sampleTransfers",
    "invoke",
    "sampleTransfers",
    "operatorDecision",
    "release",
  ]);
  calls.length = 0;
  await rejects(() => control("resume"), /changed/);
  deepStrictEqual(calls, ["acquire", "sampleTransfers", "release"]);
});
