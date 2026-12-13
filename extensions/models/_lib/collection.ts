import { z } from "npm:zod@4.5.1";
import { episodeCatalogId, movieCatalogId, seriesCatalogId } from "./catalog_identity.ts";
import {
  EpisodeTarget,
  fingerprint,
  IntentSchema,
  MovieTarget,
  RequestSchema,
} from "./requests.ts";

export const Subject = z.string().regex(/^[mes]-[1-9]\d{0,15}$/).refine((v) =>
  Number.isSafeInteger(Number(v.slice(2)))
);
export const CopySelection = z.strictObject({
  subject: Subject,
  season: z.number().int().nonnegative().optional(),
}).refine((v) => v.season === undefined || v.subject.startsWith("s-"), "Season requires a series");
export const Rename = z.strictObject({
  subject: Subject,
  previous: z.string().max(500),
  name: z.string().trim().min(1).max(200),
});
export const Label = Rename.pick({ subject: true, name: true });
type Row = Record<string, unknown>;
type Reader = {
  globalArgs: { movies: string; episodes: string };
  readModelData(name: string, spec: string): Promise<{ attributes: Row }[]>;
};
export async function collectionRows(ctx: Reader, selection: z.infer<typeof CopySelection>) {
  const { subject, season } = selection;
  const id = Number(subject.slice(2)),
    movie = subject.startsWith("m-"),
    series = subject.startsWith("s-");
  const rows = await ctx.readModelData(
    movie ? ctx.globalArgs.movies : ctx.globalArgs.episodes,
    movie ? "movie" : "episode",
  );
  return rows.map((r) => r.attributes).filter((r) =>
    (movie ? movieCatalogId(r) : series ? seriesCatalogId(r) : episodeCatalogId(r)) === id &&
    (season === undefined || r.seasonNumber === season)
  );
}
export function copyRequest(
  selection: z.infer<typeof CopySelection>,
  rows: Row[],
  id: string,
  key: string,
  now: string,
  absence?: { verifiedAt: string; revision: string },
) {
  const missing = rows.filter((r) => {
    if (absence) {
      return rows.length === 1 && !r.archivedAt && r.transferredAt === absence.verifiedAt;
    }
    // Preserve legacy imprecise catalog dates for an explicit fill. Never add a
    // known future airing or a metadata-only slot to this frozen set.
    if (
      selection.subject.startsWith("s-") && typeof r.airDate === "string" &&
      r.airDate > now.slice(0, 10)
    ) return false;
    return !r.transferredAt || r.archivedAt && r.status === "transferred";
  });
  if (!missing.length) throw Error("No missing copies in this selection");
  const first = missing[0],
    movie = selection.subject.startsWith("m-"),
    episode = selection.subject.startsWith("e-");
  const title = movie ? first.title : first.showName;
  const targets = missing.map((r) =>
    movie
      ? MovieTarget.parse({
        ...r,
        mediaKind: "movie",
        releaseDate: r.releaseDate ?? null,
        overview: r.overview ?? null,
        discoveredAt: r.discoveredAt ?? now,
      })
      : EpisodeTarget.parse({
        ...r,
        mediaKind: "episode",
        airDate: typeof r.airDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.airDate)
          ? r.airDate
          : null,
        discoveredAt: r.discoveredAt ?? now,
      })
  );
  const intent = IntentSchema.parse({
    media: movie ? { ...first, mediaKind: "movie", year: first.year ?? null } : {
      mediaKind: "tv",
      title,
      year: first.showYear ?? null,
      tmdbId: first.showTmdbId,
      localId: first.seriesLocalId,
      catalogId: first.seriesCatalogId,
    },
    selection: {
      scope: movie
        ? "movie"
        : episode
        ? "episode"
        : selection.season !== undefined
        ? "season"
        : "series",
      downloadAgain: true,
      season: episode ? first.seasonNumber : selection.season,
      episode: episode ? first.episodeNumber : undefined,
    },
    category: first.category ?? "tv",
  });
  return RequestSchema.parse({
    id,
    fingerprint: fingerprint(intent),
    intent,
    text: "Get missing copies of " + title,
    acceptedAt: now,
    resolutionId: key,
    targets,
    expandedAt: now,
    ingestedAt: null,
    error: null,
    nextResolutionAt: null,
    copySelection: {
      ...selection,
      absence,
      deliveries: Object.fromEntries(
        missing.filter((r) => r.archivedAt).map(
          (r) => [movie ? "m-" + movieCatalogId(r) : "e-" + episodeCatalogId(r), r.archivedAt],
        ),
      ),
    },
  });
}
