import { homeReleaseWindow } from "./_lib/home_release.ts";
import { resolutionKey as trackedResolutionKey } from "./_lib/tracked_tv.ts";
/** Weekly TMDB digital-release discovery extension for Hoardarr. @module */
import { z } from "npm:zod@4.5.1";
import { readTmdbMovie, tmdbReader } from "./_lib/request_metadata.ts";

const TMDB_BASE = "https://api.themoviedb.org/3";
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 8 * 1024;
const FETCH_TIMEOUT_MS = 30_000;
const TMDB_DEFAULT_PAGE_SIZE = 20;
const MAX_PAGES = 10;
const SPEC_MOVIE = "digitalReleaseMovie";
const SPEC_RUN = "digitalReleaseRun";
const SPEC_MOVIE_DATES = "movieReleaseDates";
const MOVIE_DATES_INSTANCE = "movie-release-dates-current";
const SPEC_EPISODE = "airedEpisode";
const SPEC_EPISODE_RUN = "airedEpisodeRun";
const MOVIE_INSTANCE_PREFIX = "digital-release-movie-";
const EPISODE_INSTANCE_PREFIX = "aired-episode-";

const NowPlayingArgsSchema = z.object({
  region: z
    .string()
    .length(2)
    .regex(/^[A-Z]{2}$/)
    .default("US")
    .describe("ISO 3166-1 alpha-2 region for digital-release query"),
  language: z
    .string()
    .min(2)
    .max(10)
    .regex(/^[a-z]{2}(-[A-Z]{2})?$/)
    .default("en-US")
    .describe("BCP 47 language tag for digital-release query"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(5)
    .describe("Maximum number of new movies to record this week"),
  excludeIds: z
    .array(z.number().int().positive())
    .max(5000)
    .default([])
    .describe("TMDB ids already queued or completed in the movie catalog"),
});

const DiscoveredMovieSchema = z.object({
  tmdbId: z.number().int().positive(),
  title: z.string().min(1).max(500),
  releaseDate: z
    .string()
    .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/)
    .nullable(),
  digitalReleaseDate: z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/).nullable().optional(),
  originalReleaseDate: z.iso.date().optional(),
  year: z.number().int().min(1800).max(2200).nullable(),
  overview: z.string().max(5000).nullable(),
  isoWeek: z.string().regex(/^\d{4}-W\d{2}$/),
  discoveredAt: z.iso.datetime(),
  region: z.string().length(2),
  language: z.string().min(2).max(10),
});

const MovieDatesArgs = z.object({ ids: z.array(z.number().int().positive()).min(1).max(50) });
const MovieDates = z.object({
  tmdbId: z.number().int().positive(),
  originalReleaseDate: z.iso.date(),
  digitalReleaseDate: DiscoveredMovieSchema.shape.digitalReleaseDate,
});

const WeekRunSchema = z.object({
  isoWeek: z.string().regex(/^\d{4}-W\d{2}$/),
  region: z.string().length(2),
  language: z.string().min(2).max(10),
  completedAt: z.iso.datetime(),
  movieCount: z.number().int().nonnegative(),
  skippedInvalid: z.number().int().nonnegative(),
  page: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative().nullable(),
  totalResults: z.number().int().nonnegative().nullable(),
  returnedResults: z.number().int().nonnegative(),
  truncated: z.boolean(),
});

const NowPlayingResponseSchema = z.object({
  page: z.number().int().nonnegative(),
  total_pages: z.number().int().nonnegative().optional(),
  total_results: z.number().int().nonnegative().optional(),
  results: z.array(
    z.object({
      id: z.number().int().positive(),
      title: z.string().optional(),
      original_title: z.string().optional(),
      overview: z.string().nullable().optional(),
      release_date: z.string().nullable().optional(),
    }),
  ),
});

const ShowConfigSchema = z.object({
  name: z.string().min(1).max(500).optional(),
  year: z.number().int().min(1900).max(2200).optional(),
  tmdbId: z.number().int().positive().optional(),
  category: z.enum(["tv", "anime"]).default("tv"),
});

const AiredEpisodesArgsSchema = z.object({
  shows: z.array(ShowConfigSchema).min(1).max(100),
  excludeIds: z.array(z.number().int().positive()).max(20_000).default([]),
  limit: z.number().int().min(1).max(20000).default(20000),
});

const AiredEpisodeSchema = z.object({
  tmdbEpisodeId: z.number().int().positive(),
  showTmdbId: z.number().int().positive(),
  showName: z.string().min(1).max(500),
  showYear: z.number().int().min(1800).max(3000).optional(),
  seasonNumber: z.number().int().positive(),
  episodeNumber: z.number().int().positive(),
  episodeTitle: z.string().min(1).max(500).nullable(),
  airDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  discoveredAt: z.iso.datetime(),
  category: z.enum(["tv", "anime"]),
});

const AiredEpisodeRunSchema = z.object({
  polledAt: z.iso.datetime(),
  showCount: z.number().int().nonnegative(),
  eligibleCount: z.number().int().nonnegative(),
  episodeCount: z.number().int().nonnegative(),
  excludedCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
});

const ShowDetailsResponseSchema = z.object({
  external_ids: z.object({
    imdb_id: z.string().nullish(),
    tvdb_id: z.number().int().positive().nullish(),
  }).optional(),
  first_air_date: z.string().nullable().optional(),
  id: z.number().int().positive(),
  name: z.string().min(1),
  seasons: z
    .array(
      z.object({
        season_number: z.number().int().nonnegative(),
      }),
    )
    .default([]),
});

const SeasonResponseSchema = z.object({
  episodes: z
    .array(
      z.object({
        id: z.number().int().positive(),
        name: z.string().nullable().optional(),
        air_date: z.string().nullable().optional(),
        episode_number: z.number().int().positive(),
        season_number: z.number().int().positive(),
      }),
    )
    .default([]),
});

type NowPlayingArgs = z.infer<typeof NowPlayingArgsSchema>;
type ExecuteNowPlayingArgs = Omit<NowPlayingArgs, "excludeIds"> & {
  excludeIds?: number[];
};
type DiscoveredMovie = z.infer<typeof DiscoveredMovieSchema>;
type NowPlayingResponse = z.infer<typeof NowPlayingResponseSchema>;
type NowPlayingResult = NowPlayingResponse["results"][number];
type AiredEpisodesArgs = z.infer<typeof AiredEpisodesArgsSchema>;
type AiredEpisode = z.infer<typeof AiredEpisodeSchema>;

type Context = {
  signal: AbortSignal;
  globalArgs: { apiKey: string };
  readResource(instanceName: string): Promise<Record<string, unknown> | null>;
  writeResource(
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ): Promise<{ name: string }>;
  logger: {
    info(message: string, properties?: Record<string, unknown>): void;
    warning(message: string, properties?: Record<string, unknown>): void;
  };
};

type FetchDeps = {
  fetchImpl: typeof fetch;
  now?: () => Date;
};

function originalDateReader(context: Context, fetchImpl: typeof fetch) {
  const read = tmdbReader(context, fetchImpl);
  return async (id: number) => {
    const { release_date } = await readTmdbMovie(id, read);
    const date = z.iso.date().safeParse(release_date);
    return date.success && yearFromRelease(date.data) !== null ? date.data : null;
  };
}

async function lookupMovieReleaseDates(
  { ids }: z.infer<typeof MovieDatesArgs>,
  context: Context,
  deps: FetchDeps = { fetchImpl: fetch },
) {
  const getOriginalDate = originalDateReader(context, deps.fetchImpl);
  const movies: z.infer<typeof MovieDates>[] = [];
  for (let offset = 0; offset < ids.length; offset += 5) {
    context.signal.throwIfAborted();
    const results = await Promise.allSettled(
      ids.slice(offset, offset + 5).map(async (tmdbId) => {
        const originalReleaseDate = await getOriginalDate(tmdbId);
        if (!originalReleaseDate) return null;
        const discovery = await context.readResource(movieInstanceName(tmdbId));
        return MovieDates.parse({
          tmdbId,
          originalReleaseDate,
          digitalReleaseDate: discovery?.digitalReleaseDate ?? discovery?.releaseDate,
        });
      }),
    );
    context.signal.throwIfAborted();
    for (const result of results) {
      if (result.status === "fulfilled" && result.value) movies.push(result.value);
    }
  }
  if (movies.length < ids.length) {
    context.logger.warning("Some original movie release dates could not be verified", {
      requested: ids.length,
      verified: movies.length,
    });
  }
  return {
    dataHandles: [await context.writeResource(SPEC_MOVIE_DATES, MOVIE_DATES_INSTANCE, { movies })],
  };
}

function isoWeek(date: Date): string {
  // ponytail: ISO 8601 week - copy-once, deterministic. UTC anchor avoids
  // TZ drift across workflow runs.
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function runMarkerName(week: string, region: string, language: string): string {
  return `digital-week-${week}-${region}-${language}`;
}

function movieInstanceName(tmdbId: number): string {
  return `${MOVIE_INSTANCE_PREFIX}${tmdbId}`;
}

function episodeInstanceName(tmdbEpisodeId: number): string {
  return `${EPISODE_INSTANCE_PREFIX}${tmdbEpisodeId}`;
}

function yearFromRelease(releaseDate: string | null): number | null {
  if (!releaseDate) return null;
  const year = Number(releaseDate.slice(0, 4));
  return Number.isInteger(year) && year >= 1800 && year <= 2200 ? year : null;
}

function joinChunks(chunks: Uint8Array[], size: number): Uint8Array {
  const output = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

async function readBounded(
  stream: ReadableStream<Uint8Array>,
  limit: number,
  label: string,
): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new Error(`${label} exceeded ${limit} bytes`);
      }
      chunks.push(value.slice());
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(joinChunks(chunks, size));
}

async function readErrorBody(response: Response): Promise<string> {
  if (!response.body) return "";
  try {
    return await readBounded(response.body, MAX_ERROR_BODY_BYTES, "TMDB error body");
  } catch {
    return "";
  }
}

async function tmdbNowPlaying(
  apiKey: string,
  region: string,
  language: string,
  page: number,
  signal: AbortSignal,
  deps: FetchDeps = { fetchImpl: fetch },
): Promise<NowPlayingResponse> {
  if (signal.aborted) throw new Error("TMDB fetch cancelled before launch");
  const url = new URL(`${TMDB_BASE}/discover/movie`);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("region", region);
  url.searchParams.set("language", language);
  url.searchParams.set("with_release_type", "4");
  const { start, end } = homeReleaseWindow(deps.now?.() ?? new Date());
  url.searchParams.set("release_date.gte", start);
  url.searchParams.set("release_date.lte", end);
  url.searchParams.set("sort_by", "popularity.desc");
  url.searchParams.set("page", String(page));
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(
    () => controller.abort(new Error("TMDB fetch timed out")),
    FETCH_TIMEOUT_MS,
  );
  try {
    const response = await deps.fetchImpl(url.toString(), {
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await readErrorBody(response);
      const retryAfter = response.headers.get("retry-after") ?? response.headers.get("Retry-After");
      const details: string[] = [];
      if (retryAfter) details.push(`Retry-After=${retryAfter}`);
      if (body) details.push(`body=${body.slice(0, 500)}`);
      const suffix = details.length > 0 ? ` ${details.join("; ")}` : "";
      throw new Error(`TMDB API error: HTTP ${response.status}${suffix}`);
    }
    if (!response.body) {
      throw new Error("TMDB response had no body");
    }
    const text = await readBounded(
      response.body,
      MAX_RESPONSE_BYTES,
      "TMDB digital-release response",
    );
    return NowPlayingResponseSchema.parse(JSON.parse(text));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

async function tmdbGet<T>(
  path: string,
  apiKey: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  deps: FetchDeps = { fetchImpl: fetch },
): Promise<T> {
  if (signal.aborted) throw new Error("TMDB fetch cancelled before launch");
  const url = new URL(`${TMDB_BASE}${path}`);
  url.searchParams.set("api_key", apiKey);
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(
    () => controller.abort(new Error("TMDB fetch timed out")),
    FETCH_TIMEOUT_MS,
  );
  try {
    const response = await deps.fetchImpl(url.toString(), {
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await readErrorBody(response);
      throw new Error(
        `TMDB API error: HTTP ${response.status}${body ? ` body=${body.slice(0, 500)}` : ""}`,
      );
    }
    if (!response.body) throw new Error("TMDB response had no body");
    const text = await readBounded(response.body, MAX_RESPONSE_BYTES, "TMDB TV response");
    return schema.parse(JSON.parse(text));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

async function executeAiredEpisodes(
  args: AiredEpisodesArgs,
  context: Context,
  deps: FetchDeps = { fetchImpl: fetch },
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const { apiKey } = context.globalArgs;
  if (!apiKey) throw new Error("apiKey global argument is required");
  const polledAt = (deps.now?.() ?? new Date()).toISOString();
  const today = polledAt.slice(0, 10);
  const excluded = new Set(args.excludeIds);
  const seen = new Set<number>();
  const eligible: AiredEpisode[] = [];
  let excludedCount = 0;

  const resolutionHandles: Array<{ name: string }> = [];
  for (const show of args.shows) {
    const resolutionKey = trackedResolutionKey(show);
    const prior = await context.readResource(resolutionKey);
    let id = show.tmdbId ?? (prior?.tmdbId as number | null);
    if (!id && show.name) {
      const candidates = await tmdbGet(
        `/search/tv?query=${encodeURIComponent(show.name)}`,
        apiKey,
        z.object({
          results: z.array(
            z.object({
              id: z.number().int().positive(),
              name: z.string(),
              original_name: z.string().optional(),
              first_air_date: z.string().optional(),
              popularity: z.number().optional(),
            }),
          ),
        }),
        context.signal,
        deps,
      );
      const normalize = (name: string) =>
        name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      const matches = candidates.results.filter((c) =>
        (normalize(c.name) === normalize(show.name!) ||
          normalize(c.original_name ?? "") === normalize(show.name!)) &&
        (!show.year || c.first_air_date?.startsWith(String(show.year)))
      );
      matches.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0) || a.id - b.id);
      id = matches.length === 1 ? matches[0].id : null;
    }
    if (!id) {
      resolutionHandles.push(
        await context.writeResource("resolvedShow", resolutionKey, {
          requestedName: show.name ?? "",
          tmdbId: null,
          title: null,
          year: null,
          url: null,
          status: "pending",
          checkedAt: polledAt,
        }),
      );
      continue;
    }
    const details = await tmdbGet(
      `/tv/${id}?append_to_response=external_ids`,
      apiKey,
      ShowDetailsResponseSchema,
      context.signal,
      deps,
    );
    if (details.id !== id) throw new Error("Series lookup returned a conflicting TMDB identity");
    const imdbId = details.external_ids?.imdb_id ?? (prior?.tmdbId === id ? prior.imdbId : null);
    const tvdbId = details.external_ids?.tvdb_id ?? (prior?.tmdbId === id ? prior.tvdbId : null);
    resolutionHandles.push(
      await context.writeResource("resolvedShow", resolutionKey, {
        requestedName: show.name ?? details.name,
        ...(typeof imdbId === "string" && /^tt\d{7,12}$/.test(imdbId) ? { imdbId } : {}),
        ...(typeof tvdbId === "number" ? { tvdbId } : {}),
        tmdbId: id,
        title: details.name,
        year: details.first_air_date ? Number(details.first_air_date.slice(0, 4)) : null,
        url: `https://www.themoviedb.org/tv/${id}`,
        status: "resolved",
        checkedAt: polledAt,
      }),
    );
    for (const season of details.seasons) {
      if (season.season_number === 0) continue;
      const seasonData = await tmdbGet(
        `/tv/${id}/season/${season.season_number}`,
        apiKey,
        SeasonResponseSchema,
        context.signal,
        deps,
      );
      for (const raw of seasonData.episodes) {
        if (!raw.air_date || raw.air_date > today || seen.has(raw.id)) continue;
        seen.add(raw.id);
        if (excluded.has(raw.id)) {
          excludedCount++;
          continue;
        }
        eligible.push({
          tmdbEpisodeId: raw.id,
          showTmdbId: details.id,
          showName: details.name,
          ...(details.first_air_date
            ? { showYear: Number(details.first_air_date.slice(0, 4)) }
            : {}),
          seasonNumber: raw.season_number,
          episodeNumber: raw.episode_number,
          episodeTitle: raw.name?.trim() || null,
          airDate: raw.air_date,
          discoveredAt: polledAt,
          category: show.category,
        });
      }
    }
  }

  eligible.sort(
    (a, b) =>
      b.airDate.localeCompare(a.airDate) ||
      b.seasonNumber - a.seasonNumber ||
      b.episodeNumber - a.episodeNumber ||
      a.tmdbEpisodeId - b.tmdbEpisodeId,
  );
  const selected = eligible.slice(0, args.limit);
  const handles: Array<{ name: string }> = [...resolutionHandles];
  for (const episode of selected) {
    handles.push(
      await context.writeResource(
        SPEC_EPISODE,
        episodeInstanceName(episode.tmdbEpisodeId),
        episode,
      ),
    );
  }
  // Write the run marker last so partial TMDB failures never look complete.
  handles.push(
    await context.writeResource(SPEC_EPISODE_RUN, "aired-episode-run-current", {
      polledAt,
      showCount: args.shows.length,
      eligibleCount: eligible.length,
      episodeCount: selected.length,
      excludedCount,
      truncated: eligible.length > selected.length,
    }),
  );
  context.logger.info("airedEpisodes completed", {
    shows: args.shows.length,
    eligible: eligible.length,
    written: selected.length,
    excluded: excludedCount,
  });
  return { dataHandles: handles };
}

function toDiscovered(
  raw: NowPlayingResult,
  week: string,
  region: string,
  language: string,
  discoveredAt: string,
  originalReleaseDate?: string,
): DiscoveredMovie | null {
  const title = (raw.title ?? raw.original_title ?? "").trim();
  if (title.length === 0) return null;
  const releaseDate = raw.release_date ?? null;
  return {
    tmdbId: raw.id,
    title,
    releaseDate,
    digitalReleaseDate: releaseDate,
    ...(originalReleaseDate ? { originalReleaseDate } : {}),
    year: yearFromRelease(originalReleaseDate ?? null),
    overview: raw.overview ?? null,
    isoWeek: week,
    discoveredAt,
    region,
    language,
  };
}

async function executeNowPlaying(
  args: ExecuteNowPlayingArgs,
  context: Context,
  deps: FetchDeps = { fetchImpl: fetch },
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const { region, language, limit, excludeIds = [] } = args;
  const { apiKey } = context.globalArgs;
  if (!apiKey) throw new Error("apiKey global argument is required");
  const week = isoWeek(new Date());
  const markerName = runMarkerName(week, region, language);
  context.logger.info("nowPlaying starting", { week, region, language, limit });
  const existing = await context.readResource(markerName);
  if (existing !== null) {
    context.logger.info("nowPlaying already completed for the current ISO week", {
      week,
      region,
      language,
    });
    return { dataHandles: [] };
  }
  const discoveredAt = new Date().toISOString();
  const seen = new Set<number>();
  const getOriginalDate = originalDateReader(context, deps.fetchImpl);
  const excluded = new Set(excludeIds);
  const existingThisWeek = new Set<number>();
  const movies: DiscoveredMovie[] = [];
  let skippedInvalid = 0;
  let page = 1;
  let totalPages: number | null = null;
  let totalResults: number | null = null;
  let returnedResults = 0;
  let truncated = false;
  while (page <= MAX_PAGES && existingThisWeek.size + movies.length < limit) {
    const response = await tmdbNowPlaying(apiKey, region, language, page, context.signal, deps);
    totalPages = response.total_pages ?? null;
    totalResults = response.total_results ?? null;
    returnedResults += response.results.length;
    let remainingOnPage = false;
    for (const [index, raw] of response.results.entries()) {
      if (seen.has(raw.id)) continue;
      seen.add(raw.id);
      const prior = await context.readResource(movieInstanceName(raw.id));
      if (prior !== null) {
        if (prior.isoWeek === week) existingThisWeek.add(raw.id);
        if (existingThisWeek.size + movies.length === limit) {
          remainingOnPage = index < response.results.length - 1;
          break;
        }
        continue;
      }
      if (excluded.has(raw.id)) continue;
      const title = (raw.title ?? raw.original_title ?? "").trim();
      const originalReleaseDate = title ? await getOriginalDate(raw.id) : null;
      if (!originalReleaseDate) {
        skippedInvalid++;
        continue;
      }
      const movie = toDiscovered(raw, week, region, language, discoveredAt, originalReleaseDate);
      if (movie) movies.push(movie);
      if (existingThisWeek.size + movies.length === limit) {
        remainingOnPage = index < response.results.length - 1;
        break;
      }
    }
    const hasMorePages = totalPages !== null
      ? page < totalPages
      : response.results.length >= TMDB_DEFAULT_PAGE_SIZE;
    if (existingThisWeek.size + movies.length === limit) {
      truncated = remainingOnPage || hasMorePages;
      break;
    }
    if (!hasMorePages) break;
    if (page === MAX_PAGES) {
      truncated = true;
      break;
    }
    page++;
  }
  const handles: Array<{ name: string }> = [];
  for (const movie of movies) {
    handles.push(await context.writeResource(SPEC_MOVIE, movieInstanceName(movie.tmdbId), movie));
  }
  // ponytail: write run marker last so partial failures retry next run.
  const marker = await context.writeResource(SPEC_RUN, markerName, {
    isoWeek: week,
    region,
    language,
    completedAt: discoveredAt,
    movieCount: existingThisWeek.size + movies.length,
    skippedInvalid,
    page,
    totalPages,
    totalResults,
    returnedResults,
    truncated,
  });
  handles.push(marker);
  context.logger.info("nowPlaying completed", {
    week,
    region,
    language,
    written: movies.length,
    skippedInvalid,
    truncated,
  });
  return { dataHandles: handles };
}

/** Hoardarr weekly movie discovery extension for the Keeb TMDB type. */
export const extension = {
  type: "@keeb/tmdb-lookup",
  resources: {
    [SPEC_MOVIE_DATES]: {
      description: "Verified original release dates for waiting catalog movies.",
      schema: z.object({ movies: z.array(MovieDates) }),
      lifetime: "7d" as const,
      garbageCollection: 2,
    },
    resolvedShow: {
      description: "Persisted automatic series identity or pending lookup",
      schema: z.object({
        requestedName: z.string(),
        imdbId: z.string().optional(),
        tvdbId: z.number().int().positive().optional(),
        tmdbId: z.number().nullable(),
        title: z.string().nullable(),
        year: z.number().nullable(),
        url: z.string().nullable(),
        status: z.enum(["pending", "resolved"]),
        checkedAt: z.iso.datetime(),
      }),
      lifetime: "infinite" as const,
      garbageCollection: 100,
    },
    [SPEC_MOVIE]: {
      description:
        "One movie from the current US digital-release list; instance name is digital-release-movie-<tmdbId>.",
      schema: DiscoveredMovieSchema,
      lifetime: "infinite" as const,
      garbageCollection: 200,
    },
    [SPEC_RUN]: {
      description:
        "Marker that records a completed TMDB digital-release ISO-week run with page totals and truncation flag.",
      schema: WeekRunSchema,
      lifetime: "infinite" as const,
      garbageCollection: 200,
    },
    [SPEC_EPISODE]: {
      description: "One aired episode missing from the caller's catalog, keyed by TMDB episode id.",
      schema: AiredEpisodeSchema,
      lifetime: "infinite" as const,
      garbageCollection: 500,
    },
    [SPEC_EPISODE_RUN]: {
      description: "Latest configured-show episode poll summary.",
      schema: AiredEpisodeRunSchema,
      lifetime: "infinite" as const,
      garbageCollection: 50,
    },
  },
  methods: [
    {
      lookupMovieReleaseDates: {
        description: "Look up original release dates by exact TMDB movie ID.",
        arguments: MovieDatesArgs,
        execute: lookupMovieReleaseDates,
      },
    },
    {
      digitalReleases: {
        description:
          "Fetch new popular digital releases once per ISO week, excluding known TMDB ids and paging until the limit is met.",
        arguments: NowPlayingArgsSchema,
        execute: executeNowPlaying,
      },
    },
    {
      airedEpisodes: {
        description:
          "Poll configured TMDB shows and write the newest aired episodes not present in the caller's catalog.",
        arguments: AiredEpisodesArgsSchema,
        execute: executeAiredEpisodes,
      },
    },
  ],
};

/** Pure helpers and dependency-injected execute exposed to unit tests. */
export const testing = {
  isoWeek,
  runMarkerName,
  movieInstanceName,
  episodeInstanceName,
  yearFromRelease,
  toDiscovered,
  tmdbNowPlaying,
  tmdbGet,
  executeNowPlaying,
  lookupMovieReleaseDates,
  executeAiredEpisodes,
  schemas: {
    args: NowPlayingArgsSchema,
    movie: DiscoveredMovieSchema,
    run: WeekRunSchema,
    response: NowPlayingResponseSchema,
    airedEpisodesArgs: AiredEpisodesArgsSchema,
    airedEpisode: AiredEpisodeSchema,
    airedEpisodeRun: AiredEpisodeRunSchema,
    showDetails: ShowDetailsResponseSchema,
    seasonResponse: SeasonResponseSchema,
  },
};
