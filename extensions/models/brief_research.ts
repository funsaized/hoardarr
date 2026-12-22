import { alternatives } from "./_lib/curator_fixture.ts";
import { z } from "npm:zod@4.5.1";
import {
  BriefObservation,
  BriefRun,
  canonical,
  publicCitation,
  PublicLink,
  Sighting,
} from "./_lib/briefs.ts";
import { invoke, type Runtime } from "./_lib/runtime.ts";

const Globals = z.object({
  feeds: z.array(z.string()).max(8).default([]),
  fixture: z.boolean().default(false),
  browser: z.boolean().default(false),
});
const Collect = z.object({ run: BriefRun.shape.id });
const Release = z.object({
  kind: z.literal("digital"),
  region: z.string().regex(/^[A-Z]{2}$/),
  date: z.iso.date(),
  source: PublicLink,
});

function fixture(region: string, now: string) {
  return [
    { title: "Hoardarr Demo", year: 2026, tmdbId: 1, minutes: 97 },
    { title: "Friday Signal", year: 2025, imdbId: "tt98765001", minutes: 104 },
    { title: "Friday Signal", year: 2008, imdbId: "tt98765002", minutes: 132 },
  ].map((movie) =>
    Sighting.parse({
      ...movie,
      genres: ["Thriller"],
      language: "Korean",
      release: { region, date: "2026-01-01" },
      evidence: [{
        url: "https://example.test/film/" + movie.year,
        retrievedAt: now,
        claims: ["identity", "language", "runtime", "genre", "home-release"],
      }],
    })
  );
}

// The discovery feed is evidence only. The isolated browser may open movie
// listings from this provider, without query parameters or redirects supplied by a feed.
/** Return the Apple movie listing URL only if it matches the requested region. */
export function storefrontPage(value: string, region: string) {
  const url = publicCitation(value);
  if (!url || url.length >= 1200) return;
  const { hostname, pathname } = new URL(url);
  if (!["itunes.apple.com", "tv.apple.com"].includes(hostname)) return;
  const path = /^\/([a-z]{2})\/movie\/[^/]/i.exec(pathname);
  return path && path[1].toUpperCase() === region ? url : undefined;
}

const AppleEntry = z.object({
  kind: z.literal("feature-movie"),
  trackName: z.string().min(1).max(500),
  trackViewUrl: PublicLink,
  releaseDate: z.iso.datetime({ offset: true }),
  trackTimeMillis: z.number().positive().optional(),
  primaryGenreName: z.string().max(60).optional(),
  trackPrice: z.number().nonnegative().optional(),
  trackRentalPrice: z.number().nonnegative().optional(),
  trackHdPrice: z.number().nonnegative().optional(),
  trackHdRentalPrice: z.number().nonnegative().optional(),
});

async function storefront(run: z.infer<typeof BriefRun>, signal: AbortSignal) {
  const { settings } = run.brief;
  const term = [...settings.genres, ...settings.preferences, settings.language]
    .filter(Boolean).join(" ") || settings.text;
  const url = new URL("https://itunes.apple.com/search");
  url.search = new URLSearchParams({
    term: term.slice(0, 200),
    country: settings.region,
    media: "movie",
    entity: "movie",
    limit: "20",
  }).toString();
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  if (!response.ok || !response.body) throw Error("Storefront unavailable");
  const reader = response.body.getReader(), chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 512 * 1024) throw Error("Storefront response exceeds budget");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const { results } = z.object({ results: z.array(z.unknown()).max(20) }).parse(
    JSON.parse(new TextDecoder().decode(bytes)),
  );
  const now = new Date().toISOString();
  return results.flatMap((item): z.infer<typeof Sighting>[] => {
    const entry = AppleEntry.safeParse(item);
    if (!entry.success) return [];
    const e = entry.data;
    const page = storefrontPage(e.trackViewUrl, settings.region);
    if (!page) return [];
    const offered = [e.trackPrice, e.trackRentalPrice, e.trackHdPrice, e.trackHdRentalPrice]
      .some((price) => price !== undefined);
    const year = Number(e.releaseDate.slice(0, 4));
    const minutes = e.trackTimeMillis ? Math.ceil(e.trackTimeMillis / 60000) : undefined;
    const movie = Sighting.safeParse({
      title: e.trackName,
      year,
      minutes,
      genres: e.primaryGenreName ? [e.primaryGenreName] : [],
      release: offered ? { region: settings.region, date: now.slice(0, 10) } : undefined,
      evidence: [{
        url: page,
        retrievedAt: now,
        claims: [
          "identity",
          ...(minutes ? ["runtime"] : []),
          ...(e.primaryGenreName ? ["genre"] : []),
          ...(offered ? ["home-release"] : []),
        ],
      }],
    });
    return movie.success ? [movie.data] : [];
  });
}

async function browse(ctx: Context, region: string, candidates: z.infer<typeof Sighting>[]) {
  const eligible = candidates.filter((movie) =>
    storefrontPage(movie.evidence[0]?.url, region) === movie.evidence[0]?.url
  ).slice(0, 2);
  if (!eligible.length) return;
  const commands = eligible.flatMap((movie) => [
    ["open", movie.evidence[0].url],
    ["get", "url"],
    ["get", "title"],
    ["eval", "document.body.innerText.slice(0, 10000)"],
  ]);
  const [result] = await invoke(ctx, "research-browser", "runBatch", { commands, bail: false });
  const { steps } = z.object({
    steps: z.array(z.object({ success: z.boolean(), result: z.unknown() })).max(8),
  }).parse(result?.attributes);
  const value = (step: number, key?: string) => {
    const item = steps[step];
    if (!item?.success) return "";
    if (typeof item.result === "string") return item.result;
    return key && item.result && typeof item.result === "object"
      ? String((item.result as Record<string, unknown>)[key] ?? "")
      : "";
  };
  for (const [index, movie] of eligible.entries()) {
    const page = storefrontPage(value(index * 4 + 1, "url"), region);
    if (!page) continue;
    const title = value(index * 4 + 2, "title");
    if (
      !canonical(title).startsWith(canonical(movie.title) + " ") &&
      canonical(title) !== canonical(movie.title)
    ) continue;
    const content = value(index * 4 + 3, "result");
    const language = /(?:^|\n)Original Audio\s*\n([\p{L} -]{2,60})(?:\n|$)/iu.exec(content)?.[1];
    if (!language || !new RegExp("\\b" + movie.year + "\\b").test(content)) continue;
    movie.language = language.trim();
    movie.evidence.push({
      url: page,
      retrievedAt: new Date().toISOString(),
      claims: ["identity", "language"],
    });
  }
}

type Context = Runtime & {
  globalArgs: z.infer<typeof Globals>;
  readResource(name: string): Promise<Record<string, unknown> | null>;
};

/** Collect regional movie evidence for a specific edition of a discovery brief. */
export const model = {
  type: "@funsaized/hoardarr/brief-research",
  version: "2026.12.22.1",
  upgrades: [{
    toVersion: "2026.12.12.1",
    description: "Keep the current research observations for each edition",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.22.1",
    description: "Retain edition evidence and restrict offline curator research to the fixture",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }],
  globalArguments: Globals,
  resources: {
    observations: {
      schema: BriefObservation,
      description: "Bounded observations committed before a brief is published",
      lifetime: "infinite",
      garbageCollection: 1,
    },
  },
  methods: {
    collect: {
      description: "Read existing release evidence and check a regional movie storefront.",
      arguments: Collect,
      execute: async ({ run: id }: z.infer<typeof Collect>, ctx: Context) => {
        const name = "observations-" + id;
        if (await ctx.readResource(name)) return { dataHandles: [] };
        const run = BriefRun.parse(
          (await ctx.readModelData("requests", "briefRun")).find((r) =>
            r.name === "brief-run-" + id
          )
            ?.attributes,
        );
        if (run.state !== "queued") return { dataHandles: [] };
        const settings = run.brief.settings, now = new Date().toISOString();
        if (run.brief.curator && !ctx.globalArgs.fixture) throw Error("Offline curator only");
        const sightings = run.brief.curator
          ? alternatives.slice()
          : ctx.globalArgs.fixture
          ? fixture(settings.region, now)
          : [];
        let note: string | undefined;
        const local = new Set(
          (await ctx.readModelData("movie-catalog", "movie"))
            .map(({ attributes }) => attributes)
            .filter((m) => m.transferredAt && !m.archivedAt)
            .map((m) => canonical(String(m.title)) + "@" + m.year),
        );
        if (!ctx.globalArgs.fixture) {
          for (const feed of ctx.globalArgs.feeds) {
            for (const row of await ctx.readModelData(feed, "releaseSuggestion")) {
              const { releases, ...item } = row.attributes;
              const release = (Array.isArray(releases) ? releases : []).map((r) =>
                Release.safeParse(r)
              ).find((r) => r.success && r.data.region === settings.region);
              if (!release?.success) continue;
              const source = publicCitation(release.data.source);
              if (!source) continue;
              const observed = Sighting.safeParse({
                ...item,
                release: { region: release.data.region, date: release.data.date },
                evidence: [{
                  url: source,
                  retrievedAt: now,
                  claims: ["identity", "home-release"],
                }],
              });
              if (observed.success) sightings.push(observed.data);
              if (sightings.length >= 80) break;
            }
            if (sightings.length >= 80) break;
          }
          try {
            const external = await storefront(run, ctx.signal);
            if (ctx.globalArgs.browser) {
              try {
                await browse(ctx, settings.region, [
                  ...external.filter((m) => local.has(canonical(m.title) + "@" + m.year)),
                  ...external.filter((m) => !local.has(canonical(m.title) + "@" + m.year)),
                ]);
              } catch {
                ctx.signal.throwIfAborted();
                note =
                  "Some source pages were unavailable. Picks show the facts the storefront supplied.";
              }
            }
            // Retain excluded evidence so the owner can see why it did not qualify.
            sightings.push(...external);
          } catch {
            ctx.signal.throwIfAborted();
            note =
              "The regional storefront did not respond. Previously published picks are still available.";
          }
        }
        return {
          dataHandles: [
            await ctx.writeResource(
              "observations",
              name,
              BriefObservation.parse({ id, sightings, note }),
            ),
          ],
        };
      },
    },
  },
};
