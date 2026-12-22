/** Calendar and identity reconciliation. Suggestions never enter acquisition intake. */
import { z } from "npm:zod@4.5.1";
import {
  BriefRun,
  canonical,
  contradicts,
  Decision,
  sameMovie,
} from "../../extensions/models/_lib/briefs.ts";
import { movieCatalogId } from "../../extensions/models/_lib/catalog_identity.ts";
import {
  type Arrival,
  type PickEvent,
  ranked,
  reconcileWeek,
  Taste,
} from "../../extensions/models/_lib/curator.ts";
import { inventoryDigest } from "../../extensions/models/_lib/migration.ts";
import { ReleaseEvidence, weeklyAdmission } from "../../extensions/models/_lib/release_feed.ts";
import { verifiedDelivery } from "../../extensions/models/_lib/requests.ts";
import { OwnerRecord } from "../../extensions/models/_lib/owner_journal.ts";
import { queryData } from "../swamp.ts";
import type { Config } from "../config.ts";
import { installationPolicy } from "../automation_reading.ts";

const zone = z.string().min(1).max(120).refine((name) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
});
const at = z.iso.datetime(), digest = z.string().regex(/^[a-f0-9]{64}$/);
const key = z.string().regex(/^m-[1-9]\d*$/);
export const WeekQuery = z.strictObject({ zone, asOf: at.optional() });
export const WeeklyReview = z.strictObject({
  zone,
  asOf: at,
  expected: z.int().min(1).max(500),
  count: z.int().min(1).max(50),
  revision: digest,
  reviewed: z.literal(true),
});
export const LineupQuery = z.strictObject({
  zone,
  previous: z.uuid().optional(),
  genre: z.string().min(1).max(80).optional(),
  taste: z.boolean().default(false),
});
export const Keep = LineupQuery.extend({ revision: digest, draft: z.boolean() });
const PickRef = z.object({
  brief: z.uuid(),
  run: digest,
  pick: digest,
  target: key,
  index: z.int().nonnegative(),
  year: z.int(),
  title: z.string(),
});
const Frozen = z.object({
  rows: z.array(PickRef).max(20),
  excluded: z.array(key),
  revision: digest,
  week: z.iso.date(),
  draft: z.boolean(),
  eligible: z.iso.date(),
  grant: z.literal(false),
});
type Row = Record<string, unknown>;
export type LineupRow = { spec: string; data: Row };
type Scope = { region: string; limit: number; language: string; regional: boolean; local: boolean };
const Digital = z.object({ region: z.string(), tmdbId: z.int().positive(), discoveredAt: at });
const Receipt = z.object({
  target: key,
  at,
  sha: digest,
  bytes: z.int().nonnegative(),
  path: z.string(),
  valid: z.boolean(),
});
const demand = z.object({
  id: z.string(),
  acceptedAt: at,
  intent: z.object({ media: z.record(z.string(), z.unknown()) }),
  discovery: z.object({ automatic: z.boolean() }).optional(),
});
const values = (rows: LineupRow[], spec: string) =>
  rows.filter((r) => r.spec === spec).map((r) => r.data);
const unique = (items: string[]) => [...new Set(items)].sort();
const target = (r: Row) => "m-" + movieCatalogId(r);
// Limit expensive name normalization to plausible identity matches. Confirm
// every hit with the same identity and conflict rules as the brief writer.
function index(rows: Row[]) {
  const byName = new Map<string, Row[]>();
  function keys(r: Row) {
    const ids = ["imdbId", "tmdbId", "localId"].flatMap((k) => r[k] ? [k + "=" + r[k]] : []);
    const names = [r.title, r.originalTitle].flatMap((n) =>
      typeof n === "string" ? [r.year + ":" + canonical(n)] : []
    );
    return new Set([...ids, ...names]);
  }
  for (const r of rows) {
    for (const id of keys(r)) {
      if (!byName.has(id)) byName.set(id, []);
      byName.get(id)!.push(r);
    }
  }
  return (pick: Parameters<typeof sameMovie>[0], conflicts = false) => {
    for (const id of keys(pick)) {
      if (
        byName.get(id)?.some((other) =>
          other !== pick && sameMovie(pick, other) && (!conflicts || contradicts(pick, other))
        )
      ) return true;
    }
    return false;
  };
}
function identities(movies: Row[]) {
  const ids = new Set<string>(), byProvider = new Map<number, string>();
  for (const movie of movies) {
    const id = target(movie);
    if (ids.has(id)) throw Error("Duplicate movie identity");
    ids.add(id);
    if (typeof movie.tmdbId === "number") {
      if (byProvider.has(movie.tmdbId)) throw Error("Conflicting movie alias");
      byProvider.set(movie.tmdbId, id);
    }
  }
  return (n: number) => {
    const found = byProvider.get(n);
    if (!found && ids.has("m-" + n)) throw Error("Local identity conflict");
    return found ?? "m-" + n;
  };
}
export function week(rows: LineupRow[], scope: Scope, zone: string, now: Date) {
  const movies = values(rows, "movie"), provider = identities(movies);
  const digital = Digital.array().parse(values(rows, "digitalReleaseMovie"));
  const feed = movies.flatMap((movie) =>
    movie.releaseEvidence ? [{ movie, e: ReleaseEvidence.parse(movie.releaseEvidence) }] : []
  );
  const budget = weeklyAdmission(scope.region, scope.limit, now, digital, feed.map((r) => r.e));
  const scans = values(rows, "digitalReleaseRun").filter((s) =>
    s.language === scope.language && s.region === scope.region
  )
    .map((s) => at.parse(s.completedAt)).filter((s) =>
      +new Date(s) <= +now && s.slice(0, 10) >= budget.week
    ).sort();
  const picks: PickEvent[] = [
    ...digital.filter((x) => x.region === scope.region).map((x) => ({
      target: provider(x.tmdbId),
      at: x.discoveredAt,
      source: "digital" as const,
    })),
    ...feed.filter(({ e }) => e.region === scope.region && e.week === budget.week)
      .map(({ movie, e }) => ({
        target: target(movie),
        at: e.observedAt,
        source: "feed" as const,
      })),
  ];
  const auto = Decision.array().parse(values(rows, "briefDecision")).filter((d) =>
    d.actor === "automation" && d.decision === "get"
  );
  const decisions = auto.filter((d) =>
    d.changedAt.slice(0, 10) >= budget.week && +new Date(d.changedAt) <= +now
  );
  const shared = decisions.filter((d) => d.shared);
  const claimed = new Set(auto.map((d) => d.requestId).filter(Boolean));
  for (const d of demand.array().parse(values(rows, "request"))) {
    const media = d.intent.media;
    if (media.mediaKind !== "movie") continue;
    const id = typeof media.tmdbId === "number" ? provider(media.tmdbId) : target(media);
    picks.push({
      target: id,
      at: d.acceptedAt,
      source: d.discovery?.automatic || claimed.has(d.id) ? "friday" : "named",
    });
  }
  for (const d of decisions) {
    if (d.subject && key.safeParse(d.subject).success) {
      picks.push({ target: d.subject, at: d.changedAt, source: "friday" });
    }
  }
  const receipts = Receipt.array().parse(values(rows, "deliveryReceipt"));
  const titles = new Map(movies.map((m) => [target(m), String(m.title)]));
  const byInstant = new Map<string, typeof receipts>();
  for (const d of receipts) {
    const k = d.target + "@" + d.at;
    if (!byInstant.has(k)) byInstant.set(k, []);
    byInstant.get(k)!.push(d);
  }
  const events: Arrival[] = [], matched = new Set<string>(), held: string[] = [];
  for (const movie of movies) {
    const subject = target(movie);
    const history = Array.isArray(movie.previousDeliveries) ? movie.previousDeliveries : [];
    for (const r of [...history, movie]) {
      if (!r.transferredAt) continue;
      const same = byInstant.get(subject + "@" + r.transferredAt) ?? [];
      const receipt = same[0];
      if (
        same.length !== 1 || !receipt.valid || receipt.sha !== r.sha256 ||
        receipt.bytes !== r.bytes || receipt.path !== r.remotePath
      ) {
        held.push(subject);
        continue;
      }
      if (matched.has(subject + "@" + receipt.at)) throw Error("Duplicate receipt");
      matched.add(subject + "@" + receipt.at);
      const current = scope.local && r === movie && verifiedDelivery(r) && !r.wrongDeliveryHash &&
        !r.missingAt;
      events.push({ at: receipt.at, target: subject, current, removed: !!r.archivedAt });
    }
  }
  for (const receipt of receipts) {
    if (!matched.has(receipt.target + "@" + receipt.at)) held.push(receipt.target);
  }
  const tally = reconcileWeek(now, zone, picks, events);
  const arrived = new Set(tally.arrived);
  const recent = events.filter((d) => arrived.has(d.target) && d.current && !d.removed)
    .map((d) => ({ subject: d.target, verifiedAt: d.at, title: titles.get(d.target)! }))
    .sort((a, b) => a.subject.localeCompare(b.subject));
  const named = tally.events.filter((x) => x.source === "named");
  const friday = unique(tally.events.filter((x) => x.source === "friday").map((x) => x.target));
  const regional = unique(
    tally.events.filter((x) => ["digital", "feed"].includes(x.source)).map((x) => x.target),
  );
  const revision = inventoryDigest([zone, tally.local, recent, unique(held)]);
  return {
    zone,
    asOf: now.toISOString(),
    region: scope.region,
    limit: scope.limit,
    regional: scope.regional,
    start: tally.start,
    local: tally.local,
    reset: tally.reset,
    resetLocal: tally.resetLocal,
    completedAt: scans.at(-1),
    budget,
    regionalTargets: regional,
    auto: unique(tally.auto),
    receipts: tally.receipts,
    unique: tally.unique,
    removed: tally.removed,
    recent,
    revision,
    both: unique(tally.both),
    earlier: unique(tally.earlier),
    waiting: unique(tally.waiting),
    named: named.length,
    friday,
    shared: shared.length,
    held: unique(held),
    localStorage: scope.local,
  };
}
export function lineup(
  rows: LineupRow[],
  scope: Scope,
  args: z.infer<typeof LineupQuery>,
  now: Date,
) {
  const w = week(rows, scope, args.zone, now);
  const history = OwnerRecord.array().parse(values(rows, "ownerCommand")).filter((r) =>
    r.op === "lineups.save" && r.outcome?.state === "complete"
  )
    .sort((a, b) => b.started.localeCompare(a.started) || b.key.localeCompare(a.key));
  const old = args.previous
    ? history.find((r) => r.key === args.previous)
    : history.find((r) => r.op === "lineups.save" && !Frozen.parse(r.outcome!.result).draft);
  if (args.previous && !old) throw Error("Lineup unavailable");
  const previous = old ? Frozen.parse(old.outcome!.result) : undefined;
  const prior = unique([
    ...(previous?.rows.map((p) => p.target) ?? []),
    ...(previous?.excluded ?? []),
    ...w.auto,
  ]);
  const omit = new Set(prior);
  const tasteRows = values(rows, "ownerTaste");
  if (tasteRows.length > 1) throw Error("Multiple taste sources");
  const taste = Taste.parse(args.taste ? tasteRows[0] ?? {} : {});
  const runs = BriefRun.array().parse(values(rows, "briefRun")).filter((r) =>
    r.state === "complete" && r.brief.settings.region === scope.region
  )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  const decisions = Decision.array().parse(values(rows, "briefDecision"));
  const decided = new Set(
    decisions.filter((d) => ["save", "pass", "get"].includes(d.decision)).map((d) => d.pick),
  );
  const pool = runs.flatMap((run) => run.picks.map((pick, index) => ({ run, pick, index })));
  const holdings = [
    ...values(rows, "movie"),
    ...demand.array().parse(values(rows, "request")).map((r) => r.intent.media),
    ...pool.filter((p) => decided.has(p.pick.id)).map((p) => p.pick),
  ];
  const held = index(holdings), overlap = index(pool.map((p) => p.pick));
  const candidates = pool.filter(({ pick }) => {
    if (
      !pick.eligible || pick.local || !pick.tmdbId || decided.has(pick.id) ||
      omit.has("m-" + pick.tmdbId)
    ) return false;
    if (args.genre && !pick.genres.some((g) => g.toLowerCase() === args.genre!.toLowerCase())) {
      return false;
    }
    return !held(pick) && !overlap(pick, true);
  });
  const chosen: typeof pool = [];
  const selection = ranked(candidates.map((p) => p.pick), taste).flatMap(
    ({ pick, score, index }) => {
      if (chosen.length >= 20 || chosen.some((other) => sameMovie(pick, other.pick))) return [];
      const p = candidates[index];
      chosen.push(p);
      return [{
        target: "m-" + pick.tmdbId,
        title: pick.title,
        year: pick.year,
        brief: p.run.brief.id,
        run: p.run.id,
        pick: pick.id,
        index: p.index,
        why: pick.matched.slice(0, 3).map((x) => x.slice(0, 80)),
        score: score?.total ?? 0,
      }];
    },
  );
  const revision = inventoryDigest([
    w.start,
    old?.key ?? null,
    prior,
    args.genre ?? null,
    taste.revision,
    selection,
  ]);
  return {
    rows: selection,
    revision,
    week: w.start,
    excluded: prior,
    previous: old?.key,
    eligible: w.reset,
    grant: false,
    drafts: history.filter((r) => Frozen.parse(r.outcome!.result).draft).slice(0, 10).map((r) => ({
      key: r.key,
      at: r.started,
    })),
    editions: history.filter((r) => !Frozen.parse(r.outcome!.result).draft).slice(0, 10).map(
      (r) => ({ key: r.key, at: r.started }),
    ),
    runs: runs.length,
    screened: pool.length,
    zone: args.zone,
    resetLocal: w.resetLocal,
  };
}

export async function collection(repo: string, config: Config) {
  const policy = await installationPolicy(repo, config, true);
  const { region, limit, language } = config.interests;
  const scope = {
    region,
    limit,
    language,
    regional: !!policy.weekly,
    local: config.providers.destination === "local" && policy.rules.storage !== "unconfirmed",
  };
  const provider = policy.weekly
    ? " || (modelName == " + JSON.stringify(policy.weekly.model) +
      ' && specName in ["digitalReleaseRun","digitalReleaseMovie"])'
    : "";
  const rows = await queryData<LineupRow>(
    repo,
    '(modelName == "movie-catalog" && specName == "movie") || ' +
      '(modelName == "pipeline" && specName == "deliveryReceipt" && attributes.item.startsWith("m-")) || ' +
      '(modelName == "requests" && (specName in ["briefDecision","briefRun","ownerTaste"] || ' +
      '(specName == "request" && attributes.intent.media.mediaKind == "movie") || ' +
      '(specName == "ownerCommand" && attributes.op == "lineups.save")))' + provider,
    '{"spec":specName,"data":specName=="deliveryReceipt" ? {"target":attributes.item,"at":attributes.receipt.verifiedAt,' +
      '"sha":attributes.receipt.manifestSha256,"bytes":attributes.receipt.totalBytes,"path":attributes.receipt.destination,' +
      '"valid":attributes.receipt.provider=="local" && attributes.item=="m-"+attributes.receipt.key && ' +
      "attributes.manifest.key==attributes.receipt.key && attributes.manifest.aggregateSha256==attributes.receipt.manifestSha256 && " +
      "attributes.manifest.totalBytes==attributes.receipt.totalBytes} : attributes}",
  );
  return { rows, scope };
}
function cutoff(asOf?: string) {
  const now = new Date();
  if (!asOf) return now;
  if (+now - Date.parse(asOf) > 600000 || Date.parse(asOf) > +now) {
    throw Error("Refresh the calendar");
  }
  return new Date(asOf);
}
export async function readCollection(repo: string, config: Config, op: string, input: unknown) {
  const { rows, scope } = await collection(repo, config);
  if (op === "lineups.read") return lineup(rows, scope, LineupQuery.parse(input), new Date());
  const args = WeekQuery.parse(input);
  return week(rows, scope, args.zone, cutoff(args.asOf));
}
export async function freezeLineup(repo: string, config: Config, input: unknown) {
  const { revision, draft, ...args } = Keep.parse(input);
  const { rows, scope } = await collection(repo, config);
  const result = lineup(rows, scope, args, new Date());
  if (result.revision !== revision || !result.rows.length) throw Error("Lineup changed");
  const saved = Frozen.parse({ ...result, draft, eligible: draft ? result.eligible : result.week });
  if (new TextEncoder().encode(JSON.stringify(saved)).length > 24000) {
    throw Error("Too many exclusions");
  }
  return saved;
}
export async function weeklySelection(repo: string, config: Config, input: unknown) {
  const args = WeeklyReview.parse(input);
  const { rows, scope } = await collection(repo, config);
  const reading = week(rows, scope, args.zone, cutoff(args.asOf));
  if (
    !scope.local || reading.held.length || reading.revision !== args.revision ||
    reading.recent.length !== args.count ||
    new Set(reading.recent.map((r) => r.subject)).size !== args.count
  ) {
    throw Error("Changed week or missing evidence");
  }
  return reading.recent;
}
