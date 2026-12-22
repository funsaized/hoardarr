/** Fictional, schema-checked resources. Only install the writer in a new offline demo. */
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
import { digest, pickIdentity } from "../../extensions/models/_lib/briefs.ts";
import { fingerprint } from "../../extensions/models/_lib/requests.ts";
import { libraryItemId } from "../../extensions/models/_lib/catalog_identity.ts";
import { messageId } from "../../extensions/models/_lib/inbox.ts";
import { readConfig } from "../../src/config.ts";
import { jsonCommand } from "../../src/swamp.ts";

export const session = "40000000-0000-4000-8000-000000000001";
const id = (i: number) => libraryItemId(session, "test-" + i);
const episode = (i: number) => ({
  tmdbEpisodeId: 100 + i,
  showTmdbId: 81,
  showName: "North Quay",
  seasonNumber: 1 + Math.floor((i - 1) / 60),
  episodeNumber: 1 + (i - 1) % 60,
  episodeTitle: "Harbour " + i,
  airDate: "2026-02-08",
  category: "tv",
});
export const progress = [75, 7, 45, 100, 36, 12];
export const transferId = (i: number) => i.toString(16).repeat(40);
export const when = (epoch: number, i: number) => new Date(epoch - i * 60000).toISOString();
export const urgent = "The Glass Orchard";
export const briefId = id(1);
const title = (i: number) => i === 1 ? "白夜 · A Quiet Winter" : "Archive " + i;
const manifest = (i: number) =>
  createHash("sha256").update(digest([i]) + "  Evening.mkv\n").digest("hex");
const projection = {
  "movie-catalog": "hoardarr/movie-catalog",
  "episode-catalog": "hoardarr/episode-catalog",
  requests: "@funsaized/hoardarr/requests",
  pipeline: "@funsaized/hoardarr/pipeline",
  artwork: "@funsaized/hoardarr/artwork",
};
type Model = keyof typeof projection;
type Row = [string, string, object];

export function* records(model: Model, count: number, epoch: number, jpeg: string): Generator<Row> {
  const episodes = 120, movies = count - episodes, now = when(epoch, 0);
  const target = (i: number) => "m-" + i;
  const held = Math.floor(count * .536);
  const make = (i: number, active: boolean, delivered: boolean) => ({
    infoHash: active ? transferId(i) : null,
    releaseName: null,
    localPath: null,
    remotePath: delivered ? "demo/Archive-" + i : null,
    bytes: delivered ? 123456789 : null,
    sha256: delivered ? manifest(i) : null,
    status: active
      ? i === 4 ? "transfer-ready" : "downloading"
      : delivered
      ? "transferred"
      : "wanted",
    attempts: 1,
    noMatchReason: null,
    discoveredAt: now,
    completedAt: delivered ? when(epoch, i) : null,
    transferredAt: delivered ? when(epoch, i) : null,
    localCleanedAt: delivered ? when(epoch, i) : null,
    error: null,
  });
  if (model === "movie-catalog") {
    for (let i = 1; i <= movies; i++) {
      yield ["movie", "catalog-movie-" + i, {
        ...make(i, false, i <= held),
        tmdbId: i,
        title: title(i),
        year: 2019 + i % 7,
        ...(i === 1
          ? {
            previousDeliveries: Array.from({ length: 82 }, (_, j) => ({
              transferredAt: when(epoch, count + j + 1),
              archivedAt: now,
              status: "transferred",
              remotePath: "demo/earlier",
              sha256: digest([j]),
              bytes: 123456789,
            })),
          }
          : {}),
      }];
    }
  }
  if (model === "episode-catalog") {
    for (let i = 1; i <= episodes; i++) {
      yield ["episode", "catalog-episode-" + (100 + i), {
        ...make(i, i <= 6, false),
        ...episode(i),
      }];
    }
  }
  if (model === "pipeline") {
    for (let i = 1; i <= count; i++) {
      const n = i <= movies ? i : 100 + i - movies, movie = i <= movies;
      const key = movie ? target(n) : "e-" + n;
      yield ["catalogIdentity", "identity-" + key, {
        id: libraryItemId(session, key),
        catalogKey: key,
        kind: movie ? "movie" : "episode",
        aliases: [{ provider: "tmdb", value: String(n) }],
      }];
    }
    for (let i = 1; i <= held; i++) {
      const sha = manifest(i), bytes = 123456789;
      yield ["deliveryReceipt", "delivery-" + target(i) + "-" + (i === 1 ? 83 : 1) + "-" + sha, {
        item: target(i),
        receipt: {
          contractVersion: 1,
          key: String(i),
          provider: "local",
          destination: "demo/Archive-" + i,
          manifestSha256: sha,
          totalBytes: bytes,
          verifiedAt: when(epoch, i),
        },
        manifest: {
          key: String(i),
          mediaKind: "movie",
          stagingDir: "demo/staging",
          totalBytes: bytes,
          aggregateSha256: sha,
          libraryRelativeDir: "Archive-" + i,
          entries: [
            { relativePath: "Evening.mkv", bytes, sha256: digest([i]) },
          ],
        },
      }];
    }
    for (const [j, value] of progress.entries()) {
      yield ["transferObservation", "transfer-health-episode-" + (101 + j), {
        sample: {
          hash: transferId(j + 1),
          session,
          observedAt: epoch - 2000,
          active: true,
          networkReady: true,
          metadataReady: true,
          bytes: value * 1e7,
          total: 1e9,
        },
        decision: j === 3 ? "progress" : "stall",
        idleMs: 7200000,
        lastProgressAt: epoch - 7202000,
        events: [{ at: epoch - 7202000, until: epoch - 2000, count: 60, decision: "stall" }],
      }];
    }
    yield ["releaseSwitch", "switch-e-105", {
      key: "e-105",
      attemptId: id(87),
      oldHash: transferId(5),
      oldName: "North Quay",
      candidate: {
        infoHash: "f".repeat(40),
        name: "Alternate",
        sizeBytes: 1e9,
        rank: 1,
        selectedAt: now,
      },
      session,
      bytes: 360000000,
      owner: id(92),
      createdAt: now,
      updatedAt: now,
      partial: null,
      phase: "retained",
    }];
    yield ["feedBudget", "feed-budget-current", { remaining: 7 }];
  }
  if (model === "artwork") {
    const sha = createHash("sha256").update(Uint8Array.fromBase64(jpeg)).digest("hex");
    yield ["image", "image-" + sha, { jpeg, digest: sha }];
    for (let i = 1; i <= Math.min(movies, 400); i++) {
      yield ["artwork", "artwork-" + target(i), {
        subject: target(i),
        source: "https://image.tmdb.org/t/p/w185/fictional.jpg",
        role: "poster",
        language: null,
        digest: sha,
        thumbnail: sha,
        width: 32,
        height: 48,
        override: false,
        checkedAt: now,
        attribution: "Fixture",
        creditUrl: "https://example.org/fixture",
        terms: "https://example.org/terms",
      }];
    }
  }
  if (model === "requests") {
    for (let i = 1; i <= 37; i++) {
      const tv = i <= 2, mid = "r-" + digest(["fixture", i]);
      const media = tv
        ? { mediaKind: "tv" as const, tmdbId: 81, title: "North Quay", year: 2026 }
        : {
          mediaKind: "movie" as const,
          tmdbId: i,
          title: title(i),
          originalTitle: "Frühling " + i,
          year: 2019 + i % 7,
        };
      const intent = {
        media,
        category: "tv" as const,
        selection: i === 1
          ? { scope: "follow" as const }
          : tv
          ? { scope: "through-finale" as const, season: 1 }
          : { scope: "movie" as const },
      };
      yield ["request", "request-" + mid, {
        id: mid,
        fingerprint: fingerprint(intent),
        acceptedAt: when(epoch, i + 500),
        resolutionId: id(200 + i),
        intent,
        text: "Track " + media.title,
        targets: tv
          ? Array.from({ length: i === 1 ? 120 : 60 }, (_, j) => ({
            mediaKind: "episode",
            ...episode(j + 1),
            discoveredAt: now,
          }))
          : [{ ...media, discoveredAt: now, releaseDate: null, overview: null }],
        expandedAt: now,
        ingestedAt: now,
        error: null,
        nextResolutionAt: null,
      }];
    }
    for (let j = 0; j < 180; j++) {
      const key = "turn-" + j, mid = messageId("board", key);
      yield ["message", mid, {
        id: mid,
        actor: "board",
        input: { key, text: "Review the fixture " + j },
        createdAt: when(epoch, j),
        claim: null,
        reply: j
          ? { kind: "answer", text: "Archived conversation " + j }
          : { kind: "question", text: urgent, choices: ["First edition", "Second edition"] },
        requestId: null,
        answeredBy: null,
        dispatch: null,
      }];
    }
    const brief = {
      id: briefId,
      owner: "installation",
      actor: "board",
      revision: 1,
      changedAt: now,
      paused: false,
      settings: {
        text: "Three short mysteries",
        cadence: "friday",
        timezone: "America/New_York",
        region: "US",
        genres: ["Mystery"],
        preferences: [],
        exclude: [],
        limit: 3,
        acquisition: "suggestions",
      },
    };
    yield ["brief", "brief-" + briefId, brief];
    for (let k = 0; k < 16; k++) {
      const rid = digest(["fixture-run", k]);
      yield ["briefRun", "brief-run-" + rid, {
        id: rid,
        brief,
        occurrence: "manual-" + id(700 + k),
        state: "complete",
        createdAt: when(epoch, k + 1),
        deadline: now,
        finishedAt: when(epoch, k),
        queuedBy: "board",
        picks: [1, 2, 3].map((i) => {
          const info = {
            title: i === 1 ? title(i) : "The Silent Wharf " + (k * 3 + i),
            year: 2019 + i % 7,
          };
          return {
            ...info,
            tmdbId: i === 1 ? 1 : 100000 + k * 3 + i,
            id: pickIdentity({ ...info, genres: [], evidence: [] }),
            local: i === 1,
            eligible: i !== 1,
            unknowns: [],
            matched: ["Mystery"],
            minutes: 90,
            genres: ["Mystery"],
            evidence: [{
              url: "https://example.org/pick",
              retrievedAt: now,
              claims: ["identity", "runtime"],
            }],
          };
        }),
      }];
    }
  }
}

// The extension inherits each existing behavior's resource schemas and Swamp lock.
// Keep the one-use method and its random guard outside every shipped bundle.
export function extension(type: string, repo: string, guard: string, timestampFile?: string) {
  return `import {z} from "npm:zod@4.5.1";
export const extension = {
  type:${JSON.stringify(type)},
  methods:[{seedOwnerQualification:{
    description:"One batch of fictional owner board records",
    arguments:z.object({guard:z.string(),rows:z.array(z.tuple([z.string(),z.string(),z.record(z.string(),z.unknown())])).min(1).max(1000)}),
    async execute({guard,rows},ctx) {
      if(ctx.repoDir!==${JSON.stringify(repo)} || guard!==${
    JSON.stringify(guard)
  }) throw Error("Wrong demo");
      const dataHandles=[];
      for (const [spec,name,value] of rows) dataHandles.push(await ctx.writeResource(spec,name,value));
      ${
    timestampFile
      ? `await Deno.writeTextFile(${
        JSON.stringify(timestampFile)
      },String(Date.now()),{createNew:true,mode:0o600});`
      : ""
  }
      return {dataHandles};
    },
  }}],
};`;
}
export async function batch(repo: string, model: Model, guard: string, rows: unknown[]) {
  try {
    const run = await jsonCommand<{ status: string }>(
      ["behavior", "run", model, "seedOwnerQualification", "--stdin"],
      repo,
      JSON.stringify({ guard, rows }),
    );
    assert.equal(run.status, "succeeded");
  } catch (e) {
    const report = await jsonCommand([
      "report",
      "get",
      "@swamp/method-summary",
      "--model",
      model,
    ], repo)
      .catch(() => null);
    console.error("Seed report", model, report ? Object.keys(report) : "unavailable");
    throw e;
  }
}
export async function seed(repo: string, count: number, epoch: number, jpeg: string) {
  assert.equal(repo, resolve(repo));
  assert.equal(await Deno.realPath(repo), repo);
  assert([500, 5000].includes(count));
  const config = await readConfig(repo + "/hoardarr.yaml");
  assert(config.profile === "demo" && !config.guest);
  assert(Object.values(config.providers).every((p) => ["fixture", "local"].includes(p)));
  assert(Object.values(config.paths).every((p) => p.startsWith(repo + "/payload/")));
  const guard = crypto.randomUUID();
  const { results } = await jsonCommand<{ results: unknown[] }>(
    ["data", "query", "true", "--select", "id", "--limit", "1"],
    repo,
  );
  assert.equal(results.length, 0, "Only an empty demo can be seeded");
  const installed: string[] = [];
  try {
    for (const [model, type] of Object.entries(projection)) {
      const path = repo + "/extensions/models/seed_" + model.replaceAll("-", "_") + ".ts";
      await Deno.writeTextFile(path, extension(type, repo, guard), {
        createNew: true,
        mode: 0o600,
      });
      installed.push(path);
    }
    for (const [model, type] of Object.entries(projection)) {
      const desc = await jsonCommand<{ methods: { name: string }[] }>(
        ["behavior", "type", "describe", type],
        repo,
      );
      assert(desc.methods.some((m) => m.name === "seedOwnerQualification"), model);
      const rows = [...records(model as Model, count, epoch, jpeg)];
      const start = performance.now();
      // One fan-out invocation per bounded input frame.
      for (let i = 0; i < rows.length; i += 1000) {
        await batch(repo, model as Model, guard, rows.slice(i, i + 1000));
      }
      console.log(model, rows.length, Math.round(performance.now() - start));
    }
  } finally {
    for (const path of installed) await Deno.remove(path);
  }
}
if (import.meta.main) {
  const [repo, count, epoch, image] = Deno.args;
  await seed(repo, Number(count), Number(epoch), (await Deno.readFile(image)).toBase64());
}
