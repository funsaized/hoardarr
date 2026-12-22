import { allowed, checkAlternate, selectorPins } from "./release_choice.ts";
import type { Runtime } from "./runtime.ts";
import { confirmedMissing, RestoreMissing } from "./copy_inspection.ts";
import { cooledHashes } from "./metadata_retry.ts";
import { JournalCandidate } from "./switch_release.ts";
import { ReleaseEvidence } from "./release_feed.ts";
import { hasMovieIdentity, movieCatalogId, MovieIdentityFields } from "./catalog_identity.ts";
/** Hoardarr local movie catalog: ingest, select, transition, reconcile, plan. @module */
import { z } from "npm:zod@4.5.1";
import { catalogRelocationMethod } from "./migration_actions.ts";
import {
  AddResultsSchema,
  moviePolicy,
  type Policy,
  PolicySchema,
  rankEligible,
  releaseHold,
} from "./policy.ts";

const MODEL_VERSION = "2026.12.22.1";
const SPEC_MOVIE = "movie";
const SPEC_PLAN = "plan";
const PLAN_INSTANCE = "plan-current";
const TITLE_YEAR_REGEX = /(^|[^0-9])(\d{4})([^0-9]|$)/;
const DigitalReleaseDate = z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/).nullable().optional();
const REJECT_RESOLUTION_REGEX = /\b(cam|hdcam|ts|telesync|hdts|tc|telecine|hdtc)\b/i;
const REJECT_EXTENSION_REGEX = /\.(exe|bat|cmd|sh|zip|rar|7z|tar|gz|bz2|xz|iso|img)$/i;

const MovieStatusSchema = z.enum([
  "wanted",
  "selected",
  "downloading",
  "seeding",
  "seed-stopped",
  "transfer-ready",
  "transferred",
  "cleanup-pending",
  "failed",
  "ignored",
]);

const DiscoveryRecordSchema = z.object({
  releaseEvidence: ReleaseEvidence.optional(),
  ...MovieIdentityFields,
  title: z.string().min(1).max(500),
  releaseDate: z
    .string()
    .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/)
    .nullable(),
  year: z.number().int().min(1800).max(2200).nullable(),
  originalReleaseDate: z.iso.date().optional(),
  digitalReleaseDate: DigitalReleaseDate,
  overview: z.string().max(5000).nullable(),
  isoWeek: z
    .string()
    .regex(/^\d{4}-W\d{2}$/)
    .optional(),
  discoveredAt: z.iso.datetime(),
  region: z.string().length(2).optional(),
  language: z.string().min(2).max(10).optional(),
}).refine(hasMovieIdentity, "Movie catalog identity required");

const ReleaseSchema = z.object({
  infoHash: z.string().min(1).max(200),
  name: z.string().min(1).max(500),
  sizeBytes: z.number().int().nonnegative(),
  seeders: z.number().int().nonnegative(),
  source: z.string().max(100).optional(),
  magnet: z.string().max(32000).optional(),
});

const SelectItemSchema = z.object({
  refreshAlternates: z.boolean().optional(),
  tmdbId: z.number().int().positive(),
  releases: z.array(ReleaseSchema).max(200),
});

const SelectArgsSchema = z.object({
  items: z.array(SelectItemSchema).min(1).max(500),
});

const IngestArgsSchema = z.object({
  discoveries: z.array(DiscoveryRecordSchema).min(1).max(500),
});

const RepairYearsArgs = z.object({
  movies: z.array(z.object({
    catalogId: z.number().int().positive(),
    tmdbId: z.number().int().positive(),
    originalReleaseDate: z.iso.date(),
    digitalReleaseDate: DigitalReleaseDate,
  })).min(1).max(50),
});

const TransitionSchema = z.object({
  tmdbId: z.number().int().positive(),
  to: MovieStatusSchema,
  infoHash: z.string().nullable().optional(),
  releaseName: z.string().nullable().optional(),
  localPath: z.string().nullable().optional(),
  remotePath: z.string().nullable().optional(),
  bytes: z.number().nullable().optional(),
  sha256: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  completedAt: z.iso.datetime().nullable().optional(),
  transferredAt: z.iso.datetime().nullable().optional(),
  localCleanedAt: z.iso.datetime().nullable().optional(),
  archivedAt: z.iso.datetime().optional(),
  libraryRelativeDir: z.string().optional(),
  layoutVersion: z.number().int().optional(),
});

const TransitionArgsSchema = z.object({
  transitions: z.array(TransitionSchema).min(1).max(500),
});

const TorrentSnapshotSchema = z.object({
  infoHash: z.string().min(1).max(200),
  name: z.string().min(1).max(500).optional(),
  kind: z.enum(["download", "seed"]),
  status: z.string().min(1).max(100),
  progress: z.number().min(0).max(100).nullable().optional(),
});

const ReconcileArgsSchema = z.object({
  pendingSwitches: z.array(z.string()).max(16).optional(),
  snapshots: z.array(TorrentSnapshotSchema).max(500),
});

const PlanArgsSchema = z.object({});

export const MovieReplacement = z.object({
  hash: z.string().toLowerCase().regex(/^[a-f0-9]{40}$/),
});
export const MOVIE_REPLACEMENT_PENDING = "release-replacement-pending";

const MovieSchema = z.object({
  archivedAt: z.iso.datetime().nullish(),
  previousDeliveries: z.array(z.record(z.string(), z.unknown())).optional(),
  releaseEvidence: ReleaseEvidence.optional(),
  ...MovieIdentityFields,
  title: z.string().min(1).max(500),
  year: z.number().int().min(1800).max(2200).nullable(),
  originalReleaseDate: z.iso.date().optional(),
  digitalReleaseDate: DigitalReleaseDate,
  yearCorrectedAt: z.iso.datetime().optional(),
  replacementRequestedAt: z.iso.datetime().optional(),
  wrongDeliveryHash: MovieReplacement.shape.hash.optional(),
  rejectedReleases: z.array(z.object({
    infoHash: MovieReplacement.shape.hash,
    name: z.string().nullable(),
    reason: z.enum(["operator", "provider-id-mismatch"]).optional(),
    rejectedAt: z.iso.datetime(),
  })).optional(),
  infoHash: z.string().nullable(),
  acquisitionLocator: z.string().max(32000).nullable().optional(),
  rankedReleases: z.array(ReleaseSchema.extend({
    rank: z.number().int().min(1).max(3),
    selectedAt: z.iso.datetime(),
    ranking: PolicySchema.shape.ranking,
  })).max(3).optional(),
  downloadProvider: z.string().optional(),
  policyVersion: z.number().int().optional(),
  releaseName: z.string().nullable(),
  localPath: z.string().nullable(),
  remotePath: z.string().nullable(),
  bytes: z.number().nullable(),
  sha256: z.string().nullable(),
  status: MovieStatusSchema,
  attempts: z.number().int().nonnegative(),
  noMatchReason: z.string().nullable(),
  discoveredAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  transferredAt: z.iso.datetime().nullable(),
  localCleanedAt: z.iso.datetime().nullable(),
  error: z.string().nullable(),
}).passthrough().refine(hasMovieIdentity, "Movie catalog identity required");

const PlanSchema = z.object({
  generatedAt: z.iso.datetime(),
  wanted: z.array(z.number().int().positive()),
  retryable: z.array(z.number().int().positive()),
  downloading: z.array(z.number().int().positive()),
  seeding: z.array(z.number().int().positive()),
  seedStopped: z.array(z.number().int().positive()),
  transferReady: z.array(z.number().int().positive()),
  cleanupPending: z.array(z.number().int().positive()),
});

type MovieStatus = z.infer<typeof MovieStatusSchema>;
type DiscoveryRecord = z.infer<typeof DiscoveryRecordSchema>;
type Release = z.infer<typeof ReleaseSchema>;
type SelectItem = z.infer<typeof SelectItemSchema>;
type Transition = z.infer<typeof TransitionSchema>;
type TorrentSnapshot = z.infer<typeof TorrentSnapshotSchema>;
type Movie = z.infer<typeof MovieSchema>;
type Plan = z.infer<typeof PlanSchema>;

type DataRecord = {
  name: string;
  tags: { specName?: string };
};

type DataRepository = {
  findAllForModel(type: string, modelId: string): Promise<DataRecord[]>;
  getContent(type: string, modelId: string, name: string): Promise<Uint8Array | null>;
};

type Context = {
  readModelData?: Runtime["readModelData"];
  signal: AbortSignal;
  modelType: string;
  modelId: string;
  globalArgs?: { policy?: Policy; downloadProvider?: string };
  readResource(instanceName: string): Promise<Record<string, unknown> | null>;
  writeResource(
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ): Promise<{ name: string }>;
  dataRepository: DataRepository;
  logger: {
    info(message: string, properties?: Record<string, unknown>): void;
    warning(message: string, properties?: Record<string, unknown>): void;
  };
};

const ALLOWED_TRANSITIONS: Readonly<Record<MovieStatus, ReadonlyArray<MovieStatus>>> = {
  wanted: ["selected", "ignored", "failed"],
  selected: ["downloading", "wanted", "ignored", "failed"],
  downloading: ["seeding", "failed"],
  seeding: ["seed-stopped", "failed"],
  "seed-stopped": ["transfer-ready", "failed"],
  "transfer-ready": ["transferred", "failed"],
  transferred: ["cleanup-pending"],
  "cleanup-pending": ["transferred"],
  failed: ["wanted", "ignored"],
  ignored: [],
};

const TERMINAL_STATUSES = new Set<MovieStatus>(["transferred", "cleanup-pending", "ignored"]);

function movieInstanceName(tmdbId: number): string {
  return `catalog-movie-${tmdbId}`;
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function yearMatches(releaseName: string, year: number | null): boolean {
  if (year === null) return true;
  const match = releaseName.match(TITLE_YEAR_REGEX);
  return match !== null && Number(match[2]) === year;
}

function is1080pWebDl(lower: string, policy: Policy = moviePolicy): boolean {
  if (!new RegExp(`\\b${policy.resolution}\\b`, "i").test(lower)) return false;
  return /\bweb(?:[\s.-]?(?:dl|rip))?\b/i.test(lower);
}

function rejectReasons(
  release: Release,
  year: number | null,
  policy: Policy = moviePolicy,
): string[] {
  const reasons: string[] = [];
  if (!yearMatches(release.name, year)) reasons.push("year-mismatch");
  if (!is1080pWebDl(release.name.toLowerCase(), policy)) reasons.push("not-1080p-web");
  if (REJECT_RESOLUTION_REGEX.test(release.name)) reasons.push("cam-ts-tc");
  if (REJECT_EXTENSION_REGEX.test(release.name)) {
    reasons.push("executable-archive");
  }
  if (release.seeders < policy.minSeeders) reasons.push("low-seeders");
  if (release.sizeBytes > policy.maxSizeBytes) reasons.push("too-large");
  if (policy.sources.length && !policy.sources.includes(release.source ?? "")) {
    reasons.push("source-not-allowed");
  }
  return reasons;
}

function evaluateRelease(
  movie: { title: string; year: number | null; tmdbId?: number; imdbId?: string },
  release: Release,
  policy: Policy = moviePolicy,
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (conflictingMovieId(movie, release.name)) reasons.push("provider-id-mismatch");
  const releaseNormalized = normalize(release.name);
  const movieNormalized = normalize(movie.title);
  if (movieNormalized.length > 0 && !releaseNormalized.includes(movieNormalized)) {
    reasons.push("title-mismatch");
  }
  reasons.push(...rejectReasons(release, movie.year, policy));
  return { ok: reasons.length === 0, reasons };
}

function pickBest(
  movie: { title: string; year: number | null; tmdbId?: number; imdbId?: string },
  releases: ReadonlyArray<Release>,
  policy: Policy = moviePolicy,
): { release: Release | null; ranked: Release[]; reasons: string[] } {
  const eligible = releases.filter((release) => evaluateRelease(movie, release, policy).ok);
  const ranked = rankEligible(eligible, policy);
  const reasons = ranked.length
    ? []
    : releases.length
    ? evaluateRelease(movie, releases[0], policy).reasons
    : ["no-releases"];
  return { release: ranked[0] ?? null, ranked, reasons };
}

function summarizeNoMatch(
  movie: { title: string; year: number | null; tmdbId?: number; imdbId?: string },
  releases: ReadonlyArray<Release>,
  policy: Policy = moviePolicy,
): string {
  if (releases.length === 0) return "no-releases";
  const allReasons = new Map<string, number>();
  for (const release of releases) {
    const result = evaluateRelease(movie, release, policy);
    for (const reason of result.reasons) {
      allReasons.set(reason, (allReasons.get(reason) ?? 0) + 1);
    }
  }
  const ordered = [...allReasons.entries()].sort((a, b) => b[1] - a[1]);
  return ordered.length === 0
    ? "no-acceptable-release"
    : `no-acceptable-release: ${ordered.map(([k]) => k).join(",")}`;
}

function isSelectable(movie: Movie, policy: Policy = moviePolicy): boolean {
  if (movie.status === "wanted") return true;
  if (
    movie.status === "failed" && !releaseHold("movie", movie.infoHash, movie.error) &&
    movie.attempts < policy.maxAttempts
  ) {
    return true;
  }
  return false;
}

function createMovieFromDiscovery(discovery: DiscoveryRecord): Movie {
  return {
    ...(discovery.tmdbId !== undefined ? { tmdbId: discovery.tmdbId } : {}),
    ...(discovery.imdbId ? { imdbId: discovery.imdbId } : {}),
    ...(discovery.localId
      ? { localId: discovery.localId, catalogId: movieCatalogId(discovery) }
      : {}),
    ...(discovery.releaseEvidence ? { releaseEvidence: discovery.releaseEvidence } : {}),
    title: discovery.title,
    year: discovery.year,
    ...(discovery.originalReleaseDate
      ? { originalReleaseDate: discovery.originalReleaseDate }
      : {}),
    ...(discovery.digitalReleaseDate !== undefined
      ? { digitalReleaseDate: discovery.digitalReleaseDate }
      : {}),
    infoHash: null,
    releaseName: null,
    localPath: null,
    remotePath: null,
    bytes: null,
    sha256: null,
    status: "wanted",
    attempts: 0,
    noMatchReason: null,
    discoveredAt: discovery.discoveredAt,
    completedAt: null,
    transferredAt: null,
    localCleanedAt: null,
    error: null,
  };
}

function rejectMovieHash(
  movie: Movie,
  hash: string,
  now: string,
  reason: "operator" | "provider-id-mismatch",
  name = movie.releaseName,
): Movie {
  return {
    ...movie,
    replacementRequestedAt: now,
    rejectedReleases: [...movie.rejectedReleases ?? [], {
      infoHash: hash,
      name,
      rejectedAt: now,
      reason,
    }],
  };
}

function requeueArchived(movie: Movie, now: string): Movie {
  const { previousDeliveries = [], rejectedReleases, ...prior } = movie;
  if (!Array.isArray(previousDeliveries)) throw new Error("Invalid movie delivery history");
  return {
    ...createMovieFromDiscovery({
      ...movie,
      releaseDate: null,
      overview: null,
      discoveredAt: movie.discoveredAt ?? now,
    }),
    ...(rejectedReleases ? { rejectedReleases } : {}),
    ...(movie.replacementRequestedAt ? { replacementRequestedAt: now } : {}),
    previousDeliveries: [...previousDeliveries, prior],
  };
}

// Only bracketed provider IDs assert identity. Release titles, years and untagged numbers
// are too ambiguous to reject a downloaded payload automatically.
function conflictingMovieId(movie: { tmdbId?: number; imdbId?: string }, name: string) {
  for (
    const match of name.matchAll(
      /(?:\{tmdb-(\d+)\}|\[tmdbid-(\d+)\]|\{imdb-(tt\d{7,12})\}|\[imdbid-(tt\d{7,12})\])/gi,
    )
  ) {
    const tmdb = match[1] ?? match[2], imdb = match[3] ?? match[4];
    if (tmdb && movie.tmdbId && Number(tmdb) !== movie.tmdbId) return true;
    if (imdb && movie.imdbId && imdb.toLowerCase() !== movie.imdbId) return true;
  }
  return false;
}

function mergeDiscovery(existing: Movie, discovery: DiscoveryRecord): Movie {
  if (existing.status === "transferred" || existing.status === "ignored") {
    return existing;
  }
  return {
    ...existing,
    title: discovery.title || existing.title,
    year: existing.originalReleaseDate ? existing.year : discovery.year ?? existing.year,
    ...(discovery.digitalReleaseDate !== undefined
      ? { digitalReleaseDate: discovery.digitalReleaseDate }
      : {}),
    discoveredAt: existing.discoveredAt ?? discovery.discoveredAt,
  };
}

async function repairMovieYears(args: z.infer<typeof RepairYearsArgs>, context: Context) {
  const dataHandles: Array<{ name: string }> = [];
  const correctedAt = new Date().toISOString();
  for (const dates of args.movies) {
    const movie = await loadMovie(context, dates.catalogId);
    if (
      !movie || movie.tmdbId !== dates.tmdbId || movie.archivedAt || movie.originalReleaseDate ||
      !isSelectable(movie, context.globalArgs?.policy ?? moviePolicy)
    ) continue;
    const year = Number(dates.originalReleaseDate.slice(0, 4));
    if (year < 1800 || year > 2200) continue;
    dataHandles.push(
      await writeMovie(context, {
        ...movie,
        originalReleaseDate: dates.originalReleaseDate,
        ...(dates.digitalReleaseDate !== undefined
          ? { digitalReleaseDate: dates.digitalReleaseDate }
          : {}),
        year,
        ...(year !== movie.year ? { yearCorrectedAt: correctedAt, noMatchReason: null } : {}),
      }),
    );
  }
  return { dataHandles };
}

function validateTransitionBatch(transitions: Transition[]): string | null {
  const seen = new Set<number>();
  const dupes = new Set<number>();
  for (const t of transitions) {
    if (seen.has(t.tmdbId)) dupes.add(t.tmdbId);
    seen.add(t.tmdbId);
  }
  if (dupes.size > 0) {
    return `duplicate tmdbId entries in batch: ${[...dupes].sort((a, b) => a - b).join(",")}`;
  }
  return null;
}

function validateTargetRequirements(
  from: Movie,
  merged: Movie,
  transition: Transition,
): string | null {
  const m = merged;
  const t = transition;
  switch (t.to) {
    case "selected":
    case "downloading":
    case "seeding":
      if (!m.infoHash) return `${t.to} requires infoHash`;
      break;
    case "seed-stopped":
      if (!m.infoHash) return "seed-stopped requires infoHash";
      if (!m.completedAt) return "seed-stopped requires completedAt";
      break;
    case "transfer-ready":
      if (!m.infoHash) return "transfer-ready requires infoHash";
      if (!m.completedAt) return "transfer-ready requires completedAt";
      break;
    case "transferred":
      if (!m.remotePath) return "transferred requires remotePath";
      if (!m.transferredAt) return "transferred requires transferredAt";
      if (from.status === "cleanup-pending") {
        if (!m.localCleanedAt) {
          return "transferred (after cleanup) requires localCleanedAt";
        }
        if (m.error) {
          return "transferred (after cleanup) must clear error";
        }
      }
      break;
    case "cleanup-pending":
      if (!m.localPath) return "cleanup-pending requires localPath";
      if (!m.localCleanedAt && !m.error) {
        return "cleanup-pending requires localCleanedAt (success) or error (failure)";
      }
      break;
    case "failed":
      if (!m.error) return "failed requires error";
      break;
    case "wanted":
    case "ignored":
      break;
  }
  return null;
}

function applyPatch(movie: Movie, transition: Transition): Movie {
  const next: Movie = { ...movie };
  // Cleanup success semantics: clear any stale error before the patch
  // applies, so explicit `error: null`, omitted error, and undefined
  // all converge on a clean record.
  if (movie.status === "cleanup-pending" && transition.to === "transferred") {
    next.error = null;
  }
  if (transition.infoHash !== undefined) next.infoHash = transition.infoHash;
  if (transition.releaseName !== undefined) {
    next.releaseName = transition.releaseName;
  }
  if (transition.localPath !== undefined) next.localPath = transition.localPath;
  if (transition.remotePath !== undefined) {
    next.remotePath = transition.remotePath;
  }
  if (transition.bytes !== undefined) next.bytes = transition.bytes;
  if (transition.sha256 !== undefined) next.sha256 = transition.sha256;
  if (transition.error !== undefined) next.error = transition.error;
  if (transition.completedAt !== undefined) {
    next.completedAt = transition.completedAt;
  }
  if (transition.transferredAt !== undefined) {
    next.transferredAt = transition.transferredAt;
  }
  if (transition.archivedAt !== undefined) next.archivedAt = transition.archivedAt;
  if (transition.localCleanedAt !== undefined) {
    next.localCleanedAt = transition.localCleanedAt;
  }
  if (transition.libraryRelativeDir !== undefined) {
    next.libraryRelativeDir = transition.libraryRelativeDir;
  }
  if (transition.layoutVersion !== undefined) next.layoutVersion = transition.layoutVersion;
  return next;
}

function finalizeTransition(from: Movie, merged: Movie, transition: Transition): Movie {
  const next: Movie = { ...merged, status: transition.to };
  if (transition.to === "downloading") {
    next.attempts = from.attempts + 1;
  }
  return next;
}

function isAllowedTransition(from: MovieStatus, to: MovieStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

function applyTransition(movie: Movie, transition: Transition): Movie {
  const merged = applyPatch(movie, transition);
  const fieldError = validateTargetRequirements(movie, merged, transition);
  if (fieldError) throw new Error(`transition invalid: ${fieldError}`);
  if (movie.status === transition.to) {
    return merged;
  }
  if (!isAllowedTransition(movie.status, transition.to)) {
    throw new Error(`transition not allowed: ${movie.tmdbId} ${movie.status} -> ${transition.to}`);
  }
  return finalizeTransition(movie, merged, transition);
}

function advanceFromSnapshot(
  movie: Movie,
  snapshot: TorrentSnapshot | undefined,
  now: string,
  policy: Policy = moviePolicy,
  switching = false,
): Movie | null {
  if (TERMINAL_STATUSES.has(movie.status)) return null;
  if (!movie.infoHash) return null;
  if (movie.error === MOVIE_REPLACEMENT_PENDING) {
    if (snapshot) return null;
    const exhausted = movie.attempts >= policy.maxAttempts &&
      movie.rejectedReleases?.some((r) =>
        r.infoHash === movie.infoHash?.toLowerCase() && r.reason === "provider-id-mismatch"
      );
    return {
      ...movie,
      status: exhausted ? "failed" : "wanted",
      infoHash: null,
      acquisitionLocator: null,
      rankedReleases: [],
      releaseName: null,
      bytes: null,
      sha256: null,
      completedAt: null,
      error: exhausted ? "provider-id-mismatch" : null,
      noMatchReason: null,
    };
  }
  const hash = movie.infoHash.toLowerCase();
  if (
    !switching && snapshot?.name &&
    ["selected", "downloading", "seeding", "seed-stopped"].includes(movie.status) &&
    !movie.localPath && !movie.remotePath && /^[a-f0-9]{40}$/.test(hash) &&
    conflictingMovieId(movie, snapshot.name)
  ) {
    return {
      ...rejectMovieHash(movie, hash, now, "provider-id-mismatch", snapshot.name),
      status: "failed",
      attempts: movie.status === "selected" ? movie.attempts + 1 : movie.attempts,
      error: MOVIE_REPLACEMENT_PENDING,
    };
  }
  const current = snapshot?.name !== undefined && snapshot.name !== movie.releaseName
    ? { ...movie, releaseName: snapshot.name }
    : movie;
  // seed-stopped and transfer-ready are durable workflow checkpoints. Torrent
  // metadata may be absent while removal or transfer resumes in a later run,
  // but a present snapshot can still repair the durable payload name.
  if (movie.status === "seed-stopped" || movie.status === "transfer-ready") {
    return current === movie ? null : current;
  }
  if (!snapshot) {
    if (movie.status === "downloading" || movie.status === "seeding") {
      return { ...movie, status: "failed", error: "torrent-absent" };
    }
    return null;
  }
  if (snapshot.kind === "download") {
    if (snapshot.status === "completed") {
      if (movie.status === "selected" || movie.status === "downloading") {
        return { ...current, status: "seeding" };
      }
    }
    if (
      movie.status === "selected" && ["downloading", "queued", "paused"].includes(snapshot.status)
    ) {
      return { ...current, status: "downloading" };
    }
    if (snapshot.status === "failed") {
      if (movie.status === "downloading") {
        return { ...current, status: "failed", error: "download-failed" };
      }
    }
    return current === movie ? null : current;
  }
  if (snapshot.kind === "seed") {
    if (
      (movie.status === "selected" || movie.status === "downloading") &&
      snapshot.status === "seeding"
    ) {
      return { ...current, status: "seeding" };
    }
    if (
      (movie.status === "selected" ||
        movie.status === "downloading" ||
        movie.status === "seeding") &&
      (snapshot.status === "paused" ||
        snapshot.status === "stopped" ||
        snapshot.status === "seed-stopped")
    ) {
      return {
        ...current,
        status: "seed-stopped",
        completedAt: movie.completedAt ?? now,
      };
    }
    if (snapshot.status === "missing" || snapshot.status === "failed") {
      if (movie.status === "seeding") {
        return { ...current, status: "failed", error: `seed-${snapshot.status}` };
      }
    }
    return current === movie ? null : current;
  }
  return null;
}

function computePlan(movies: ReadonlyArray<Movie>, policy: Policy = moviePolicy): Plan {
  const wanted: number[] = [];
  const retryable: number[] = [];
  const downloading: number[] = [];
  const seeding: number[] = [];
  const seedStopped: number[] = [];
  const transferReady: number[] = [];
  const cleanupPending: number[] = [];
  for (const movie of movies) {
    if (movie.status === "wanted" || movie.status === "selected") {
      wanted.push(movieCatalogId(movie));
    } else if (movie.status === "failed" && isSelectable(movie, policy)) {
      retryable.push(movieCatalogId(movie));
    } else if (movie.status === "downloading") {
      downloading.push(movieCatalogId(movie));
    } else if (movie.status === "seeding") {
      seeding.push(movieCatalogId(movie));
    } else if (movie.status === "seed-stopped") {
      seedStopped.push(movieCatalogId(movie));
    } else if (movie.status === "transfer-ready") {
      transferReady.push(movieCatalogId(movie));
    } else if (movie.status === "cleanup-pending") {
      cleanupPending.push(movieCatalogId(movie));
    }
  }
  const uniqueSort = (ids: number[]) => [...new Set(ids)].sort((a, b) => a - b);
  return {
    generatedAt: new Date().toISOString(),
    wanted: uniqueSort(wanted),
    retryable: uniqueSort(retryable),
    downloading: uniqueSort(downloading),
    seeding: uniqueSort(seeding),
    seedStopped: uniqueSort(seedStopped),
    transferReady: uniqueSort(transferReady),
    cleanupPending: uniqueSort(cleanupPending),
  };
}

async function loadMovie(context: Context, tmdbId: number): Promise<Movie | null> {
  const raw = await context.readResource(movieInstanceName(tmdbId));
  if (!raw) return null;
  return MovieSchema.parse(raw);
}

async function writeMovie(context: Context, movie: Movie): Promise<{ name: string }> {
  return await context.writeResource(SPEC_MOVIE, movieInstanceName(movieCatalogId(movie)), movie);
}

async function loadAllMovies(context: Context): Promise<Movie[]> {
  const records = await context.dataRepository.findAllForModel(context.modelType, context.modelId);
  const movies: Movie[] = [];
  const malformed: string[] = [];
  for (const record of records) {
    if (record.tags.specName !== SPEC_MOVIE) continue;
    const raw = await context.readResource(record.name);
    if (raw === null) {
      malformed.push(record.name);
      continue;
    }
    try {
      movies.push(MovieSchema.parse(raw));
    } catch {
      malformed.push(record.name);
    }
  }
  if (malformed.length > 0) {
    throw new Error(`Catalog is unreadable; preserve and recover records: ${malformed.join(", ")}`);
  }
  return movies;
}

async function executeIngest(
  args: { discoveries: DiscoveryRecord[] },
  context: Context,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  context.logger.info("ingest starting", { count: args.discoveries.length });
  const handles: Array<{ name: string }> = [];
  let preserved = 0;
  for (const discovery of args.discoveries) {
    const existing = await loadMovie(context, movieCatalogId(discovery));
    if (
      existing && existing.localId !== discovery.localId && (existing.localId || discovery.localId)
    ) throw new Error("Catalog key has a different local identity");
    if (existing && TERMINAL_STATUSES.has(existing.status)) {
      preserved++;
      continue;
    }
    const merged = existing
      ? mergeDiscovery(existing, discovery)
      : createMovieFromDiscovery(discovery);
    handles.push(await writeMovie(context, merged));
  }
  context.logger.info("ingest completed", {
    written: handles.length,
    preserved,
  });
  return { dataHandles: handles };
}

async function executeSelect(
  args: { items: SelectItem[] },
  context: Context,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  context.logger.info("select starting", { count: args.items.length });
  const handles: Array<{ name: string }> = [];
  let missing = 0;
  let ineligible = 0;
  const pins = await selectorPins(context);
  for (const item of args.items) {
    const existing = await loadMovie(context, item.tmdbId);
    if (!existing) {
      missing++;
      continue;
    }
    const target = "m-" + item.tmdbId, pin = pins.get(target);
    const policy = context.globalArgs?.policy ?? moviePolicy;
    if (pin) {
      const candidate = pin.candidate;
      if (
        pin.mode !== "choose" || !candidate || !allowed(pin, existing, policy) ||
        !(isSelectable(existing, policy) || existing.status === "selected" &&
            [pin.oldHash, candidate.infoHash].includes(existing.infoHash ?? "")) ||
        !evaluateRelease(existing, candidate, policy).ok ||
        !item.releases.some((r) =>
          r.infoHash.toLowerCase() === candidate.infoHash && r.name === candidate.name &&
          r.sizeBytes === candidate.sizeBytes && r.source === candidate.source &&
          r.seeders === candidate.seeders
        )
      ) continue;
      // A manual choice is independent of the historical top three.
      handles.push(
        await writeMovie(context, {
          ...existing,
          status: "selected",
          infoHash: candidate.infoHash,
          releaseName: candidate.name,
          acquisitionLocator: candidate.infoHash,
          bytes: candidate.sizeBytes,
          policyVersion: policy.version,
          downloadProvider: "fixture",
          noMatchReason: null,
          error: null,
        }),
      );
      continue;
    }
    const active = item.refreshAlternates === true && existing.status === "downloading";
    if (!active && !isSelectable(existing, context.globalArgs?.policy ?? moviePolicy)) {
      ineligible++;
      continue;
    }
    const excluded = new Set(existing.rejectedReleases?.map((r) => r.infoHash));
    for (const hash of cooledHashes(existing.stalledReleases)) excluded.add(hash);
    const releases = item.releases.filter((r) =>
      ![...pins.values()].some((p) => p.candidate?.infoHash === r.infoHash.toLowerCase()) &&
      !excluded.has(r.infoHash.toLowerCase())
    );
    const result = pickBest(existing, releases, context.globalArgs?.policy ?? moviePolicy);
    const selectedAt = new Date().toISOString();
    const rankedReleases = result.ranked.map((release, index) => ({
      ...release,
      infoHash: release.infoHash.toLowerCase(),
      rank: index + 1,
      selectedAt,
      ranking: (context.globalArgs?.policy ?? moviePolicy).ranking,
    }));
    if (active) {
      handles.push(await writeMovie(context, { ...existing, rankedReleases }));
      continue;
    }
    let next: Movie;
    if (result.release) {
      next = {
        ...existing,
        rankedReleases,
        status: "selected",
        infoHash: result.release.infoHash.toLowerCase(),
        acquisitionLocator: result.release.magnet ?? result.release.infoHash,
        downloadProvider: context.globalArgs?.downloadProvider ?? "torlink",
        policyVersion: (context.globalArgs?.policy ?? moviePolicy).version,
        releaseName: result.release.name,
        bytes: result.release.sizeBytes,
        noMatchReason: null,
        error: null,
      };
    } else {
      next = {
        ...existing,
        rankedReleases,
        noMatchReason: releases.length === 0 && item.releases.length > 0
          ? "all-releases-excluded"
          : summarizeNoMatch(existing, releases, context.globalArgs?.policy ?? moviePolicy),
      };
    }
    handles.push(await writeMovie(context, next));
  }
  context.logger.info("select completed", {
    written: handles.length,
    missing,
    ineligible,
  });
  return { dataHandles: handles };
}

async function executeTransition(
  args: { transitions: Transition[] },
  context: Context,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  context.logger.info("transition starting", {
    count: args.transitions.length,
  });
  const batchError = validateTransitionBatch(args.transitions);
  if (batchError) throw new Error(batchError);
  const updates: Array<{ from: Movie; next: Movie }> = [];
  for (const transition of args.transitions) {
    const existing = await loadMovie(context, transition.tmdbId);
    if (!existing) {
      throw new Error(`transition target not found in catalog: ${transition.tmdbId}`);
    }
    const next = applyTransition(existing, transition);
    updates.push({ from: existing, next });
  }
  // ponytail: writes are not transactional, but every transition above was
  // already validated against pre-batch state. Each transition is
  // idempotent so an interrupted retry with the same batch is safe.
  const handles: Array<{ name: string }> = [];
  for (const { next } of updates) {
    handles.push(await writeMovie(context, next));
  }
  context.logger.info("transition completed", { written: handles.length });
  return { dataHandles: handles };
}

async function executeReconcile(
  args: { snapshots: TorrentSnapshot[]; pendingSwitches?: string[] },
  context: Context,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  context.logger.info("reconcile starting", {
    count: args.snapshots.length,
  });
  const now = new Date().toISOString();
  const byHash = new Map<string, TorrentSnapshot>();
  for (const snapshot of args.snapshots) {
    byHash.set(snapshot.infoHash.toLowerCase(), snapshot);
  }
  const allMovies = await loadAllMovies(context);
  const handles: Array<{ name: string }> = [];
  for (const movie of allMovies) {
    if (!movie.infoHash) continue;
    const snapshot = byHash.get(movie.infoHash.toLowerCase());
    const switching = args.pendingSwitches?.includes(movie.infoHash.toLowerCase());
    if (switching && !snapshot) continue;
    const next = advanceFromSnapshot(movie, snapshot, now, context.globalArgs?.policy, switching);
    if (!next) continue;
    handles.push(await writeMovie(context, next));
  }
  context.logger.info("reconcile completed", { written: handles.length });
  return { dataHandles: handles };
}

async function executePlan(
  _args: Record<string, never>,
  context: Context,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  context.logger.info("plan starting");
  const movies = await loadAllMovies(context);
  const plan = computePlan(movies, context.globalArgs?.policy ?? moviePolicy);
  const handle = await context.writeResource(SPEC_PLAN, PLAN_INSTANCE, plan);
  context.logger.info("plan computed", {
    wanted: plan.wanted.length,
    retryable: plan.retryable.length,
    downloading: plan.downloading.length,
    seeding: plan.seeding.length,
    seedStopped: plan.seedStopped.length,
    transferReady: plan.transferReady.length,
    cleanupPending: plan.cleanupPending.length,
  });
  return { dataHandles: [handle] };
}

async function executeRecordAdd(args: z.infer<typeof AddResultsSchema>, context: Context) {
  const handles: Array<{ name: string }> = [];
  const seen = new Set<number>();
  for (const result of args.results) {
    const match = /^m-(\d+)$/.exec(result.key);
    if (!match) continue;
    const id = Number(match[1]);
    if (seen.has(id)) throw new Error("Duplicate add result key");
    seen.add(id);
    const row = await loadMovie(context, id);
    if (!row || row.status !== "selected") continue;
    if (result.ok && result.id) {
      if (row.infoHash?.toLowerCase() !== result.id.toLowerCase()) {
        throw new Error("Downloader returned an unexpected identity");
      }
      const updated = applyTransition(row, {
        tmdbId: id,
        to: "downloading",
        infoHash: result.id.toLowerCase(),
        error: null,
      });
      handles.push(await writeMovie(context, updated));
    } else if (result.outcome === "invalid") {
      const updated = applyTransition(row, {
        tmdbId: id,
        to: "failed",
        error: "Downloader rejected the selected locator",
      });
      updated.attempts = row.attempts + 1;
      handles.push(await writeMovie(context, updated));
    }
  }
  return { dataHandles: handles };
}

/** Hoardarr movie catalog model. */
export const definition = {
  version: MODEL_VERSION,
  upgrades: [{
    toVersion: "2026.11.11.1",
    description: "Preserve existing arguments; new native settings are optional or defaulted",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.12.1",
    description: "Preserve existing records and add optional canonical library paths",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.16.1",
    description: "Retain optional local archival timestamps without changing completed status",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.18.1",
    description: "Retain existing settings and acquisition history",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.26.3",
    description: "Keep separate regional digital and original movie release dates",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.27.1",
    description: "Preserve existing movies and support durable release exclusions",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.28.1",
    description: "Preserve release exclusions and support replacing archived deliveries",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.29.1",
    description: "Preserve release history when parking empty metadata transfers",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.09.2",
    description: "Preserve archived deliveries on explicit copy requests",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.11.1",
    description: "Retain history and allow an exact confirmed missing-copy request",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.12.1",
    description: "Preserve movie identities and the complete delivery history",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: MODEL_VERSION,
    description: "Preserve movie receipts when selecting an alternate release",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }],
  globalArguments: z.object({
    policy: PolicySchema.default(moviePolicy),
    downloadProvider: z.string().default("torlink"),
  }),
  resources: {
    [SPEC_MOVIE]: {
      description: "One catalog movie record keyed by TMDB id, identity is always the TMDB id.",
      schema: MovieSchema,
      lifetime: "infinite" as const,
      garbageCollection: 200,
    },
    [SPEC_PLAN]: {
      description: "Latest computed catalog work plan.",
      schema: PlanSchema,
      lifetime: "infinite" as const,
      garbageCollection: 50,
    },
  },
  methods: {
    reacquireMissing: {
      description: "Reopen only an owner-requested, confirmed absent local delivery.",
      arguments: RestoreMissing,
      execute: async (
        args: z.infer<typeof RestoreMissing>,
        context: Context & Parameters<typeof confirmedMissing>[0],
      ) => {
        const row = await confirmedMissing(context, args, "m-", (id) => loadMovie(context, id));
        if (!row) return { dataHandles: [] };
        const next = requeueArchived(row, new Date().toISOString());
        const history = next.previousDeliveries!;
        history[history.length - 1] = {
          ...history[history.length - 1],
          missingAt: new Date().toISOString(),
        };
        return { dataHandles: [await writeMovie(context, next)] };
      },
    },
    restoreCopies: {
      description:
        "Return exact archived deliveries to acquisition while preserving verified history.",
      arguments: z.object({
        copies: z.array(z.object({ id: z.number().int().positive(), archivedAt: z.iso.datetime() }))
          .min(1).max(20000),
      }),
      execute: async (
        { copies }: { copies: { id: number; archivedAt: string }[] },
        context: Context,
      ) => {
        const dataHandles = [];
        for (const copy of copies) {
          const row = await loadMovie(context, copy.id);
          if (!row || row.status !== "transferred" || row.archivedAt !== copy.archivedAt) continue;
          const next = requeueArchived(row, new Date().toISOString());
          dataHandles.push(await writeMovie(context, next));
        }
        return { dataHandles };
      },
    },

    linkReviewedTmdb: {
      description:
        "Link an operator-reviewed provider identity while retaining the original catalog key.",
      arguments: z.object({
        id: z.number().int().positive(),
        tmdbId: z.number().int().positive(),
        localId: z.uuid(),
      }),
      execute: async (args: { id: number; tmdbId: number; localId: string }, context: Context) => {
        const row = await loadMovie(context, args.id);
        if (!row || row.localId !== args.localId || (row.tmdbId && row.tmdbId !== args.tmdbId)) {
          throw new Error("Reviewed identity conflicts with catalog");
        }
        if (
          (await loadAllMovies(context)).some((r) =>
            movieCatalogId(r) !== args.id && r.tmdbId === args.tmdbId
          )
        ) {
          throw new Error("Provider alias already claimed");
        }
        return {
          dataHandles: row.tmdbId === args.tmdbId
            ? []
            : [await writeMovie(context, { ...row, tmdbId: args.tmdbId })],
        };
      },
    },
    linkMovieAlias: {
      description: "Attach verified TMDB evidence to the same local movie and storage key.",
      arguments: z.object({
        catalogId: z.number().int().positive(),
        localId: z.uuid(),
        imdbId: z.string().regex(/^tt[0-9]{7,12}$/),
        tmdbId: z.number().int().positive(),
      }),
      execute: async (
        args: { catalogId: number; localId: string; imdbId: string; tmdbId: number },
        context: Context,
      ) => {
        const movie = await loadMovie(context, args.catalogId);
        if (
          !movie || movie.localId !== args.localId || movie.imdbId !== args.imdbId ||
          (movie.tmdbId && movie.tmdbId !== args.tmdbId)
        ) throw new Error("Movie identity conflict");
        const existing = await loadAllMovies(context);
        if (
          existing.some((r) =>
            movieCatalogId(r) !== args.catalogId &&
            (r.tmdbId === args.tmdbId || r.imdbId === args.imdbId)
          )
        ) throw new Error("Provider identity already claimed");
        return {
          dataHandles: movie.tmdbId === args.tmdbId
            ? []
            : [await writeMovie(context, { ...movie, tmdbId: args.tmdbId })],
        };
      },
    },
    reacquireArchived: {
      description: "Requeue a previously archived movie and preserve its verified delivery.",
      arguments: z.object({ tmdbId: z.number().int().positive(), acceptedAt: z.iso.datetime() }),
      execute: async (args: { tmdbId: number; acceptedAt: string }, context: Context) => {
        const movie = await loadMovie(context, args.tmdbId);
        if (
          !movie || movie.status !== "transferred" || !movie.archivedAt ||
          !movie.transferredAt || movie.transferredAt >= args.acceptedAt
        ) return { dataHandles: [] };
        return {
          dataHandles: [await writeMovie(context, requeueArchived(movie, args.acceptedAt))],
        };
      },
    },
    replaceRelease: {
      description: "Fence a movie attempt and durably exclude its exact torrent hash.",
      arguments: MovieReplacement.extend({ id: z.number().int().positive() }),
      execute: async ({ id, hash }: { id: number; hash: string }, context: Context) => {
        const movie = await loadMovie(context, id);
        if (!movie) throw new Error("Unknown movie");
        const alreadyRejected = movie.rejectedReleases?.some((r) => r.infoHash === hash);
        if (alreadyRejected && movie.infoHash?.toLowerCase() !== hash) return { dataHandles: [] };
        if (movie.infoHash?.toLowerCase() !== hash) {
          throw new Error("Movie release changed; refresh request status");
        }
        const now = new Date().toISOString();
        if (movie.status === "transferred" && movie.transferredAt) {
          const reported = alreadyRejected ? movie : rejectMovieHash(movie, hash, now, "operator");
          if (movie.archivedAt) {
            return {
              dataHandles: [
                await writeMovie(
                  context,
                  requeueArchived({ ...reported, wrongDeliveryHash: hash }, now),
                ),
              ],
            };
          }
          if (movie.wrongDeliveryHash === hash) return { dataHandles: [] };
          return {
            dataHandles: [await writeMovie(context, { ...reported, wrongDeliveryHash: hash })],
          };
        }
        if (alreadyRejected) return { dataHandles: [] };
        if (
          !["selected", "downloading", "seeding", "seed-stopped", "failed"].includes(
            movie.status,
          ) ||
          movie.localPath || movie.remotePath || movie.transferredAt || movie.archivedAt
        ) throw new Error("Movie delivery is in progress; retry after staging cleanup");
        return {
          dataHandles: [
            await writeMovie(context, {
              ...rejectMovieHash(movie, hash, now, "operator"),
              status: "failed",
              error: MOVIE_REPLACEMENT_PENDING,
            }),
          ],
        };
      },
    },
    relocate: catalogRelocationMethod("movie-catalog", "movie", "tmdbId", MovieSchema),
    parkMetadata: {
      description:
        "Return a confirmed detached zero-byte release to the search backlog with a hash cooldown.",
      arguments: z.object({
        id: z.number().int().positive(),
        hash: z.string().regex(/^[a-f0-9]{40}$/),
        until: z.iso.datetime(),
      }),
      execute: async (args: { id: number; hash: string; until: string }, context: Context) => {
        const row = await loadMovie(context, args.id);
        const stalled = z.record(z.string(), z.iso.datetime()).parse(row?.stalledReleases ?? {});
        if (stalled[args.hash] === args.until) return { dataHandles: [] };
        if (
          !row || row.infoHash !== args.hash || row.status !== "downloading" || row.transferredAt
        ) throw Error("Metadata retry lost catalog ownership");
        return {
          dataHandles: [
            await writeMovie(context, {
              ...row,
              status: "wanted",
              infoHash: null,
              releaseName: null,
              acquisitionLocator: null,
              bytes: null,
              rankedReleases: [],
              error: null,
              noMatchReason: "metadata-timeout",
              stalledReleases: { ...stalled, [args.hash]: args.until },
            }),
          ],
        };
      },
    },
    commitAlternate: {
      description:
        "Record a confirmed alternate without resetting release ownership or delivery history.",
      arguments: z.object({
        id: z.number().int().positive(),
        oldHash: z.string(),
        newHash: z.string(),
        candidate: JournalCandidate.optional(),
        attemptId: z.uuid(),
        nextEligibleAt: z.iso.datetime(),
      }),
      execute: async (
        args: {
          id: number;
          oldHash: string;
          newHash: string;
          candidate?: z.infer<typeof JournalCandidate>;
          attemptId: string;
          nextEligibleAt: string;
        },
        context: Context,
      ) => {
        const row = await loadMovie(context, args.id);
        if (row?.infoHash === args.newHash && row.lastSwitch === args.attemptId) {
          return { dataHandles: [] };
        }
        if (
          !row || row.infoHash !== args.oldHash || row.status !== "downloading" || row.transferredAt
        ) throw new Error("Switch no longer owns this download");
        const candidate = args.candidate ??
          row.rankedReleases?.find((r) => r.infoHash === args.newHash);
        if (candidate && candidate.infoHash !== args.newHash) {
          throw new Error("Different alternate hash in saved intent");
        }
        if (!candidate) throw new Error("Alternate no longer ranked");
        await checkAlternate(context, "m-" + args.id, args.oldHash, args.attemptId, candidate);
        const stalled = z.record(z.string(), z.string()).parse(row.stalledReleases ?? {});
        return {
          dataHandles: [
            await writeMovie(context, {
              ...row,
              infoHash: args.newHash,
              releaseName: candidate.name,
              acquisitionLocator: candidate.magnet ?? args.newHash,
              bytes: candidate.sizeBytes,
              lastSwitch: args.attemptId,
              attempts: row.attempts + 1,
              error: null,
              stalledReleases: { ...stalled, [args.oldHash]: args.nextEligibleAt },
            }),
          ],
        };
      },
    },
    recordAdd: {
      description:
        "Apply successful per-item add evidence; leave ambiguous results for reconciliation.",
      arguments: AddResultsSchema,
      execute: executeRecordAdd,
    },
    ingest: {
      description:
        "Ingest discovery records into the catalog without resetting existing state, especially transferred or ignored movies.",
      arguments: IngestArgsSchema,
      execute: (args: { discoveries: DiscoveryRecord[] }, context: Context) =>
        executeIngest(args, context),
    },
    repairMovieYears: {
      description: "Apply verified original release dates to waiting movies by TMDB identity.",
      arguments: RepairYearsArgs,
      execute: repairMovieYears,
    },
    select: {
      description:
        "Apply the deterministic release selection policy to each movie in a single fan-out call; only wanted or retryable-failed records are eligible.",
      arguments: SelectArgsSchema,
      execute: (args: { items: SelectItem[] }, context: Context) => executeSelect(args, context),
    },
    transition: {
      description:
        "Validate every transition in the batch against pre-batch state, then write; duplicate tmdbId entries are rejected and same-state transitions are idempotent.",
      arguments: TransitionArgsSchema,
      execute: (args: { transitions: Transition[] }, context: Context) =>
        executeTransition(args, context),
    },
    reconcile: {
      description:
        "Advance downloading to seeding to seed-stopped, or mark active torrents failed when absent; never regresses durable seed-stopped, terminal, or transfer-ready entries.",
      arguments: ReconcileArgsSchema,
      execute: (args: { snapshots: TorrentSnapshot[] }, context: Context) =>
        executeReconcile(args, context),
    },
    plan: {
      description:
        "Compute the catalog plan listing wanted, retryable, downloading, seeding, seed-stopped, transfer-ready, and cleanup-pending TMDB ids.",
      arguments: PlanArgsSchema,
      execute: (_args: Record<string, never>, context: Context) => executePlan(_args, context),
    },
  },
};

/** Pure helpers, schemas, and dependency-injected execute exposed to tests. */
export const testing = {
  schemas: {
    status: MovieStatusSchema,
    movie: MovieSchema,
    plan: PlanSchema,
    discovery: DiscoveryRecordSchema,
    release: ReleaseSchema,
    transition: TransitionSchema,
    snapshot: TorrentSnapshotSchema,
  },
  movieInstanceName,
  normalize,
  isSelectable,
  isAllowedTransition,
  allowedTransitions: ALLOWED_TRANSITIONS,
  evaluateRelease,
  pickBest,
  summarizeNoMatch,
  createMovieFromDiscovery,
  mergeDiscovery,
  validateTransitionBatch,
  validateTargetRequirements,
  applyTransition,
  advanceFromSnapshot,
  computePlan,
  executeIngest,
  executeSelect,
  executeTransition,
  executeReconcile,
  executePlan,
};
