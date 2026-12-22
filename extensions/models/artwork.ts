import { z } from "npm:zod@4.5.1";
import { createHash } from "node:crypto";
import { episodeCatalogId, movieCatalogId, seriesCatalogId } from "./_lib/catalog_identity.ts";
import {
  ArtworkAsset,
  ArtworkChoice,
  ArtworkRecord,
  ArtworkSelection,
  ArtworkUrl,
  jpegDimensions,
} from "./_lib/artwork.ts";
import { invoke, type Runtime } from "./_lib/runtime.ts";

const Globals = z.object({ tmdb: z.boolean().default(false) });
type Context = Runtime & { globalArgs: z.infer<typeof Globals> };

async function image(url: string, signal: AbortSignal) {
  const response = await fetch(ArtworkUrl.parse(url), {
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  });
  if (!response.ok || !response.body) throw Error("Artwork unavailable");
  const bytes = new Uint8Array(370000);
  const reader = response.body.getReader();
  let at = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (at + value.length > bytes.length) throw Error("Artwork exceeds size limit");
      bytes.set(value, at);
      at += value.length;
    }
  } finally {
    await reader.cancel();
  }
  const jpeg = bytes.subarray(0, at);
  return {
    asset: ArtworkAsset.parse({
      digest: createHash("sha256").update(jpeg).digest("hex"),
      jpeg: jpeg.toBase64(),
    }),
    ...jpegDimensions(jpeg),
  };
}

type Subject = {
  key: string;
  id: number;
  type: "movie" | "show" | "episode";
};

async function provider(ctx: Context, subject: Subject) {
  if (subject.type === "movie") {
    const [row] = await invoke(ctx, "request-metadata", "movieArtwork", { id: subject.id });
    const { poster } = z.object({ poster: z.string().nullable() }).parse(row?.attributes);
    if (!poster) return;
    return {
      source: "https://image.tmdb.org/t/p/w500" + poster,
      thumbnail: "https://image.tmdb.org/t/p/w185" + poster,
      attribution: "TMDB",
      language: null,
      creditUrl: "https://www.themoviedb.org/movie/" + subject.id,
      terms: "https://www.themoviedb.org/api-terms-of-use",
    };
  }
  const path = (subject.type === "show" ? "/shows/" : "/episodes/") + subject.id;
  const response = await fetch("https://api.tvmaze.com" + path, {
    redirect: "error",
    signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(5000)]),
  });
  if (!response.ok) throw Error("TVmaze unavailable");
  const row = z.object({
    id: z.number(),
    image: z.object({ medium: ArtworkUrl, original: ArtworkUrl }).nullable(),
  }).parse(await response.json());
  if (row.id !== subject.id || !row.image) return;
  return {
    source: row.image.original,
    thumbnail: row.image.medium,
    attribution: "TVmaze",
    language: null,
    creditUrl: "https://www.tvmaze.com" + path,
    terms: "https://www.tvmaze.com/api#licensing",
  };
}

/** Cache posters and stills with the media identities they describe. */
export const model = {
  type: "@funsaized/hoardarr/artwork",
  version: "2026.12.22.1",
  upgrades: [{
    toVersion: "2026.12.22.1",
    description: "Retain cached artwork and support clearing a subject selection",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }],
  globalArguments: Globals,
  resources: {
    artwork: {
      schema: ArtworkRecord,
      description: "Identity-bound cached poster or still",
      lifetime: "infinite",
      garbageCollection: 3,
    },
    image: {
      schema: ArtworkAsset,
      description: "JPEG variant addressed by its content digest",
      lifetime: "infinite",
      garbageCollection: 1,
    },
    artworkAttempt: {
      schema: z.object({ retryAfter: z.number() }),
      description: "Provider backoff for missing images or a failed read",
      lifetime: "30d",
      garbageCollection: 1,
    },
  },
  methods: {
    refresh: {
      description: "Cache a bounded batch of identity-matched artwork and owner overrides.",
      arguments: z.object({}),
      execute: async (_: unknown, ctx: Context) => {
        const [choices, catalog, episodes, saved, attempts] = await Promise.all([
          ctx.readModelData("requests", "artworkChoice"),
          ctx.readModelData("movie-catalog", "movie"),
          ctx.readModelData("episode-catalog", "episode"),
          ctx.readModelData("artwork", "artwork"),
          ctx.readModelData("artwork", "artworkAttempt"),
        ]);
        const existing = new Map(saved.map((r) => [String(r.attributes.subject), r.attributes]));
        const backoff = new Map(attempts.map((r) => [r.name, Number(r.attributes.retryAfter)]));
        const subjects = new Map<string, Subject>();
        for (const { attributes: m } of catalog) {
          const key = "m-" + movieCatalogId(m);
          if (ctx.globalArgs.tmdb && typeof m.tmdbId === "number") {
            subjects.set(key, { key, id: m.tmdbId, type: "movie" });
          }
        }
        for (const { attributes: e } of episodes) {
          if (typeof e.tvmazeSeriesId === "number") {
            const key = "s-" + seriesCatalogId(e);
            subjects.set(key, { key, id: e.tvmazeSeriesId, type: "show" });
          }
          if (typeof e.tvmazeEpisodeId === "number") {
            const key = "e-" + episodeCatalogId(e);
            subjects.set(key, { key, id: e.tvmazeEpisodeId, type: "episode" });
          }
        }
        const byChoice = new Map(choices.flatMap(({ attributes }) => {
          if (ArtworkSelection.parse(attributes).reset) return [];
          const choice = ArtworkChoice.parse(attributes);
          return [[choice.subject, choice] as const];
        }));
        const handles = [];
        let budget = 3;
        for (const key of new Set([...byChoice.keys(), ...subjects.keys()])) {
          if (!budget) break;
          ctx.signal.throwIfAborted();
          const override = byChoice.get(key);
          const old = existing.get(key);
          if (
            old &&
            (!override && !old.override ||
              override && old.override && old.source === override.source &&
                old.attribution === override.attribution)
          ) continue;
          const attemptKey = "attempt-" + key +
            (override
              ? "-" + createHash("sha256").update(override.source).digest("hex").slice(0, 12)
              : "");
          if ((backoff.get(attemptKey) ?? 0) > Date.now()) continue;
          budget--;
          try {
            const source = override
              ? {
                ...override,
                thumbnail: override.source.replace("/t/p/w500/", "/t/p/w185/"),
                language: null,
                creditUrl: override.source,
                terms: new URL(override.source).hostname === "static.tvmaze.com"
                  ? "https://www.tvmaze.com/api#licensing"
                  : "https://www.themoviedb.org/api-terms-of-use",
              }
              : await provider(ctx, subjects.get(key)!);
            if (!source) throw Error("No matching image");
            const thumbnail = await image(source.thumbnail, ctx.signal);
            const full = source.source === source.thumbnail
              ? thumbnail
              : await image(source.source, ctx.signal).catch(() => thumbnail);
            for (
              const asset of new Map([thumbnail, full].map((i) => [i.asset.digest, i.asset]))
                .values()
            ) {
              await ctx.writeResource("image", "image-" + asset.digest, asset);
            }
            handles.push(
              await ctx.writeResource(
                "artwork",
                "artwork-" + key,
                ArtworkRecord.parse({
                  ...source,
                  subject: key,
                  thumbnail: thumbnail.asset.digest,
                  role: key.startsWith("e-") ? "still" : "poster",
                  digest: full.asset.digest,
                  width: full.width,
                  height: full.height,
                  override: Boolean(override),
                  checkedAt: new Date().toISOString(),
                }),
              ),
            );
          } catch {
            ctx.signal.throwIfAborted();
            await ctx.writeResource("artworkAttempt", attemptKey, {
              retryAfter: Date.now() + 86400000,
            });
          }
        }
        return { dataHandles: handles };
      },
    },
  },
};
