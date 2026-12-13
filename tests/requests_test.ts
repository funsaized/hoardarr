import { Message, messageId } from "../extensions/models/_lib/inbox.ts";
import { BriefRun, digest } from "../extensions/models/_lib/briefs.ts";
import { validateRequestOptions } from "../src/requests.ts";
import { deepStrictEqual, throws } from "node:assert";
import { model as requests } from "../extensions/models/requests.ts";
import { model as fixture } from "../extensions/models/fixture_provider.ts";
import { model as movies } from "../extensions/models/movie_catalog.ts";
import { model as episodes } from "../extensions/models/episode_catalog.ts";
import { model as pipeline } from "../extensions/models/pipeline.ts";
import { model as archives } from "../extensions/models/archives.ts";
import { model as coordinator } from "../extensions/models/coordinator.ts";
import {
  fingerprint,
  type MediaRequest,
  prioritizeRequests,
  recordRequestService,
  requestId,
  requestProgress,
  RequestSchema,
  targetKey,
  validateTargets,
} from "../extensions/models/_lib/requests.ts";
import {
  expandTargets,
  requestTargets,
  resolveTitle,
  tmdbReader,
} from "../extensions/models/_lib/request_metadata.ts";
import { assert, payload, rejects, temporary } from "./helpers.ts";
import { inhibitAdmissions } from "../src/maintenance.ts";
import { withOperatorGate } from "../extensions/models/_lib/runtime.ts";

type Row = Record<string, unknown>;
type Engine = {
  type: string;
  globalArguments: { parse(value: unknown): unknown };
  resources: Record<string, { schema: { parse(value: unknown): unknown } }>;
  methods: Record<
    string,
    {
      arguments: { parse(value: unknown): unknown };
      execute(args: unknown, ctx: unknown): Promise<{ dataHandles: { name: string }[] }>;
    }
  >;
};
function harness(root: string, libraryRoot?: string) {
  const engines = {
    requests,
    archives,
    "request-metadata": fixture,
    "movie-catalog": movies,
    "episode-catalog": episodes,
    pipeline,
    coordinator,
  } as unknown as Record<string, Engine>;
  const stores = new Map<string, Map<string, { spec: string; attributes: Row }>>();
  const store = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };
  let interruptIngest = false, failAfter = "";
  const run = async (name: string, method: string, args: unknown = {}) => {
    const engine = engines[name], operation = engine.methods[method];
    const context = {
      repoDir: root,
      modelId: name,
      modelType: engine.type,
      signal: new AbortController().signal,
      globalArgs: engine.globalArguments.parse(
        name === "pipeline"
          ? { requestModel: "requests", movieEnabled: false, libraryRoot }
          : name === "archives"
          ? { libraryRoot }
          : name === "request-metadata"
          ? { stagingRoot: root }
          : name === "episode-catalog"
          ? { shows: [] }
          : {},
      ),
      logger: { info() {}, warning() {} },
      readResource: async (key: string) =>
        structuredClone(store(name).get(key)?.attributes ?? null),
      readModelData: async (definition: string, spec?: string) =>
        [...store(definition)].filter(([, r]) => !spec || r.spec === spec).map(([name, r]) => ({
          name,
          attributes: structuredClone(r.attributes),
        })),
      writeResource: async (spec: string, key: string, value: Row) => {
        const parsed = engine.resources[spec].schema.parse(value) as Row;
        store(name).set(key, { spec, attributes: structuredClone(parsed) });
        if (name === "requests" && failAfter === spec) {
          failAfter = "";
          throw Error("Simulated process exit after writing " + spec);
        }
        return { name: key };
      },
      dataRepository: {
        findAllForModel: async () =>
          [...store(name)].map(([name, r]) => ({ name, tags: { specName: r.spec } })),
        getContent: async (_type: string, _id: string, key: string) =>
          new TextEncoder().encode(JSON.stringify(store(name).get(key)?.attributes)),
      },
      runModel: async (
        { definition, method, arguments: args }: {
          definition: string;
          method: string;
          arguments?: unknown;
        },
      ) => {
        try {
          const result = await run(definition, method, args);
          if (method === "ingest" && definition === "episode-catalog" && interruptIngest) {
            interruptIngest = false;
            throw new Error("Simulated process loss after catalog writes");
          }
          return {
            ok: true,
            resources: result.dataHandles.map(({ name }) => ({
              name,
              attributes: structuredClone(store(definition).get(name)!.attributes),
            })),
          };
        } catch (error) {
          return { ok: false, error: { message: String(error) } };
        }
      },
    };
    // The pinned Swamp runtime validates merged global and method arguments.
    return await operation.execute(
      operation.arguments.parse({ ...(context.globalArgs as Row), ...(args as Row) }),
      context,
    );
  };
  const owner = crypto.randomUUID();
  const request = (key: string) =>
    RequestSchema.parse(store("requests").get(`request-${requestId(key)}`)!.attributes);
  async function submit(key: string, scope = "movie", extra: Row = {}) {
    const resolutionId = crypto.randomUUID();
    await run("requests", "resolve", {
      resolutionId,
      query: scope === "movie" ? "Hoardarr Requested" : "Hoardarr Fixture Series",
      mediaKind: scope === "movie" ? "movie" : "tv",
    });
    const args = {
      resolutionId,
      tmdbId: scope === "movie" ? 3 : 1,
      selection: { scope, ...extra },
      idempotencyKey: key,
      text: `Get ${key}`,
    };
    await run("requests", "submit", args);
    return args;
  }
  async function expand(id?: string) {
    await run("requests", "plan", { owner, requestId: id });
    const pending = store("requests").get("pending-current")!.attributes.requests as unknown[];
    if (pending.length) await run("request-metadata", "requestTargets", { requests: pending });
    await run("requests", "ingest", { owner, requestId: id });
  }
  return {
    run,
    store,
    submit,
    request,
    expand,
    owner,
    interruptAfter: (spec: string) => failAfter = spec,
    interrupt: () => {
      interruptIngest = true;
    },
  };
}

Deno.test("a saved movie resolves and becomes a request target without metadata calls", () =>
  temporary(async (root) => {
    const h = harness(root);
    h.store("movie-catalog").set("movie-3", {
      spec: "movie",
      attributes: { tmdbId: 3, title: "Hoardarr Requested", year: 2023, status: "wanted" },
    });
    await h.run("coordinator", "acquire", { owner: h.owner });
    await h.submit("saved-movie");
    await h.expand(requestId("saved-movie"));
    const request = h.request("saved-movie");
    assert(request.ingestedAt);
    deepStrictEqual(request.targets?.map(targetKey), ["m-3"]);
    deepStrictEqual(h.store("request-metadata").size, 0);
  }));

Deno.test("request intake is idempotent, candidate-bound and safe while a media owner is active", () =>
  temporary(async (root) => {
    const h = harness(root);
    await h.run("coordinator", "acquire", { owner: h.owner });
    const args = await h.submit("arrival");
    await h.run("requests", "submit", args);
    h.store("requests").delete(`resolution-${args.resolutionId}`);
    await h.run("requests", "submit", args);
    assert([...h.store("requests").values()].filter((r) => r.spec === "request").length === 1);
    await rejects(() => h.run("requests", "submit", { ...args, tmdbId: 999 }));
    const tv = await h.submit("tv", "series");
    await rejects(() => h.run("requests", "submit", { ...tv, idempotencyKey: "arrival" }));
    assert(h.store("movie-catalog").size === 0 && h.store("episode-catalog").size === 0);
    await withOperatorGate(root, true, async () => {
      const module = new URL("../extensions/models/_lib/runtime.ts", import.meta.url).href;
      const result = await new Deno.Command(Deno.execPath(), {
        args: [
          "eval",
          `import { withOperatorGate } from ${JSON.stringify(module)}; await withOperatorGate(${
            JSON.stringify(root)
          }, false, async () => {});`,
        ],
        stdout: "null",
        stderr: "piped",
      }).output();
      assert(
        !result.success && new TextDecoder().decode(result.stderr).includes("installation gate"),
        `Child exit ${result.code}: ${new TextDecoder().decode(result.stderr)}`,
      );
    });
    await inhibitAdmissions(root, "test maintenance");
    await rejects(() => h.submit("paused"));
  }));

Deno.test("all request scopes freeze exact memberships without leaking automatic discoveries", () =>
  temporary(async (root) => {
    const h = harness(root);
    for (
      const [scope, extra, count] of [
        ["movie", {}, 1],
        ["episode", { season: 1, episode: 2 }, 1],
        ["season", { season: 1 }, 3],
        ["series", {}, 5],
        ["latest", {}, 1],
        ["remaining", {}, 5],
      ] as const
    ) {
      await h.submit(scope, scope, extra);
      await h.run("coordinator", "acquire", { owner: h.owner });
      await h.expand(requestId(scope));
      assert(h.request(scope).targets?.length === count);
      await h.run("coordinator", "release", { owner: h.owner });
    }
    deepStrictEqual(h.request("episode").targets?.map(targetKey), ["e-102"]);
    deepStrictEqual(h.request("latest").targets?.map(targetKey), ["e-202"]);
    assert(
      ![...h.store("request-metadata").keys()].some((k) =>
        /^(aired-episode|digital-release-movie)-/.test(k)
      ),
    );
    assert(
      [...h.store("episode-catalog").values()].filter((r) => r.spec === "episode").length === 5,
      "Overlapping requests share identities",
    );
    await rejects(() => h.submit("invalid", "episode", { season: 1 }));
    await rejects(() => h.submit("invalid2", "series", { season: 1 }));
  }));

Deno.test("interrupted request ingestion replays frozen membership and preserves existing progress", () =>
  temporary(async (root) => {
    const h = harness(root);
    await h.submit("series", "series");
    await h.run("coordinator", "acquire", { owner: h.owner });
    h.interrupt();
    await rejects(() => h.expand());
    assert(h.request("series").targets?.length === 5 && h.request("series").ingestedAt === null);
    const existing = h.store("episode-catalog").get("catalog-episode-2")!.attributes;
    existing.status = "downloading";
    existing.attempts = 2;
    existing.infoHash = "retained";
    await h.run("requests", "ingest", { owner: h.owner });
    assert(!!h.request("series").ingestedAt);
    assert(h.store("episode-catalog").get("catalog-episode-2")!.attributes.attempts === 2);
    assert(
      h.store("episode-catalog").get("catalog-episode-2")!.attributes.status === "downloading",
    );
    await rejects(() => h.run("requests", "ingest", { owner: crypto.randomUUID() }));
  }));

Deno.test("the control plan leaves shared and switching hashes alone, even across providers and letter case", () =>
  temporary(async (root) => {
    const h = harness(root), owner = h.owner;
    await h.submit("movie");
    await h.submit("episode", "episode", { season: 1, episode: 1 });
    await h.run("coordinator", "acquire", { owner });
    await h.expand();
    const movie = h.store("movie-catalog").get("catalog-movie-3")!.attributes;
    const episode = h.store("episode-catalog").get("catalog-episode-2")!.attributes;
    const hash = "a".repeat(40), other = "b".repeat(40);
    const control = async (rejected: string[], replacements: string[], stopped: string[] = []) => {
      await h.run("pipeline", "plan", { owner, phase: "observe" });
      const plan = h.store("pipeline").get("work-current")!.attributes;
      deepStrictEqual([plan.rejectedIds, plan.replacementIds, plan.stoppedIds], [
        rejected,
        replacements,
        stopped,
      ]);
    };
    Object.assign(episode, { status: "failed", error: "identity-mismatch", infoHash: hash });
    Object.assign(movie, {
      status: "failed",
      error: "release-replacement-pending",
      infoHash: other,
    });
    await control([hash], [other]);
    movie.infoHash = hash.toUpperCase();
    await control([], []);
    movie.infoHash = hash;
    await control([], []);
    movie.status = "seed-stopped";
    movie.error = null;
    await control([], []);
    movie.infoHash = other;
    await control([hash], [], [other]);
    const at = new Date().toISOString();
    const intent = {
      key: "m-12",
      oldName: "former",
      oldHash: other,
      owner,
      phase: "adding",
      bytes: 123,
      partial: null,
      session: crypto.randomUUID(),
      attemptId: crypto.randomUUID(),
      createdAt: at,
      updatedAt: at,
      candidate: {
        infoHash: hash,
        name: "alternate",
        sizeBytes: 230,
        rank: 1,
        selectedAt: at,
      },
    };
    h.store("pipeline").set("switch-m-12", { spec: "releaseSwitch", attributes: intent });
    await control([], []);
    intent.phase = "cancelled";
    await control([hash], [], [other]);
    episode.error = "ambiguous-episode-coverage";
    await control([], [], [other]);
    await h.run("coordinator", "release", { owner });
  }));

Deno.test("request movies remain eligible with automatic movies off and use durable search cooldown", () =>
  temporary(async (root) => {
    const h = harness(root);
    await h.submit("movie");
    await h.run("coordinator", "acquire", { owner: h.owner });
    await h.expand();
    await h.run("pipeline", "plan", { owner: h.owner, phase: "acquisition" });
    deepStrictEqual(
      (h.store("pipeline").get("work-current")!.attributes.queries as Row[]).map((q) => q.key),
      ["m-3"],
    );
    await h.run("pipeline", "select", {
      owner: h.owner,
      records: [{
        name: "search-current",
        attributes: { queries: [{ key: "m-3", ok: true, results: [] }] },
      }],
    });
    await h.run("pipeline", "plan", { owner: h.owner, phase: "acquisition" });
    deepStrictEqual(h.store("pipeline").get("work-current")!.attributes.queries, []);
    await h.submit("episode", "episode", { season: 1, episode: 1 });
    await h.expand();
    await h.run("pipeline", "plan", {
      owner: h.owner,
      phase: "acquisition",
      requestId: requestId("episode"),
    });
    deepStrictEqual(
      (h.store("pipeline").get("work-current")!.attributes.queries as Row[]).map((q) => q.key),
      ["e-2"],
    );
  }));

function sampleRequest(key = "series"): MediaRequest {
  const intent = {
    media: {
      mediaKind: "tv" as const,
      tmdbId: 1,
      title: "Fixture",
      year: 2026,
      url: "https://www.themoviedb.org/tv/1",
    },
    selection: { scope: "series" as const },
    category: "tv" as const,
  };
  return RequestSchema.parse({
    id: requestId(key),
    fingerprint: fingerprint(intent),
    acceptedAt: "2026-02-10T00:00:00.000Z",
    intent,
    text: "Get the series",
    resolutionId: crypto.randomUUID(),
    targets: null,
    expandedAt: null,
    ingestedAt: null,
    error: null,
    nextResolutionAt: null,
  });
}
const episode = (id: number, airDate = "2026-01-01") => ({
  mediaKind: "episode" as const,
  tmdbEpisodeId: id,
  showTmdbId: 1,
  showName: "Fixture",
  seasonNumber: 1,
  episodeNumber: id,
  episodeTitle: "Fixture",
  airDate,
  discoveredAt: "2026-02-10T00:00:00.000Z",
  category: "tv" as const,
});

Deno.test("request status distinguishes partial delivery, missing evidence, retry exhaustion and future episodes", () => {
  const r = { ...sampleRequest(), targets: [episode(1), episode(2)] };
  assert(requestProgress(r, [], []).status === "queued");
  assert(requestProgress(r, [], [{ tmdbEpisodeId: 1, status: "transferred" }]).delivered === 0);
  const delivered = {
    tmdbEpisodeId: 1,
    status: "transferred",
    remotePath: "/library/1",
    sha256: "a".repeat(64),
    transferredAt: "2026-02-10T00:00:00.000Z",
  };
  assert(requestProgress(r, [], [delivered]).status === "partial");
  assert(
    requestProgress(r, [], [delivered, { ...delivered, tmdbEpisodeId: 2 }]).status === "fulfilled",
  );
  assert(
    requestProgress(r, [], [{ tmdbEpisodeId: 2, status: "failed", attempts: 3 }]).status ===
      "blocked",
  );
  assert(requestProgress({ ...r, targets: [] }, [], []).status === "unavailable");
  assert(
    requestProgress({ ...r, targets: [episode(1, "2099-01-01")] }, [], [])
      .counts["awaiting-air-date"] === 1,
  );
  assert(requestProgress(sampleRequest(), [], []).total === null);
});

Deno.test("request priority is bounded, rotates requests and preserves automatic work with a one-slot budget", () => {
  const a = { ...sampleRequest("a"), targets: [episode(1), episode(2), episode(3)] };
  const b = { ...sampleRequest("b"), targets: [episode(4)] };
  const available = [1, 2, 3, 4, 5, 6].map((id) => ({ key: `e-${id}` }));
  const chosen = prioritizeRequests(available, [a, b], 4);
  assert(chosen.filter((r) => ["e-5", "e-6"].includes(r.key)).length === 2);
  assert(chosen.some((r) => r.key === "e-4"));
  const first = prioritizeRequests(available, [a, b], 1);
  const state = recordRequestService(
    { search: {}, submit: {} },
    "search",
    first.map((r) => r.key),
    [a, b],
    "2026-02-11T00:00:00.000Z",
  );
  assert(prioritizeRequests(available, [a, b], 1, state.search, state.searchLane)[0].key === "e-5");
  deepStrictEqual(prioritizeRequests(available, [a, b], 4, {}, undefined, b.id), [{ key: "e-4" }]);
});

Deno.test("metadata expansion is atomic per request, respects acceptance cutoff, and never guesses identity", async () => {
  const r = sampleRequest(), saved: Row[] = [];
  const get = async (path: string): Promise<unknown> => {
    if (path === "/tv/1") {
      return {
        id: 1,
        name: "Fixture",
        seasons: [{ season_number: 0 }, { season_number: 1 }, { season_number: 2 }],
      };
    }
    if (path.endsWith("/1")) {
      return {
        episodes: [{
          id: 1,
          name: "Episode",
          season_number: 1,
          episode_number: 1,
          air_date: "2026-01-01",
        }],
      };
    }
    throw new Error("TMDB HTTP 503");
  };
  await requestTargets({ requests: [r] }, {
    globalArgs: {},
    signal: new AbortController().signal,
    writeResource: async (_spec, name, row) => {
      saved.push(row);
      return { name };
    },
  }, get);
  assert(saved[0].ok === false);
  deepStrictEqual(saved[0].targets, []);
  const complete = await expandTargets(
    r,
    async (path) =>
      path === "/tv/1" ? { id: 1, name: "Fixture", seasons: [{ season_number: 1 }] } : {
        episodes: [{ id: 1, season_number: 1, episode_number: 1, air_date: "2026-01-01" }, {
          id: 2,
          season_number: 1,
          episode_number: 2,
          air_date: "2026-03-01",
        }],
      },
  );
  assert(complete.length === 1);
  await rejects(() => validateTargets(r, [episode(1, "2026-03-01")]));
  await rejects(() => validateTargets(r, [{ ...episode(1), showTmdbId: 7 }]));
  await rejects(() => validateTargets(r, [episode(1), episode(1)]));
});

Deno.test("metadata lookup retains ambiguity, applies year hints and redacts credential-bearing fetch errors", async () => {
  const saved: Row[] = [];
  const ctx = {
    globalArgs: { apiKey: "private-api-key" },
    signal: new AbortController().signal,
    writeResource: async (_spec: string, name: string, row: Row) => {
      saved.push(row);
      return { name };
    },
  };
  const get = async () => ({
    results: [{ id: 1, title: "Example", release_date: "2000-01-01" }, {
      id: 2,
      title: "Example",
      release_date: "2020-01-01",
    }],
  });
  await resolveTitle(
    { resolutionId: crypto.randomUUID(), query: "Example", mediaKind: "movie" },
    ctx,
    get,
  );
  assert((saved[0].candidates as unknown[]).length === 2);
  await resolveTitle(
    { resolutionId: crypto.randomUUID(), query: "Example", mediaKind: "movie", year: 2020 },
    ctx,
    get,
  );
  assert((saved[1].candidates as Row[])[0].tmdbId === 2);
  try {
    await tmdbReader(
      ctx,
      (() => {
        throw new Error("https://example/?api_key=private-api-key");
      }) as typeof fetch,
    )("/movie/1");
    throw new Error("Expected failure");
  } catch (error) {
    assert(!String(error).includes("private-api-key"));
  }
});

Deno.test("a fresh archived movie request preserves earlier fulfillment and needs a new delivery", () =>
  temporary(async (root) => {
    const h = harness(root);
    await h.run("coordinator", "acquire", { owner: h.owner });
    await h.submit("original");
    await h.expand();
    const entry = h.store("movie-catalog").get("catalog-movie-3")!;
    Object.assign(entry.attributes, {
      status: "transferred",
      transferredAt: "2025-03-01T00:00:00.000Z",
      archivedAt: "2025-04-01T00:00:00.000Z",
      sha256: "a".repeat(64),
      remotePath: "/library/fixture",
    });
    await h.submit("again", "movie", { downloadAgain: true });
    await h.expand();
    await h.expand();
    const current = h.store("movie-catalog").get("catalog-movie-3")!.attributes;
    assert(current.status === "wanted" && (current.previousDeliveries as Row[]).length === 1);
    assert(requestProgress(h.request("original"), [current], []).status === "fulfilled");
    assert(requestProgress(h.request("again"), [current], []).status === "queued");
    assert(
      requestProgress(h.request("again"), [{
        ...current,
        status: "transferred",
        sha256: "b".repeat(64),
        remotePath: "/library/new",
        transferredAt: new Date().toISOString(),
      }], []).status === "fulfilled",
    );
  }));

for (const archiveFirst of [true, false]) {
  Deno.test(
    "wrong movie recovery with archive " + (archiveFirst ? "before" : "after") + " report",
    () =>
      temporary(async (root) => {
        const library = root + "/library", wrong = "a".repeat(40), alternate = "b".repeat(40);
        const h = harness(root, library);
        await h.run("coordinator", "acquire", { owner: h.owner });
        await h.submit("wrong-copy");
        await h.expand();
        await h.run("coordinator", "release", { owner: h.owner });
        const dir = library + "/Movie";
        const file = await payload(root);
        await Deno.mkdir(dir, { recursive: true });
        await Deno.copyFile(file.stagingDir + "/movie.mkv", dir + "/movie.mkv");
        h.store("media-files").set("manifest-3", { spec: "manifest", attributes: { ...file } });
        const current = () => h.store("movie-catalog").get("catalog-movie-3")!.attributes;
        const search = {
          searchedAt: "2025-02-28T08:00:00.000Z",
          nextSearchAt: "2025-03-01T08:00:00.000Z",
          outcome: "no-match",
        };
        const progress = () =>
          requestProgress(h.request("wrong-copy"), [current()], [], { "m-3": search });
        assert(progress().items[0].nextSearchAt === search.nextSearchAt);
        Object.assign(current(), {
          status: "transferred",
          transferredAt: "2025-03-01T00:00:00.000Z",
          localCleanedAt: "2025-03-01T01:00:00.000Z",
          remotePath: dir,
          infoHash: wrong,
          sha256: file.aggregateSha256,
        });
        const report = (hash: string) =>
          h.run("pipeline", "replaceMovieRelease", {
            requestId: requestId("wrong-copy"),
            hash,
          });
        await rejects(() => report(alternate));
        assert(progress().status === "fulfilled");
        assert(progress().items[0].nextSearchAt === null);
        if (!archiveFirst) {
          await report(wrong);
          await report(wrong);
          assert(progress().items[0].state === "awaiting-archive" && progress().delivered === 0);
          assert((await Deno.stat(dir + "/movie.mkv")).isFile);
        }
        const id = crypto.randomUUID();
        await h.run("archives", "submit", { owner: id, movieIds: [3] });
        await h.run("pipeline", "runArchive", { owner: crypto.randomUUID(), id });
        if (archiveFirst) await report(wrong);
        assert(current().status === "wanted" && progress().status === "queued");
        assert(
          progress().items[0].nextSearchAt === null && progress().items[0].searchOutcome === null,
        );
        assert((current().previousDeliveries as Row[])[0].archivedAt);
        await h.run("movie-catalog", "select", {
          items: [{
            tmdbId: 3,
            releases: [wrong, alternate].map((infoHash, i) => ({
              infoHash,
              name: current().title + " " + current().year + " 1080p WEB-DL",
              sizeBytes: 2 ** 30,
              seeders: 100 - i,
            })),
          }],
        });
        assert(current().infoHash === alternate);
        await report(wrong);
        assert(
          current().infoHash === alternate && (current().previousDeliveries as Row[]).length === 1,
        );
        Object.assign(current(), {
          status: "transferred",
          remotePath: dir,
          sha256: "c".repeat(64),
          transferredAt: new Date().toISOString(),
        });
        assert(progress().status === "fulfilled");
      }),
  );
}

Deno.test("explicit title and year create a frozen local movie request without TMDB", () =>
  temporary(async (root) => {
    const h = harness(root), resolutionId = crypto.randomUUID();
    await h.run("requests", "resolve", {
      mediaKind: "movie",
      query: "Unlisted Film",
      year: 2024,
      local: true,
      imdbId: "tt0123456",
      resolutionId,
    });
    const args = {
      resolutionId,
      localId: resolutionId,
      selection: { scope: "movie" },
      idempotencyKey: "offline",
      text: "Get Unlisted Film (2024)",
    };
    await h.run("requests", "submit", args);
    await h.run("coordinator", "acquire", { owner: h.owner });
    await h.expand(requestId("offline"));
    await h.run("pipeline", "backfillIdentities", { owner: h.owner });
    await h.run("pipeline", "plan", { owner: h.owner, phase: "acquisition" });
    const request = h.request("offline"), target = request.targets![0];
    assert(target.mediaKind === "movie" && !target.tmdbId && target.localId === resolutionId);
    const catalog = h.store("movie-catalog").get("catalog-movie-" + target.catalogId)!.attributes;
    assert(catalog.localId === resolutionId && catalog.tmdbId === undefined);
    deepStrictEqual(h.store("pipeline").get("work-current")!.attributes.queries, [{
      key: targetKey(target),
      query: "Unlisted Film 2024",
      category: "movies",
    }]);
    const pinned = structuredClone(h.request("offline"));
    await h.run("pipeline", "ingest", {
      owner: h.owner,
      mediaKind: "movie",
      records: [{
        name: "digital-release-movie-42",
        attributes: { tmdbId: 42, title: "Unlisted Film", year: 2024 },
      }],
    });
    assert(
      h.store("pipeline").has("review-movie-42") &&
        !h.store("movie-catalog").has("catalog-movie-42"),
    );
    await h.run("pipeline", "linkMovieAliases", {
      owner: h.owner,
      records: [{
        name: "movie-alias-evidence",
        attributes: {
          movies: [{
            catalogId: target.catalogId,
            localId: resolutionId,
            imdbId: "tt0123456",
            tmdbId: 42,
          }],
        },
      }],
    });
    await h.run("pipeline", "backfillIdentities", { owner: h.owner });
    const linked = h.store("movie-catalog").get("catalog-movie-" + target.catalogId)!.attributes;
    assert(linked.tmdbId === 42 && linked.localId === target.localId);
    deepStrictEqual(h.request("offline"), pinned);
    await h.run("requests", "submit", args);
    assert(
      h.request("offline").ingestedAt === request.ingestedAt &&
        h.store("request-metadata").size === 0,
    );
  }));

Deno.test("request checks the original switches for each mutating command", () => {
  for (
    const args of [
      ["resolve", "--query", "--json"],
      ["resolve", "--local", "--local"],
      ["run", "--id", "id", "--defer"],
      ["replace", "--hash", "a", "--hash", "b"],
      ["submit", "--dir", "a", "--dir", "b"],
      ["submit", "--config"],
      ["submit", "--json", "--json"],
      ["submit", "--dry-run"],
      ["submit", "--deffer"],
    ]
  ) throws(() => validateRequestOptions(["request", ...args]));
  for (
    const args of [
      [
        "resolve",
        "--kind",
        "movie",
        "--query",
        "Example",
        "--year",
        "2024",
        "--local",
        "--imdb-id",
        "tt1234567",
      ],
      [
        "submit",
        "--config",
        "c",
        "--resolution",
        "r",
        "--local-id",
        "l",
        "--scope",
        "movie",
        "--download-again",
        "--json",
        "--key",
        "k",
        "--text",
        "Example",
        "--dir",
        "d",
        "--defer",
      ],
      [
        "submit",
        "--tmdb-id",
        "1",
        "--scope",
        "episode",
        "--season",
        "1",
        "--episode",
        "2",
        "--category",
        "tv",
      ],
      ["replace", "--id", "r", "--hash", "h"],
      ["run", "--id", "r"],
    ]
  ) validateRequestOptions(["request", ...args]);
});

Deno.test("a follow refreshes membership, ending it preserves the other owner's targets and a numbered finale closes", () =>
  temporary(async (root) => {
    const h = harness(root);
    await h.submit("ongoing", "follow");
    await h.submit("season-end", "through-finale", { season: 1, finalEpisode: 2 });
    await h.run("coordinator", "acquire", { owner: h.owner });
    await h.expand();
    const ongoing = h.request("ongoing"), season = h.request("season-end");
    assert(ongoing.targets?.length === 5 && !!ongoing.nextResolutionAt);
    assert(season.targets?.length === 2 && !!season.endedAt && !season.nextResolutionAt);
    await rejects(() =>
      h.run("requests", "stopFollowing", { id: ongoing.id, revision: "2000-01-01T00:00:00.000Z" })
    );
    await h.run("requests", "stopFollowing", { id: ongoing.id, revision: ongoing.expandedAt });
    assert(!!h.request("ongoing").endedAt && h.request("ongoing").targets?.length === 5);
    assert(h.request("season-end").targets?.length === 2);
  }));

Deno.test("message retries survive a lost reply, expired claims and competing clarifications", () =>
  temporary(async (root) => {
    const h = harness(root);
    const put = (key: string, text: string, parent?: string) =>
      h.run("requests", "putMessage", { actor: "board", input: { key, text, parent } });
    const first = await put("stable", "Season one");
    const id = first.dataHandles[0].name;
    assert((await put("stable", "Season one")).dataHandles[0].name === id);
    await rejects(() => put("stable", "Season two"));
    await h.run("requests", "claimMessage", { actor: "adapter", id });
    const read = () => h.store("requests").get(id)!.attributes;
    const firstClaim = read().claim as { token: string; until: string };
    firstClaim.until = "2000-01-01T00:00:00.000Z";
    await rejects(() =>
      h.run("requests", "renewMessageClaim", { id, actor: "adapter", token: firstClaim.token })
    );
    const reply = { kind: "question", text: "Which series?", choices: ["Fixture series"] };
    await rejects(() =>
      h.run("requests", "replyMessage", { id, actor: "adapter", token: firstClaim.token, reply })
    );
    await h.run("requests", "claimMessage", { actor: "pi", id });
    const active = read().claim as { token: string; until: string };
    const token = active.token;
    active.until = new Date(Date.now() + 60_000).toISOString();
    await rejects(() => h.run("requests", "renewMessageClaim", { id, actor: "adapter", token }));
    await h.run("requests", "renewMessageClaim", { id, actor: "pi", token });
    const renewed = read().claim as typeof active;
    assert(renewed.token === token && renewed.until > active.until);
    await h.run("requests", "replyMessage", { id, actor: "pi", token, reply });
    await put("answer", "Fixture series", id);
    read().answeredBy = null; // Interruption before the parent link was committed.
    await rejects(() => put("competing", "Another series", id));
    await put("answer", "Fixture series", id);
    assert(typeof read().answeredBy === "string");
    const continuation = {
      key: "continue",
      text: "When was it released?",
      previous: read().answeredBy,
    };
    await h.run("requests", "putMessage", { actor: "board", input: continuation });
    await h.run("requests", "putMessage", { actor: "board", input: continuation });
    await rejects(() => h.run("requests", "putMessage", { actor: "other", input: continuation }));
  }));

Deno.test("Pausing a brief mid-research preserves its picks and prevents automatic demand", () =>
  temporary(async (root) => {
    const h = harness(root), id = crypto.randomUUID();
    const settings = { text: "Find one film", cadence: "friday", acquisition: "automatic" };
    await h.run("requests", "saveBrief", { id, revision: 0, settings });
    const key = crypto.randomUUID();
    await h.run("requests", "runBrief", { id, revision: 1, key });
    await h.run("requests", "dueBrief");
    const run = String(h.store("requests").get("brief-work-current")!.attributes.run);
    await h.run("requests", "pauseBrief", { id, revision: 1, key: crypto.randomUUID() });
    h.store("brief-research").set("observations-" + run, {
      spec: "observations",
      attributes: {
        id: run,
        sightings: [{
          title: "The Unseen Film",
          year: 2026,
          imdbId: "tt98765003",
          release: { region: "US", date: "2026-06-01" },
          evidence: [{
            url: "https://example.test/film",
            retrievedAt: "2026-12-01T00:00:00Z",
            claims: ["identity", "home-release"],
          }],
        }],
      },
    });
    await h.run("requests", "publishBrief", { run });
    await h.run("requests", "publishBrief", { run });
    deepStrictEqual(h.store("requests").get("brief-run-" + run)?.attributes.state, "complete");
    assert([...h.store("requests").values()].every((entry) => entry.spec !== "request"));
  }));

Deno.test("compound owner decisions survive process loss after reservation and after request acceptance", () =>
  temporary(async (root) => {
    const h = harness(root), actor = "board";
    const input = {
      key: "compound",
      text:
        "Keep up with this season, find three short mysteries every Friday, and only bother me about choices you can’t make.",
      timezone: "America/New_York",
    };
    const id = messageId(actor, input.key);
    const read = () => Message.parse(h.store("requests").get(id)?.attributes);
    const run = (op: string, values: Row) => h.run("requests", op, values);
    const count = (spec: string) =>
      [...h.store("requests").values()].filter((r) => r.spec === spec).length;
    await run("putMessage", { actor, input, region: "CA" });
    assert(read().attention === "decisions");
    const [season, brief] = read().plan!;
    assert(
      brief.proposal.kind === "brief" && brief.proposal.settings.region === "CA" &&
        brief.proposal.settings.acquisition === "suggestions" &&
        brief.proposal.settings.maxMinutes === 99,
    );
    const choice = {
      id,
      actor,
      slot: 1,
      revision: brief.revision,
      key: crypto.randomUUID(),
      choice: brief.proposal,
    };
    await rejects(() => run("decideMessage", { ...choice, actor: "pi" }));
    await rejects(() => run("decideMessage", { ...choice, revision: "0".repeat(64) }));
    assert(count("brief") === 0);
    h.interruptAfter("message");
    await rejects(() => run("decideMessage", choice));
    const reserved = read().plan![1];
    assert(
      !reserved.result && reserved.command === choice.key && reserved.choice?.kind === "brief",
    );
    await rejects(() => run("decideMessage", { ...choice, choice: { kind: "cancel" } }));
    await run("decideMessage", { ...choice, choice: reserved.choice });
    await run("decideMessage", choice);
    assert(
      read().plan![1].result === "scheduled" && read().reply?.kind === "question" &&
        count("brief") === 1 && count("briefRun") === 0,
    );
    const resolutionId = crypto.randomUUID();
    await run("resolve", { query: "Hoardarr Fixture Series", mediaKind: "tv", resolutionId });
    const proposal = {
      resolutionId,
      tmdbId: 1,
      selection: { scope: "episode", season: 1, episode: 2 },
    };
    const decision = {
      ...choice,
      key: crypto.randomUUID(),
      slot: 0,
      revision: season.revision,
      choice: { kind: "title", proposal },
    };
    h.interruptAfter("request");
    await rejects(() => run("decideMessage", decision));
    assert(count("request") === 1 && !read().plan![0].result);
    await run("decideMessage", decision);
    await run("decideMessage", decision);
    await rejects(() => run("decideMessage", { ...decision, key: crypto.randomUUID() }));
    await rejects(() =>
      run("decideMessage", {
        ...decision,
        choice: { kind: "title", proposal: { ...proposal, selection: { scope: "follow" } } },
      })
    );
    assert(
      count("request") === 1 && read().reply?.kind === "answer" &&
        read().plan![0].result === "accepted",
    );
    await h.run("coordinator", "acquire", { owner: h.owner });
    await h.expand();
    const request = RequestSchema.parse(
      h.store("requests").get("request-" + read().plan![0].requestId)?.attributes,
    );
    deepStrictEqual(request.targets?.map(targetKey), ["e-102"]);
  }));

Deno.test("agents can propose without acquiring, even with a genuine candidate and a valid claim", () =>
  temporary(async (root) => {
    const h = harness(root);
    const resolutionId = crypto.randomUUID();
    const run = (op: string, values: Row) => h.run("requests", op, values);
    await run("resolve", { query: "Hoardarr Fixture Series", mediaKind: "tv", resolutionId });
    for (
      const [actor, text, scope] of [
        ["board", "Do not download Hoardarr Fixture Series", "follow"],
        ["adapter", "Follow Hoardarr Fixture Series", "follow"],
        ["operator", "Get Hoardarr Fixture Series S01E02", "follow"],
        ["board", "Follow Hoardarr Fixture Series", "follow"],
      ]
    ) {
      const key = crypto.randomUUID(), id = messageId(actor, key);
      const read = () => Message.parse(h.store("requests").get(id)?.attributes);
      await run("putMessage", { actor, input: { key, text } });
      await run("claimMessage", { id, actor: "adapter" });
      const reply = {
        kind: "request",
        proposal: { resolutionId, tmdbId: 1, selection: { scope } },
      };
      const args = { id, actor: "adapter", token: read().claim!.token, reply };
      await run("replyMessage", args);
      await run("replyMessage", args);
      await rejects(() =>
        run("replyMessage", { ...args, reply: { kind: "answer", text: "changed" } })
      );
      if (actor === "board" && text.startsWith("Follow")) {
        await run("acceptMessage", { id });
        await run("acceptMessage", { id });
        assert(read().requestId && read().dispatch === "pending");
      } else {
        await rejects(() => run("acceptMessage", { id }));
        assert(read().plan?.[0].proposal.kind === "title" && !read().requestId);
      }
    }
    assert([...h.store("requests").values()].filter((r) => r.spec === "request").length === 1);
    await rejects(() =>
      run("requestTitle", {
        actor: "pi",
        key: crypto.randomUUID(),
        text: "Get it",
        proposal: { resolutionId, tmdbId: 1, selection: { scope: "follow" } },
      })
    );
  }));

Deno.test("arrival marks survive batch delay, timestamp ties, a page boundary and 500 newer opens", () =>
  temporary(async (root) => {
    const h = harness(root);
    const verifiedAt = "2025-03-11T01:00:00.000Z";
    const receipts = Array.from(
      { length: 502 },
      (_, i) => ({ subject: "m-" + (i + 1), verifiedAt }),
    );
    for (const { subject } of receipts) {
      h.store("pipeline").set("receipt-" + subject, {
        spec: "deliveryReceipt",
        attributes: { item: subject, receipt: { verifiedAt } },
      });
    }
    const ack = (rs: typeof receipts) =>
      h.run("requests", "acknowledgeArrivals", { receipts: rs, batch: true });
    await rejects(() => ack([{ subject: "m-999", verifiedAt }]));
    for (let i = 0; i < 501; i += 20) await ack(receipts.slice(i, Math.min(501, i + 20)));
    await ack([receipts[0]]);
    const store = h.store("requests");
    assert(store.get("arrivals-owner")?.attributes.through === null);
    assert([...store.values()].filter((r) => r.spec === "arrivalMark").length === 501);
    assert(!store.has("arrival-" + digest(["m-502@" + verifiedAt])));
    assert(store.has("arrival-" + digest(["m-1@" + verifiedAt])));
  }));

Deno.test("brief edits revoke automatic authority and eligible current evidence issues one request through replay", () =>
  temporary(async (root) => {
    const h = harness(root), id = crypto.randomUUID();
    const run = (op: string, args: Row) => h.run("requests", op, args);
    const settings = {
      text: "Suggest a short mystery",
      acquisition: "automatic",
      genres: ["Mystery"],
      maxMinutes: 99,
    };
    const evidence = [{
      url: "https://example.test/film",
      retrievedAt: "2026-10-02T00:00:00Z",
      claims: ["identity", "genre", "runtime", "home-release"],
    }];
    const pick = {
      title: "The Unseen Film",
      year: 2026,
      imdbId: "tt98765003",
      genres: ["Mystery"],
      minutes: 90,
      release: { region: "US", date: "2026-06-01" },
      evidence,
    };
    const store = h.store("requests");
    const requests = () => [...store.values()].filter((r) => r.spec === "request");
    async function publish(occurrence: string, interrupt = false) {
      const key = digest([id, occurrence]);
      h.store("brief-research").set("observations-" + key, {
        spec: "observations",
        attributes: {
          id: key,
          sightings: [pick, { ...pick, title: "An alias" }, {
            ...pick,
            title: "Inconclusive",
            imdbId: "tt12346789",
            minutes: undefined,
          }],
        },
      });
      if (interrupt) {
        h.interruptAfter("request");
        await rejects(() => run("publishBrief", { run: key }));
        assert(requests().length === 1);
      }
      await run("publishBrief", { run: key });
      await run("publishBrief", { run: key });
      return BriefRun.parse(store.get("brief-run-" + key)?.attributes);
    }
    await run("saveBrief", { id, revision: 0, settings });
    await run("saveBrief", { id, revision: 1, settings: { ...settings, limit: 1 } });
    const old = await publish("first");
    assert(
      old.picks.length === 2 && old.picks.filter((p) => p.eligible).length === 1 &&
        !requests().length,
    );
    const key = crypto.randomUUID();
    await run("runBrief", { id, revision: 2, key });
    await run("runBrief", { id, revision: 2, key });
    await rejects(() => run("runBrief", { id, revision: 1, key }));
    const next = await publish("manual-" + key, true);
    assert(next.automaticDone && requests().length === 1);
    const request = RequestSchema.parse(requests()[0].attributes);
    assert(
      request.discovery?.automatic && request.discovery.revision === 2 &&
        request.discovery.run === next.id && request.intent.media.localId,
    );
    assert([...store.values()].filter((r) => r.spec === "briefDecision").length === 1);
  }));

Deno.test("alias changes keep prior Pass decisions and share demand before ingestion across briefs", () =>
  temporary(async (root) => {
    const h = harness(root),
      a = crypto.randomUUID(),
      b = crypto.randomUUID(),
      c = crypto.randomUUID();
    const run = (op: string, args: Row) => h.run("requests", op, args);
    const evidence = [{
      url: "https://example.test/movie",
      retrievedAt: "2026-01-05T12:00:00.000Z",
      claims: ["identity", "home-release"],
    }];
    const sighting = {
      title: "One road",
      year: 2026,
      imdbId: "tt98765003",
      release: { region: "US", date: "2026-01-01" },
      evidence,
    };
    const store = h.store("requests");
    async function publish(id: string, title: string, occurrence = "first") {
      const key = digest([id, occurrence]);
      h.store("brief-research").set("observations-" + key, {
        spec: "observations",
        attributes: { id: key, sightings: [{ ...sighting, title }] },
      });
      await run("publishBrief", { run: key });
      return BriefRun.parse(store.get("brief-run-" + key)?.attributes);
    }
    for (const id of [a, b, c]) {
      await run("saveBrief", {
        id,
        revision: 0,
        settings: { text: "Home releases", acquisition: id === a ? "suggestions" : "automatic" },
      });
    }
    const first = await publish(a, sighting.title);
    const item = { run: first.id, pick: first.picks[0].id };
    await run("decideBrief", { ...item, decision: "pass" });
    const key = crypto.randomUUID();
    await run("runBrief", { id: a, key, revision: 1 });
    await rejects(() => run("pauseBrief", { id: a, key, revision: 1 }));
    await rejects(() => run("runBrief", { id: b, key, revision: 1 }));
    const next = await publish(a, "別名", "manual-" + key);
    assert(!next.picks.length && next.note?.includes("passed"));
    await run("decideBrief", { ...item, decision: "undo", revision: 1 });
    await publish(b, "One road");
    await publish(c, "別名");
    await run("decideBrief", { ...item, decision: "get", revision: 2 });
    assert([...store.values()].filter((r) => r.spec === "request").length === 1);
    const decisions = [...store.values()].filter((r) => r.spec === "briefDecision").map((r) =>
      r.attributes
    );
    assert(decisions.length === 3 && decisions.filter((d) => d.shared).length === 2);
    assert(new Set(decisions.map((d) => d.requestId)).size === 1);
  }));

Deno.test("an unavailable curator backs off through a week, then holds one turn for explicit replay", () =>
  temporary(async (root) => {
    const h = harness(root), actor = "board", key = crypto.randomUUID(), id = messageId(actor, key);
    const run = (op: string, args: Row) => h.run("requests", op, args);
    await run("putMessage", { actor, input: { key, text: "What should we watch tomorrow?" } });
    const read = () => Message.parse(h.store("requests").get(id)?.attributes);
    const clock = Date.now, start = clock();
    let simulated = start;
    try {
      Date.now = () => simulated;
      for (let i = 1; i <= 18; i++) {
        await run("claimMessage", { id, actor: "pi" });
        const token = read().claim!.token;
        await run("delayMessage", { id, token });
        await run("claimMessage", { id, actor: "pi" });
        const delayed = read();
        assert(!delayed.claim && !delayed.requestId && delayed.retries === i);
        if (i < 18) {
          const next = Date.parse(delayed.retryAt!);
          assert(next - simulated === Math.min(1440, 2 ** (i - 1)) * 60000);
          simulated = next;
        }
      }
      const revision = read().retryHold;
      assert(revision && simulated - start >= 7 * 86400000 && !read().retryAt);
      const retry = { actor, key: crypto.randomUUID(), id, revision };
      await rejects(() => run("retryMessage", { ...retry, actor: "pi" }));
      await run("retryMessage", retry);
      await run("retryMessage", retry);
      await rejects(() => run("retryMessage", { ...retry, key: crypto.randomUUID() }));
      await run("claimMessage", { id, actor: "adapter" });
      const reply = {
        id,
        actor: "adapter",
        token: read().claim!.token,
        reply: { kind: "answer", text: "A mystery." },
      };
      await run("replyMessage", reply);
      await run("replyMessage", reply);
      assert(!read().retryHold && !read().requestId && read().reply?.kind === "answer");
    } finally {
      Date.now = clock;
    }
  }));

Deno.test("only the owner can set an unknown finale once against reviewed membership", () =>
  temporary(async (root) => {
    const h = harness(root);
    const accepted = await h.submit("incomplete", "through-finale", { season: 1 });
    await h.submit("other", "through-finale", { season: 1 });
    await h.submit("across", "follow");
    await h.run("coordinator", "acquire", { owner: h.owner });
    await h.expand();
    await h.run("coordinator", "release", { owner: h.owner });
    const previous = h.request("incomplete");
    const args = {
      id: previous.id,
      revision: previous.expandedAt,
      key: crypto.randomUUID(),
      actor: "board",
      episode: 3,
    };
    const resolve = (changes: Row = {}) =>
      h.run("requests", "resolveFinale", { ...args, ...changes });
    await rejects(() => resolve({ actor: "adapter" }));
    await rejects(() => resolve({ actor: "pi" }));
    await rejects(() => resolve({ episode: 0 }));
    await rejects(() => resolve({ revision: "2001-01-01T00:00:00.000Z" }));
    const series = h.request("across");
    await rejects(() => resolve({ id: series.id, revision: series.expandedAt }));
    deepStrictEqual(h.request("incomplete"), previous);
    await resolve();
    const finished = h.request("incomplete");
    const status = requestProgress(finished, [], []);
    assert(finished.endedAt && !status.following && !status.nextResolutionAt);
    assert(status.selection.finalEpisode === 3 && !finished.intent.selection.finalEpisode);
    deepStrictEqual(finished.targets, previous.targets);
    assert(status.revision !== previous.expandedAt);
    await resolve();
    await rejects(() => resolve({ actor: "operator" }));
    await rejects(() => resolve({ episode: 4 }));
    const other = h.request("other");
    await rejects(() => resolve({ id: other.id, revision: other.expandedAt }));
    await rejects(() =>
      h.run("requests", "stopFollowing", { id: args.id, revision: args.revision })
    );
    await h.run("requests", "submit", accepted);
    deepStrictEqual(h.request("incomplete"), finished);
  }));

// Move only the in-process fixture clock. Provider methods, catalog writers, leases and
// the acceptance cutoffs all observe the same instant on each pass.
Deno.test("frozen, unnamed finale, numbered finale and ongoing rules diverge across real fixture air dates", () =>
  temporary(async (root) => {
    const Clock = Date;
    let at = Clock.parse("2026-01-01T18:00:00Z");
    globalThis.Date = new Proxy(Clock, {
      get(target, prop) {
        return prop === "now" ? () => at : Reflect.get(target, prop);
      },
      construct(target, args) {
        return Reflect.construct(target, args.length ? args : [at]);
      },
    });
    try {
      const h = harness(root);
      await h.submit("snapshot", "season", { season: 1 });
      await h.submit("whole", "series");
      await h.submit("continue", "follow");
      await h.submit("open", "through-finale", { season: 1 });
      await h.submit("resolved", "through-finale", { season: 1 });
      await h.submit("in-progress", "through-finale", { season: 1 });
      await h.submit("cutoff", "through-finale", { season: 1, finalEpisode: 2 });
      await h.submit("stopped", "follow");
      await h.submit("one", "episode", { season: 1, episode: 1 });
      const pending = h.request("stopped");
      await h.run("requests", "stopFollowing", { id: pending.id, revision: pending.acceptedAt });
      await h.run("coordinator", "acquire", { owner: h.owner });
      const keys = (id: string) => h.request(id).targets?.map(targetKey);
      const rows = () =>
        [...h.store("episode-catalog").values()].filter((r) => r.spec === "episode");
      await h.expand();
      for (const key of ["snapshot", "whole", "continue", "open", "cutoff", "one"]) {
        deepStrictEqual(keys(key), ["e-2"]);
      }
      deepStrictEqual(keys("stopped"), []);
      deepStrictEqual(rows().length, 1);
      const open = h.request("open");
      const unknown = h.request("resolved");
      at += 1000;
      const ending = {
        id: unknown.id,
        revision: unknown.expandedAt,
        key: crypto.randomUUID(),
        actor: "operator",
        episode: 2,
      };
      await h.run("requests", "resolveFinale", ending);
      const current = requestProgress(h.request("resolved"), [], []);
      assert(current.following && current.selection.finalEpisode === 2 && !current.endedAt);
      deepStrictEqual(keys("resolved"), ["e-2"]);
      await rejects(() =>
        h.run("requests", "stopFollowing", { id: unknown.id, revision: unknown.expandedAt })
      );
      at = Clock.parse("2026-01-04T18:00:00Z");
      // A wider lookup can finish before a finale is set, then reach the writer later.
      const race = h.request("in-progress");
      const lane = { owner: h.owner, requestId: race.id };
      await h.run("requests", "plan", lane);
      const pendingLookup = h.store("requests").get("pending-current")!.attributes.requests;
      await h.run("request-metadata", "requestTargets", { requests: pendingLookup });
      at += 1000;
      await h.run("requests", "resolveFinale", {
        ...ending,
        id: race.id,
        revision: race.expandedAt,
        key: crypto.randomUUID(),
      });
      const reviewed = requestProgress(h.request("in-progress"), [], []).revision;
      at += 1000;
      await h.run("requests", "ingest", lane);
      const narrowed = h.request("in-progress");
      deepStrictEqual(keys("in-progress"), ["e-2", "e-102"]);
      assert(
        !!narrowed.endedAt && narrowed.endedAt > reviewed,
        "Expansion predates the reviewed finale",
      );
      await rejects(() => h.run("requests", "stopFollowing", { id: race.id, revision: reviewed }));
      await h.expand();
      deepStrictEqual(keys("snapshot"), ["e-2"]);
      deepStrictEqual(keys("whole"), ["e-2"]);
      deepStrictEqual(keys("cutoff"), ["e-2", "e-102"]);
      assert(!!h.request("cutoff").endedAt);
      deepStrictEqual(keys("resolved"), keys("cutoff"));
      assert(!!h.request("resolved").endedAt && !h.request("resolved").nextResolutionAt);
      await h.run("requests", "resolveFinale", ending);
      deepStrictEqual(keys("open"), ["e-2", "e-102", "e-103"]);
      assert(!h.request("open").endedAt);
      await rejects(() =>
        h.run("requests", "stopFollowing", { id: open.id, revision: open.expandedAt })
      );
      const before = h.request("continue");
      at = Clock.parse("2026-02-03T18:00:00Z");
      await h.expand();
      deepStrictEqual(keys("open"), ["e-2", "e-102", "e-103"]);
      deepStrictEqual(keys("continue"), ["e-2", "e-102", "e-103", "e-201", "e-202"]);
      deepStrictEqual(rows().length, 5);
      assert(h.request("continue").expandedAt !== before.expandedAt);
      for (const name of ["open", "continue"]) {
        const r = h.request(name);
        assert(!r.endedAt && !!r.nextResolutionAt);
        await h.run("requests", "stopFollowing", { id: r.id, revision: r.expandedAt });
        assert(!!h.request(name).endedAt && !h.request(name).nextResolutionAt);
      }
      at += 7 * 86400000;
      await h.expand();
      deepStrictEqual(keys("open"), ["e-2", "e-102", "e-103"]);
      deepStrictEqual(rows().length, 5);
      deepStrictEqual(h.store("requests").get("pending-current")?.attributes.requests, []);
    } finally {
      globalThis.Date = Clock;
    }
  }));

Deno.test("a pending artwork selection is revision-bound before any image refresh", () =>
  temporary(async (root) => {
    const { artworkRevision } = await import("../extensions/models/_lib/artwork.ts");
    const h = harness(root), subject = "m-3";
    h.store("movie-catalog").set("movie-3", {
      spec: "movie",
      attributes: { tmdbId: 3, title: "A title" },
    });
    const one = { subject, source: "https://image.tmdb.org/t/p/w500/a.jpg", attribution: "Source" };
    const two = { ...one, source: "https://image.tmdb.org/t/p/w500/b.jpg" };
    const edit = (choice: unknown) => h.run("requests", "changeArtwork", choice);
    await edit(one);
    deepStrictEqual((await edit(one)).dataHandles, []);
    await rejects(() => edit(two));
    await rejects(() =>
      edit({ ...two, revision: artworkRevision(one), source: "https://example.net/untrusted.jpg" })
    );
    await edit({ ...two, revision: artworkRevision(one) });
    await rejects(() => edit({ ...one, revision: artworkRevision(one) }));
    deepStrictEqual(h.store("requests").get("artwork-choice-" + subject)?.attributes, two);
  }));

Deno.test("a curator's button label is a clarification, never a direct command", () =>
  temporary(async (root) => {
    const h = harness(root);
    const run = (method: string, input: Row) => h.run("requests", method, input);
    const resolutionId = crypto.randomUUID();
    await run("resolve", { resolutionId, mediaKind: "tv", query: "Hoardarr Fixture Series" });
    const read = (id: string) => Message.parse(h.store("requests").get(id)?.attributes);
    async function respond(id: string, reply: Row) {
      const actor = "adapter";
      await run("claimMessage", { actor, id });
      await run("replyMessage", { actor, id, token: read(id).claim!.token, reply });
    }
    for (const text of ["Follow Hoardarr Fixture Series", '/brief run {"key":"test"}']) {
      const key = crypto.randomUUID(), parent = messageId("board", key);
      await run("putMessage", { actor: "board", input: { key, text: "Tell me about my library" } });
      await respond(parent, { kind: "question", text: "Continue?", choices: [text] });
      const key2 = crypto.randomUUID(), id = messageId("board", key2);
      await run("putMessage", { actor: "board", input: { key: key2, text, parent } });
      if (text.startsWith("/brief ")) {
        assert(read(id).reply?.kind === "answer");
      } else {
        await respond(id, {
          kind: "request",
          proposal: { resolutionId, tmdbId: 1, selection: { scope: "follow" } },
        });
        assert(read(id).plan?.[0].proposal.kind === "title" && !read(id).requestId);
        await rejects(() => run("acceptMessage", { id }));
      }
    }
    assert(
      ![...h.store("requests").values()].some((row) =>
        ["request", "brief", "briefRun"].includes(row.spec)
      ),
    );
  }));

Deno.test("curator drafts are suggestions, bound to a claim and replay checks the full instruction", () =>
  temporary(async (root) => {
    const h = harness(root), actor = "adapter.test";
    const { dataHandles: [{ name: id }] } = await h.run("requests", "putMessage", {
      actor: "board",
      input: { key: "draft", text: "Help me pick a weekly movie" },
    });
    const read = () => Message.parse(h.store("requests").get(id)?.attributes);
    await h.run("requests", "claimMessage", { actor, id });
    const reply = { kind: "question", text: "Would you like a Friday suggestion?", choices: [] };
    const draft = (limit: number, acquisition = "suggestions") =>
      h.run("requests", "replyMessage", {
        id,
        token: read().claim!.token,
        actor,
        reply,
        slots: [{
          kind: "brief",
          settings: {
            text: "Find mysteries every Friday",
            region: "US",
            timezone: "America/New_York",
            cadence: "friday",
            limit,
            acquisition,
          },
        }],
      });
    await rejects(() => draft(3, "automatic"));
    await draft(3);
    const m = read();
    assert(m.reply?.kind === "question" && m.reply.text === reply.text);
    assert(m.plan?.length === 1 && m.plan[0].proposal.kind === "brief" && !m.plan[0].result);
    await draft(3);
    await rejects(() => draft(4));
    await rejects(() => h.run("requests", "acceptMessage", { id }));
    const answer = {
      id,
      slot: 0,
      revision: m.plan![0].revision,
      key: crypto.randomUUID(),
      choice: m.plan![0].proposal,
    };
    await rejects(() => h.run("requests", "decideMessage", { ...answer, actor }));
    assert(
      ![...h.store("requests").values()].some((v) => v.spec === "brief" || v.spec === "request"),
    );
    await h.run("requests", "decideMessage", { ...answer, actor: "board" });
    assert(read().plan![0].result === "scheduled" && read().plan![0].actor === "board");
    await draft(3);
    assert(read().plan![0].result === "scheduled");
  }));

Deno.test("an interrupted brief decision reconciles its own committed revision after a later edit", () =>
  temporary(async (root) => {
    const h = harness(root), actor = "board";
    const run = (op: string, args: Row) => h.run("requests", op, args);
    const input = {
      key: crypto.randomUUID(),
      text: "Find three short mysteries every Friday",
      timezone: "America/New_York",
    };
    const id = messageId(actor, input.key);
    const read = () => Message.parse(h.store("requests").get(id)!.attributes);
    await run("putMessage", { actor, input, region: "US" });
    const [part] = read().plan!;
    const cmd = {
      actor,
      id,
      slot: 0,
      key: crypto.randomUUID(),
      revision: part.revision,
      choice: part.proposal,
    };
    h.interruptAfter("brief");
    await rejects(() => run("decideMessage", cmd));
    const original = [...h.store("requests").values()].find((r) => r.spec === "brief")!.attributes;
    const settings = { ...original.settings as Row, limit: 2 };
    await run("saveBrief", { id: original.id, revision: 1, settings });
    await run("decideMessage", cmd);
    await run("decideMessage", cmd);
    const step = read().plan![0];
    assert(step.result === "scheduled" && step.brief === original.id);
    const latest = h.store("requests").get("brief-" + step.brief)!.attributes;
    assert(latest.revision === 2);
    deepStrictEqual(latest.settings, settings);
    assert(![...h.store("requests").values()].some((r) => r.spec === "briefRun"));
  }));

Deno.test("resolution evidence is immutable and a competing local acceptance leaves the choice editable", () =>
  temporary(async (root) => {
    const h = harness(root), actor = "board";
    const run = (op: string, args: Row) => h.run("requests", op, args);
    const input = {
      key: crypto.randomUUID(),
      text: "Get Summer Snow (2021) and follow this season",
    };
    const id = messageId(actor, input.key);
    const read = () => Message.parse(h.store("requests").get(id)!.attributes);
    await run("putMessage", { actor, input, region: "US" });
    const [part] = read().plan!;
    const args = { mediaKind: "movie", local: true, query: "Summer Snow", year: 2021 };
    const a = crypto.randomUUID(), b = crypto.randomUUID();
    for (const resolutionId of [a, b]) await run("resolve", { ...args, resolutionId });
    const selection = { scope: "movie" };
    await run("requestTitle", {
      actor: "operator",
      key: crypto.randomUUID(),
      text: "Get Summer Snow (2021)",
      proposal: { resolutionId: a, localId: a, selection },
    });
    const cmd = { actor, id, slot: 0, key: crypto.randomUUID(), revision: part.revision };
    await rejects(() =>
      run("decideMessage", {
        ...cmd,
        choice: { kind: "title", proposal: { resolutionId: b, localId: b, selection } },
      })
    );
    assert(!read().plan![0].command);
    await run("decideMessage", { ...cmd, choice: { kind: "cancel" } });
    assert(read().plan![0].result === "cancelled");
    const evidence = h.store("requests").get("resolution-" + b)!.attributes;
    await run("resolve", { ...args, resolutionId: b });
    deepStrictEqual(h.store("requests").get("resolution-" + b)!.attributes, evidence);
    await rejects(() =>
      run("resolve", { query: "Hoardarr Fixture Series", mediaKind: "tv", resolutionId: b })
    );
    deepStrictEqual(h.store("requests").get("resolution-" + b)!.attributes, evidence);
    assert([...h.store("requests").values()].filter((r) => r.spec === "request").length === 1);
  }));

Deno.test("an expired automatic run links its interrupted acceptance after pause and grants no new demand", () =>
  temporary(async (root) => {
    const h = harness(root);
    const id = crypto.randomUUID(),
      actor = "board",
      run = digest([id, "first"]),
      name = "brief-run-" + run;
    const store = h.store("requests");
    const bySpec = (spec: string) =>
      [...store.values()].filter((r) => r.spec === spec).map((r) => r.attributes);
    const settings = { text: "Two home releases", limit: 2, acquisition: "automatic" };
    await h.run("requests", "saveBrief", { actor, id, revision: 0, settings });
    h.store("brief-research").set("observations-" + run, {
      spec: "observations",
      attributes: {
        id: run,
        sightings: [1, 2].map((n) => ({
          title: "Fixture Mystery " + n,
          year: 2025,
          imdbId: "tt9777700" + n,
          genres: ["Mystery"],
          release: { region: "US", date: "2025-01-03" },
          evidence: [{
            url: "https://example.test/release/" + n,
            retrievedAt: "2026-10-03T01:07:00Z",
            claims: ["identity", "genre", "home-release"],
          }],
        })),
      },
    });
    h.interruptAfter("request");
    await rejects(() => h.run("requests", "publishBrief", { run }));
    assert(bySpec("request").length === 1 && !bySpec("message").length);
    const saved = store.get(name)!.attributes;
    assert(BriefRun.parse(saved).picks.length === 2);
    await h.run("requests", "pauseBrief", {
      id,
      revision: 1,
      actor: "operator",
      key: crypto.randomUUID(),
    });
    // Advance the fixture past its research deadline.
    saved.deadline = "2025-12-01T10:00:00Z";
    await h.run("requests", "dueBrief", {});
    await h.run("requests", "dueBrief", {});
    await h.run("requests", "publishBrief", { run });
    const request = RequestSchema.parse(bySpec("request")[0]);
    assert(
      bySpec("request").length === 1 && bySpec("message").length === 1 &&
        bySpec("briefDecision").length === 1,
    );
    assert(bySpec("briefDecision")[0].requestId === request.id);
    assert(bySpec("message")[0].requestId === request.id);
    assert(bySpec("briefDecision")[0].actor === "automation");
    deepStrictEqual(request.discovery, {
      brief: id,
      run,
      pick: bySpec("briefDecision")[0].pick,
      revision: 1,
      automatic: true,
      actor: "automation",
    });
    assert(bySpec("briefRevision")[0].actor === "board");
    assert(bySpec("briefRun")[0].queuedBy === "board");
    assert(bySpec("brief")[0].actor === "operator" && bySpec("brief")[0].paused);
    assert(bySpec("briefRun")[0].automaticDone);
  }));
