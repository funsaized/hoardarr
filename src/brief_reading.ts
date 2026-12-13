import {
  indexRemovals,
  type Removal,
  removalPredicate,
  removalProjection,
} from "./removal_reading.ts";
import { z } from "npm:zod@4.5.1";
import {
  Brief,
  BriefRun,
  BriefSettings,
  canonical,
  contradicts,
  Decision,
  Evidence,
  Pick,
  previewBrief,
  publicCitation,
  rank,
  sameMovie,
} from "../extensions/models/_lib/briefs.ts";
import { movieCatalogId, MovieIdentityFields } from "../extensions/models/_lib/catalog_identity.ts";
import { RequestId, verifiedDelivery } from "../extensions/models/_lib/requests.ts";
import { CopyReading } from "../extensions/models/_lib/copy_inspection.ts";
import { Art, artworkIndex, possessionOf } from "./owner_view.ts";
import { queryData } from "./swamp.ts";

const offset = z.number().int().nonnegative().max(10000000).default(0);
export const BriefQuery = z.strictObject({
  id: Brief.shape.id,
  section: z.enum(["picks", "saved", "requested", "feedback"]).optional(),
  run: BriefRun.shape.id.optional(),
  offset,
  historyOffset: offset,
});
export const ListBriefs = z.strictObject({
  offset,
  limit: z.number().int().min(1).max(24).default(24),
});
const ReviewSettings = z.strictObject({
  id: Brief.shape.id,
  revision: Brief.shape.revision,
  settings: BriefSettings,
});
const Movie = z.object({
  ...MovieIdentityFields,
  title: z.string(),
  originalTitle: z.string().nullish(),
  year: z.number().nullable(),
  status: z.string().nullish(),
  sha256: z.string().nullish(),
  remotePath: z.string().nullish(),
  wrongDeliveryHash: z.string().nullish(),
  transferredAt: z.string().nullish(),
  archivedAt: z.string().nullish(),
  missingAt: z.string().nullish(),
});
const Demand = z.object({ id: RequestId, media: Movie });
const Current = z.strictObject({
  artwork: Art.optional(),
  subject: z.string().optional(),
  held: z.boolean(),
  request: RequestId.optional(),
  unconfirmed: z.boolean(),
  reported: z.boolean().optional(),
  conflict: z.boolean(),
  removed: z.boolean(),
  missing: z.boolean(),
});
const SectionCounts = z.strictObject({
  picks: offset,
  saved: offset,
  requested: offset,
  feedback: offset,
});
const ReadingRun = BriefRun.extend({
  pickCount: z.number().int().nonnegative(),
  picks: z.array(
    Pick.extend({
      current: Current,
      evidence: z.array(Evidence.extend({ url: Evidence.shape.url.optional() })).min(1).max(16),
    }),
  ).max(12),
});
export const BriefReading = z.strictObject({
  version: z.literal(1),
  brief: Brief,
  next: z.iso.datetime().nullable(),
  runs: z.array(ReadingRun).max(24),
  decisions: z.array(Decision).max(12),
  history: z.array(
    BriefRun.pick({ id: true, createdAt: true, state: true, occurrence: true }).extend({
      revision: Brief.shape.revision,
      picks: z.number().int(),
    }),
  ).max(12),
  runCount: offset,
  selected: BriefRun.shape.id.optional(),
  page: z.strictObject({ offset, limit: z.literal(12), total: offset, counts: SectionCounts }),
});
type Movie = z.infer<typeof Movie>;
type Demand = z.infer<typeof Demand>;
type Run = z.infer<typeof BriefRun>;
type Decision = z.infer<typeof Decision>;
type Pick = z.infer<typeof Pick>;
type Data = {
  brief: z.infer<typeof Brief>;
  runs: Run[];
  decisions: Decision[];
  movies: Movie[];
  demand: Demand[];
  checks?: CopyReading[];
  removals?: Map<string, Removal[]>;
  offline?: boolean;
  artwork?: ReturnType<typeof artworkIndex>;
};

async function source(repo: string, id: string): Promise<Data> {
  const key = JSON.stringify(Brief.shape.id.parse(id));
  const rows = await queryData<{ spec: string; data: unknown }>(
    repo,
    removalPredicate + ' || (modelName == "requests" && (name == ' + JSON.stringify("brief-" + id) +
      ' || (specName == "briefRun" && attributes.brief.id == ' + key +
      ') || (specName == "briefDecision" && attributes.brief == ' + key +
      ') || specName == "copyReading" || (specName == "request" && attributes.intent.media.mediaKind == "movie")))' +
      ' || (modelName == "movie-catalog" && specName == "movie")' +
      ' || (modelName == "artwork" && specName == "artwork" && attributes.subject.startsWith("m-"))',
    removalPredicate + ' ? {"spec":"removal","data":' + removalProjection +
      '} : {"spec":specName,"data": specName=="request" ? {"id":attributes.id,"media":attributes.intent.media} : attributes}',
  );
  return briefData(rows);
}
export function briefData(rows: { spec: string; data: unknown }[]): Data {
  const parse = <T>(spec: string, schema: z.ZodType<T>) =>
    rows.filter((r) => r.spec === spec).map((r) => schema.parse(r.data));
  const brief = rows.find((r) => r.spec === "brief");
  if (!brief) throw Error("Unknown brief");
  return {
    brief: Brief.parse(brief.data),
    artwork: artworkIndex(rows.filter((r) => r.spec === "artwork").map((r) => r.data)),
    checks: parse("copyReading", CopyReading),
    removals: indexRemovals(rows.filter((r) => r.spec === "removal").map((r) => r.data)),
    movies: parse("movie", Movie),
    demand: parse("request", Demand),
    decisions: parse("briefDecision", Decision).sort((a, b) =>
      b.changedAt.localeCompare(a.changedAt)
    ),
    runs: parse("briefRun", BriefRun).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
    ),
  };
}

// Titles and all aliases must participate. Preserve the original row order
// even when different aliases match different holdings.
const holdings = new WeakMap<object, (pick: Pick) => number[]>();
function matches<T>(pick: Pick, rows: T[], movie: (row: T) => Movie) {
  let lookup = holdings.get(rows);
  if (!lookup) {
    const byIdentity = new Map<string, number[]>();
    const keys = (row: Movie | Pick) => [
      row.tmdbId && "tmdb-" + row.tmdbId,
      row.imdbId && "imdb-" + row.imdbId,
      row.localId && "local-" + row.localId,
      row.year + "-" + canonical(row.title),
      "originalTitle" in row && row.originalTitle && row.year + "-" + canonical(row.originalTitle),
    ];
    rows.forEach((row, i) => {
      for (const key of keys(movie(row))) {
        if (!key) continue;
        const list = byIdentity.get(key) ?? [];
        list.push(i);
        byIdentity.set(key, list);
      }
    });
    lookup = (p) =>
      [...new Set(keys(p).flatMap((k) => k ? byIdentity.get(k) ?? [] : []))].sort((a, b) => a - b);
    holdings.set(rows, lookup);
  }
  return lookup(pick).map((i) => rows[i]).filter((r) => sameMovie(pick, movie(r)));
}

// A run is immutable evidence. Only the separate current reading can claim
// possession or point to demand accepted after publication.
function current(pick: Pick, { movies, demand, checks, offline, removals, artwork }: Data) {
  const rows = matches(pick, movies, (m) => m),
    requested = matches(pick, demand, (r) => r.media);
  const found = [...rows, ...requested.map((r) => r.media)];
  const conflict = rows.length > 1 || found.some((m) => contradicts(pick, m)) ||
    new Set(found.map((m) => movieCatalogId(m))).size > 1;
  const row = rows[0], identity = found[0];
  const subject = identity && !conflict ? "m-" + movieCatalogId(identity) : undefined;
  const possession = row && !conflict
    ? possessionOf({
      delivered: row.transferredAt,
      verified: verifiedDelivery(row) && !row.wrongDeliveryHash,
      archived: !!row.archivedAt,
      state: row.status,
      removals: subject ? removals?.get(subject) : undefined,
      copyCheck: checks?.find((c) => c.subject === subject),
    }, offline)
    : "none";
  return Current.parse({
    subject,
    artwork: subject ? artwork?.get(subject) : undefined,
    held: possession === "verified" && !row?.missingAt,
    request: !conflict ? requested[0]?.id : undefined,
    conflict,
    unconfirmed: possession === "unknown",
    ...(subject && row?.wrongDeliveryHash && !row.archivedAt ? { reported: true } : {}),
    removed: possession === "archived",
    missing: possession === "missing" || !!row?.missingAt,
  });
}

export function briefReading(data: Data, options: z.infer<typeof BriefQuery>, now = new Date()) {
  const { brief, runs, decisions } = data;
  const byId = new Map(runs.map((r) => [r.id, r]));
  const selected = options.run ? byId.get(options.run) : runs.find((r) => r.state === "complete");
  if (options.run && !selected) throw Error("Unknown brief occurrence");
  const published = (run?: Run) => run?.picks.map((pick) => ({ run, pick })) ?? [];
  const feedback = decisions.flatMap((d) => {
    const run = byId.get(d.run), pick = run?.picks.find((p) => p.id === d.pick);
    return run && pick ? [{ run, pick, decision: d }] : [];
  });
  const sections = {
    picks: published(selected),
    saved: feedback.filter((r) => r.decision.decision === "save" && !r.decision.requestId),
    requested: feedback.filter((r) => r.decision.requestId),
    feedback: feedback.filter((r) => ["pass", "useful"].includes(r.decision.decision)),
  };
  // Older clients expect the most recent runs together, including a manual
  // occurrence which might be followed immediately by a scheduled one.
  const entries = options.section ? sections[options.section] : runs.flatMap(published);
  const page = entries.slice(options.offset, options.offset + 12);
  const ids = new Set([
    ...(options.section ? runs.slice(0, 1) : runs.slice(0, 12)).map((r) => r.id),
    ...page.map((r) => r.run.id),
  ]);
  if (options.section && selected) ids.add(selected.id);
  const history = runs.slice(options.historyOffset, options.historyOffset + 12).map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    revision: r.brief.revision,
    state: r.state,
    occurrence: r.occurrence,
    picks: r.picks.length,
  }));
  return BriefReading.parse({
    version: 1,
    brief,
    next: previewBrief(
      brief.settings,
      now,
      runs.find((r) => r.occurrence.startsWith("friday-"))?.occurrence,
    ).next,
    selected: selected?.id,
    history,
    runCount: runs.length,
    runs: runs.filter((r) => ids.has(r.id)).map((run) => ({
      ...run,
      pickCount: run.picks.length,
      picks: page.filter((e) => e.run.id === run.id).map(({ pick }) => ({
        ...pick,
        evidence: pick.evidence.map((e) => ({ ...e, url: publicCitation(e.url) })),
        current: current(pick, data),
      })),
    })),
    decisions: decisions.filter((d) => page.some((e) => e.pick.id === d.pick)),
    page: {
      offset: options.offset,
      limit: 12,
      total: entries.length,
      counts: Object.fromEntries(Object.entries(sections).map(([key, v]) => [key, v.length])),
    },
  });
}
export async function readBrief(repo: string, id: string, raw: unknown = { id }, offline = false) {
  const options = BriefQuery.parse(raw);
  return briefReading({ ...await source(repo, id), offline }, options);
}
export async function previewSettings(repo: string, raw: unknown) {
  const edit = ReviewSettings.safeParse(raw);
  if (!edit.success) return previewBrief(raw);
  const { id, revision, settings } = edit.data;
  const { brief, runs, movies, demand, decisions } = await source(repo, id);
  if (brief.revision !== revision) throw Error("Brief changed; refresh before editing");
  const prior = runs.find((r) => r.state === "complete"), now = new Date();
  const preview = previewBrief(
    settings,
    now,
    runs.find((r) => r.occurrence.startsWith("friday-"))?.occurrence,
  );
  if (!prior) return preview;
  const candidates = rank(
    prior.picks,
    movies,
    settings,
    now.toISOString().slice(0, 10),
    prior.picks,
  );
  const eligible = candidates.filter((p) =>
    p.eligible && !p.local &&
    !demand.some((d) => sameMovie(p, d.media)) &&
    !decisions.some((d) => d.pick === p.id && d.decision === "pass")
  );
  return {
    ...preview,
    impact: {
      published: prior.picks.length,
      eligible: Math.min(eligible.length, settings.limit),
      at: prior.finishedAt,
      unknown: candidates.filter((p) => !p.eligible).length,
    },
  };
}
