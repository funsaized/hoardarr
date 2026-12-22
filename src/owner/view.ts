import { Recovery } from "../../extensions/models/_lib/transfer_observation.ts";
/** Rebuildable owner reads. No provider calls, effects or cached authority. */
import {
  BriefSettings,
  digest,
  nextFriday,
  publicCitation,
} from "../../extensions/models/_lib/briefs.ts";
import { ArtworkRecord } from "../../extensions/models/_lib/artwork.ts";
import { CopyReading } from "../../extensions/models/_lib/copy_inspection.ts";
import { Removal, uncertainRemoval } from "../removal_reading.ts";
import { z } from "npm:zod@4.5.1";
import { Finale, ScopeSchema } from "../../extensions/models/_lib/requests.ts";
import { ArrivalReading } from "../../extensions/models/_lib/arrivals.ts";
import { SwitchPolicy } from "../../extensions/models/_lib/switch_release.ts";
import {
  canResumeTransfer,
  releaseHolds,
  supersedesSearch,
} from "../../extensions/models/_lib/policy.ts";

const key = z.string().min(1).max(180);
const count = z.number().int().nonnegative();
const time = z.string().nullish();
const text = z.string();
const filters = ["shelf", "wanted", "followed", "saved", "archived", "checks", "all"] as const;
export const OwnerQuery = z.strictObject({
  view: z.enum([
    "today",
    "library",
    "transfers",
    "deliveries",
    "decisions",
    "repairs",
    "automation",
    "requests",
  ]).default("today"),
  item: key.optional(),
  receipt: z.union([z.literal("latest"), z.iso.datetime()]).optional(),
  season: count.optional(),
  page: count.min(1).max(50000).default(1),
  detailPage: count.min(1).max(50000).default(1),
  intentPage: count.min(1).max(50000).default(1),
  candidatePage: count.min(1).max(50000).default(1),
  timelinePage: count.min(1).max(50000).default(1),
  timelineOrder: z.enum(["newest", "oldest"]).default("newest"),
  q: text.trim().max(300).default(""),
  filter: z.enum(filters).default("shelf"),
  kind: z.enum(["all", "movie", "episode", "series"]).default("all"),
  sort: z.enum(["title", "title-desc", "release", "delivery"]).default("title"),
  stage: z.enum(["all", "downloading", "queued", "finishing", "seeding"]).default("all"),
});
const Weekly = z.strictObject({
  week: z.iso.date(),
  discovered: count,
  feeds: count,
  remaining: count,
  completedAt: time,
  language: text,
});
export const Automation = z.strictObject({
  stale: z.boolean().optional(),
  refreshing: z.boolean().optional(),
  weekly: Weekly.optional(),
  downloader: text.optional(),
  storage: z.enum(["confirmed", "unconfirmed", "not-enrolled"]).optional(),
  checkedAt: z.iso.datetime().optional(),
  scoped: z.boolean().optional(),
  profile: text,
  agent: text,
  enabled: z.boolean(),
  cron: text,
  admission: z.enum(["open", "paused", "unknown"]),
  owner: text.nullable(),
  region: text,
  movies: z.boolean(),
  limit: count,
  searches: count,
  downloads: count,
  batch: count,
  concurrency: count,
  retryHours: count,
  minimumBytes: count,
  seedTime: text,
  stallMinutes: count,
  episodeLimit: count,
  movieLimit: count,
  configured: SwitchPolicy,
  installed: SwitchPolicy.nullable(),
  nativeReady: z.boolean(),
  gapMinutes: count.default(15),
  graceMinutes: count.default(30),
  local: z.boolean(),
  remaining: count.nullable(),
});
type Rules = z.infer<typeof Automation>;
export const Art = z.strictObject({
  thumbnail: text.regex(/^\/api\/artwork\/[a-f0-9]{64}$/),
  full: text.regex(/^\/api\/artwork\/[a-f0-9]{64}$/),
  width: count,
  height: count,
  attribution: text,
  creditUrl: z.url({ protocol: /^https$/ }).optional(),
});
export function artworkIndex(records: unknown[]) {
  const images = new Map<string, z.infer<typeof Art>>();
  for (const value of records) {
    const record = ArtworkRecord.safeParse(value);
    if (!record.success) continue;
    const image = record.data;
    images.set(image.subject, {
      thumbnail: "/api/artwork/" + image.thumbnail,
      full: "/api/artwork/" + image.digest,
      width: image.width,
      height: image.height,
      attribution: image.attribution,
      creditUrl: publicCitation(image.creditUrl),
    });
  }
  return images;
}
const Delivery = z.object({
  verified: z.boolean().optional(),
  reported: z.boolean().optional(),
  missingAt: time,
  unread: z.boolean().optional(),
  at: text,
  id: key,
  removedAt: time,
  bytes: count.nullish(),
});
const Candidate = z.object({
  id: z.union([text, count]),
  provider: text,
  kind: text,
  name: text.nullish(),
  number: time,
  date: time,
  note: time,
  revision: time,
  match: z.object({ id: count, title: text, number: time, date: time, revision: text }).optional(),
});
const Health = z.object({
  networkReady: z.boolean().optional(),
  active: z.boolean().optional(),
  decision: text,
  observedAt: count,
  lastProgressAt: count.nullish(),
  bytes: count.nullish(),
  idleMs: count,
  metadataMs: count.nullish(),
  byteRate: z.number().nullish(),
  etaSeconds: z.number().nullish(),
  alternateSearch: z.boolean().optional(),
  events: z.array(
    z.object({ at: count, decision: text, until: count.optional(), count: count.optional() }),
  ).max(8).optional(),
});
const Search = z.object({
  outcome: time,
  searchedAt: time,
  partial: z.boolean().optional(),
  lastSuccessfulAt: time,
  nextSearchAt: time,
  rankedCount: count.nullish(),
});
const Switch = z.object({
  bytes: count.optional(),
  createdAt: time,
  phase: text,
  updatedAt: text,
  oldHash: text,
  newHash: text,
  rank: count,
  attemptId: text.optional(),
});
const Follow = z.object({
  id: key,
  revision: text,
  scope: text,
  season: count.nullish(),
  finalEpisode: count.optional(),
});
const Intent = z.object({
  id: key,
  title: text,
  originalTitle: time,
  selection: ScopeSchema,
  revision: text,
  acceptedAt: text,
  endedAt: time,
  endReason: z.enum(["finale", "stopped"]).optional(),
  finale: Finale.optional(),
  series: count.nullish(),
  targets: z.array(key).nullable(),
  discovery: z.object({
    brief: key,
    run: key,
    pick: key,
    revision: count,
    automatic: z.boolean(),
    actor: z.enum(["board", "terminal-owner", "operator", "automation"]).optional(),
  })
    .nullish(),
});
const Message = z.object({
  id: key,
  actor: text,
  waiting: z.boolean().optional(),
  workingUntil: time,
  retryHold: time,
  retries: count.optional(),
  requests: z.array(key).optional(),
  subject: time,
  requestId: time,
  createdAt: text,
  topic: text.optional(),
  question: time,
  retryAt: time,
  dispatch: time,
  answeredBy: time,
});
const Saved = z.object({ title: text, year: count, brief: key, pick: key, subject: time });
const Occurrence = z.object({
  id: key,
  createdAt: z.iso.datetime(),
  deadline: z.iso.datetime(),
  occurrence: text,
  state: z.enum(["queued", "failed", "complete"]),
});
const Brief = z.object({
  id: key,
  text: text,
  paused: z.boolean(),
  cadence: BriefSettings.shape.cadence,
  timezone: BriefSettings.shape.timezone,
  revision: count,
  lastFriday: text.optional(),
  pending: Occurrence.optional(),
  latest: Occurrence.optional(),
});
const Upcoming = Brief.extend({ next: z.iso.datetime().nullable() });
export function upcomingBriefs(briefs: z.infer<typeof Brief>[], now = new Date()) {
  return briefs.filter((b) =>
    !b.paused && (b.pending || b.cadence === "friday" || b.latest?.state === "failed")
  )
    .map((b) => ({ ...b, next: nextFriday(b, now, b.lastFriday) }))
    .sort((a, b) =>
      Number(!!b.pending) - Number(!!a.pending) ||
      (a.pending?.createdAt ?? a.next ?? "~").localeCompare(
        b.pending?.createdAt ?? b.next ?? "~",
      ) || a.id.localeCompare(b.id)
    )
    .slice(0, 3);
}
const Incident = z.object({
  source: text,
  kind: z.enum(["credentials", "rate-limit", "unavailable"]).optional(),
  openedAt: time,
  affectedCount: count.optional(),
  affected: z.array(text),
  observedAt: time,
  nextProbeAt: time,
  lastSuccess: time,
});
const IncidentReading = Incident.strict().extend({
  subject: text.regex(/^incident:[a-f0-9]{64}$/),
  affectedCount: count,
  affected: z.array(text).max(80),
});
/** An attachment references the observations the owner saw, including the
 * affected set. A later outage of the same provider is a different context. */
export function incidentReading(value: unknown) {
  const i = Incident.parse(value);
  const subject = "incident:" + digest([
    i.source,
    i.kind,
    i.openedAt,
    i.observedAt,
    i.lastSuccess,
    i.nextProbeAt,
    [...i.affected].sort(),
  ]);
  return IncidentReading.parse({
    ...i,
    subject,
    affectedCount: i.affected.length,
    affected: i.affected.slice(0, 80),
  });
}
const Outcome = z.object({ id: count, reason: text, action: text });
const Source = z.object({
  choice: z.string().max(80).optional(),
  artworkRevision: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  details: z.array(Outcome).optional(),
  id: key,
  key: key.optional(),
  observedAt: time,
  source: time,
  sourceUrl: z.url({ protocol: /^https$/ }).optional(),
  title: text.nullish(),
  providerName: time,
  providerEpisodeTitle: time,
  show: time,
  showId: z.union([text, count]).nullish(),
  seriesKey: time,
  season: count.nullish(),
  episode: count.nullish(),
  episodeTitle: time,
  year: count.nullish(),
  airDate: time,
  copyCheck: CopyReading.optional(),
  removals: Removal.array().optional(),
  artwork: Art.optional(),
  seriesArtwork: Art.optional(),
  state: time,
  hash: time,
  delivered: time,
  verified: z.boolean().optional(),
  reported: z.boolean().optional(),
  archived: z.boolean().optional(),
  removedAt: time,
  cleaned: time,
  deliveries: z.array(Delivery).optional(),
  review: z.boolean().optional(),
  reason: time,
  candidates: z.array(Candidate).optional(),
  canConfirm: z.boolean().optional(),
  reviewRevision: time,
  search: Search.optional(),
  releaseSwitch: Switch.optional(),
  health: Health.optional(),
  attempts: count.nullish(),
  hold: z.enum(releaseHolds).optional(),
  eligibleAt: time,
  replacementRequestedAt: time,
  yearCorrectedAt: time,
  copyRequestedAt: time,
  replacementRequest: time,
  follows: z.array(Follow).optional(),
  identityLinks: z.array(z.object({ provider: time, reason: time, actor: time })).optional(),
  rejections: z.array(z.object({ at: time, hash: time, reason: time })).nullish(),
});
const Live = z.object({
  id: key,
  title: text,
  state: text,
  seed: z.boolean().optional(),
  progress: z.number().nullish(),
  bytes: count.nullish(),
  total: count.nullish(),
  peers: count.nullish(),
  rank: count.nullish(),
  speed: z.number().nullish(),
  uploaded: count.nullish(),
  eta: z.number().nullish(),
  recovery: time,
  recoveryBlock: time,
});
const Show = z.object({
  id: z.union([key, count]),
  key,
  name: text,
  providerName: time,
  artwork: Art.optional(),
  follows: z.array(Follow).optional(),
});
const ObservedRow = Source.extend({
  handoff: z.enum(["published", "matched"]).optional(),
  health: Health.extend({ recovery: Recovery.optional(), session: text.optional() }).optional(),
});
const ObservedTransfer = Live.extend({ session: text.optional() });
const Catalog = z.object({
  pins: z.record(key, text).default({}),
  rows: z.array(ObservedRow),
  closed: z.array(Source).default([]),
  coverage: z.array(Source).default([]),
  shows: z.array(Show).default([]),
  intents: z.array(Intent).default([]),
  messages: z.array(Message).default([]),
  briefs: z.array(Brief).default([]),
  saved: z.array(Saved).default([]),
  receipts: z.array(key).default([]),
  marks: z.array(key).default([]),
  arrivals: ArrivalReading.default({ through: null, seen: [] }),
  incidents: z.array(Incident).default([]),
  decisions: z.array(
    z.object({
      action: text,
      target: text,
      revision: text,
      candidate: count.nullish(),
      match: count.nullish(),
      at: time,
    }),
  ).default([]),
});
type Row = z.infer<typeof ObservedRow>;
type Transfer = z.infer<typeof ObservedTransfer>;
type IntentRow = z.infer<typeof Intent>;
const Reading = z.strictObject({
  source: z.enum(["live", "saved"]).optional(),
  observed: count.nullable(),
  changed: count.nullable(),
  revision: text.nullable(),
  stale: z.boolean(),
  refreshing: z.boolean(),
});
type Reading = z.infer<typeof Reading>;
const Action = z.strictObject({
  action: z.enum([
    "switch",
    "reseed",
    "retry",
    "resume",
    "recheck",
    "replace",
    "get",
    "get-episode",
    "get-aired",
    "follow",
    "through-finale",
    "stop-follow",
    "rename",
    "artwork",
    "inspect",
    "remove",
    "remove-season",
    "fill-season",
    "fill-series",
    "confirm",
    "link",
    "exclude",
  ]),
  disabled: time,
});
const WorkPhase = z.enum([
  "review",
  "decision",
  "resolved",
  "archived",
  "blocked",
  "switching",
  "held",
  "recovery",
  "verifying",
  "queued",
  "paused",
  "unknown",
  "baseline",
  "moving",
  "waiting",
  "metadata",
  "unrequested",
  "unaired",
  "retry",
  "wanted",
]);
const Work = z.strictObject({
  subject: key,
  verification: z.enum(["confirmed", "historical", "pending", "unknown", "none"]),
  trigger: z.enum(["owner", "operator", "media-run", "downloader", "evidence", "none"]),
  rule: z.strictObject({ name: text, revision: time }),
  attemptsRemaining: count.nullable(),
  observedAt: count.nullable(),
  phase: WorkPhase,
  reason: text.nullable(),
  label: text,
  actor: text,
  next: text,
  eligibleAt: time,
  possession: z.enum(["verified", "archived", "missing", "unknown", "none"]),
  confidence: text,
  lastChange: time,
  actions: z.array(Action),
  provenance: z.array(text),
});
const Card = z.strictObject({
  id: key,
  key: key.optional(),
  title: text,
  subtitle: time,
  artwork: Art.optional(),
  kind: text,
  year: count.nullish(),
  airDate: time,
  label: text,
  phase: text,
  at: time,
  removedAt: time,
  bytes: count.nullish(),
  total: count.nullish(),
  progress: z.number().nullish(),
  speed: z.number().nullish(),
  rank: count.nullish(),
  seed: z.boolean().optional(),
  seriesKey: time,
  show: time,
  season: count.nullish(),
  episode: count.nullish(),
  message: time,
  brief: time,
  request: time,
});
const Link = Intent.omit({ targets: true }).extend({
  total: count.nullable(),
  origin: Message.optional(),
});
const TimelineEvent = z.strictObject({
  at: z.iso.datetime(),
  source: text,
  label: text,
  detail: text.optional(),
  until: z.iso.datetime().optional(),
  count: count.optional(),
  request: key.optional(),
  message: key.optional(),
  brief: key.optional(),
  actor: key.optional(),
  revision: key.optional(),
  command: key.optional(),
  attempt: key.optional(),
  run: z.uuid().optional(),
});
type Operation = {
  id: string;
  mode: string;
  status: string;
  started: number;
  finished?: number;
  subject?: string;
  commandKey?: string;
  authority?: string;
  action?: string;
  revision?: string;
  runId?: string;
};
type RecordedDecision = z.infer<typeof Catalog>["decisions"][number];
/** Commands are attempts. Only evidence from the responsible writer can confirm their effect. */
function timeline(
  row: Row,
  requests: IntentRow[],
  origins: Map<string, z.infer<typeof Message>>,
  decisions: RecordedDecision[],
  commands: Operation[],
  page: number,
  order: "newest" | "oldest",
) {
  const list: z.infer<typeof TimelineEvent>[] = [];
  const stamp = (at: string | number) => new Date(at).toISOString();
  function add(
    at: string | number | null | undefined,
    source: string,
    label: string,
    fields: Partial<z.infer<typeof TimelineEvent>> = {},
  ) {
    if (at == null || !Number.isFinite(new Date(at).getTime())) return;
    list.push({ at: stamp(at), source, label, ...fields });
  }
  const requestIds = new Set(requests.map((i) => i.id));
  for (const i of requests) {
    const origin = origins.get(i.id);
    const ref = {
      request: i.id,
      message: origin?.id,
      actor: origin?.actor ?? (i.discovery?.automatic ? "automatic brief" : undefined),
      brief: i.discovery?.brief,
    };
    add(i.acceptedAt, "Request", "Accepted · " + i.selection.scope, ref);
    if (i.finale) {
      add(i.finale.at, "Request", "Finale set to episode " + i.finale.episode, {
        request: i.id,
        actor: i.finale.actor,
        command: i.finale.key,
        revision: i.finale.revision,
      });
    }
    add(i.endedAt, "Request", i.endReason === "finale" ? "Finale covered" : "Follow stopped", {
      request: i.id,
      revision: i.revision,
    });
  }
  for (const command of commands) {
    if (
      !command.subject ||
      command.subject !== row.id && command.subject !== row.key && !requestIds.has(command.subject)
    ) continue;
    const ref = {
      command: command.commandKey ?? command.id,
      actor: command.authority ?? "board",
      attempt: command.id,
      revision: command.revision,
      run: command.runId,
    };
    const action = command.action ?? command.mode;
    add(command.started, "Command", action + " · started", ref);
    add(command.finished, "Command", action + " · " + command.status, ref);
  }
  for (const d of decisions) {
    add(d.at, "Identity", d.action, {
      revision: d.revision,
      detail: d.candidate
        ? "Provider record " + d.candidate + (d.match ? " · episode " + d.match : "")
        : undefined,
    });
  }
  for (const d of row.deliveries ?? []) {
    add(
      d.at,
      "Delivery",
      d.reported
        ? "Delivery later reported as wrong"
        : d.verified
        ? "Delivery verified"
        : "Delivery recorded",
    );
    add(d.missingAt, "Library", "Copy missing");
    add(d.removedAt, "Library", "Local copy removed");
  }
  if (row.archived && !row.deliveries?.some((d) => d.removedAt === row.removedAt)) {
    add(row.removedAt, "Library", "Local copy removed");
  }
  for (const removal of row.removals ?? []) {
    add(removal.at, "Removal", "Batch · " + removal.status.replace("-", " "), {
      actor: removal.owner ? "Library confirmation" : "Operator",
      command: removal.id,
      revision: removal.verifiedAt,
      detail: "Accepted " + removal.acceptedAt,
    });
  }
  add(row.cleaned, "Staging", "Cleanup confirmed");
  add(row.copyCheck?.checkedAt, "Library", "File check · " + row.copyCheck?.state, {
    revision: row.copyCheck?.verifiedAt,
  });
  add(row.replacementRequestedAt, "Request", "Replacement requested");
  add(row.copyRequestedAt, "Request", "New copy requested");
  add(row.yearCorrectedAt, "Catalog", "Release year corrected");
  for (const r of row.rejections ?? []) {
    add(r.at, "Release", "Release rejected", {
      revision: r.hash ?? undefined,
      detail: r.reason ?? undefined,
    });
  }
  add(row.search?.searchedAt, "Search", row.search?.outcome ?? "Search recorded");
  if (row.releaseSwitch) {
    const s = row.releaseSwitch;
    add(s.createdAt, "Recovery", "Switch reserved", { attempt: s.attemptId, revision: s.oldHash });
    add(s.updatedAt, "Recovery", "Switch · " + s.phase, {
      attempt: s.attemptId,
      revision: s.newHash,
    });
  }
  for (const e of row.health?.events ?? []) {
    const label = ({
      baseline: "Starting byte count",
      idle: "No new bytes",
      progress: "Bytes increased",
      stall: "Waiting for peers",
      uncertain: "Incomparable readings",
      inactive: "Observation paused",
      metadata: "Waiting for metadata",
      "metadata-timeout": "Metadata timed out",
    } as Record<string, string>)[e.decision] ?? "Reading saved";
    add(e.at, "Downloader", label, {
      count: e.count,
      until: e.until ? stamp(e.until) : undefined,
      revision: row.hash ?? undefined,
    });
  }
  return {
    timeline: list.sort((a, b) =>
      order === "newest" ? b.at.localeCompare(a.at) : a.at.localeCompare(b.at)
    )
      .slice((page - 1) * 120, page * 120),
    timelineCount: list.length,
  };
}
const Detail = z.strictObject({
  row: Source,
  timeline: z.array(TimelineEvent).max(120),
  timelineCount: count,
  intentCount: count,
  candidateCount: count,
  decisions: z.array(Catalog.shape.decisions.unwrap().element).max(20),
  work: Work,
  transfer: Live.nullable(),
  intents: z.array(Link).max(40),
  messages: z.array(Message).max(20),
  episodes: z.array(Card).max(40),
  episodeCount: count,
  held: count,
  coverage: z.strictObject({
    allHeld: count,
    held: count,
    missing: count,
    allMissing: count,
    unrequested: count,
    unaired: count,
  }),
  seasons: z.array(count),
  selectedReceipt: Delivery.optional(),
  receipts: z.array(Delivery).max(40),
  receiptCount: count,
});
export const OwnerView = z.strictObject({
  version: z.literal(1),
  pendingCount: count,
  catalog: Reading,
  live: Reading,
  rules: Automation.nullable(),
  summary: z.strictObject({
    decisions: count,
    waiting: count,
    verifying: count,
    moving: count,
    transfers: count,
    unread: count,
    titles: count,
    held: count,
  }),
  missing: Card.optional(),
  decisions: z.array(Card).max(3),
  arrivals: z.array(Card).max(8),
  briefs: z.array(Upcoming).max(3),
  items: z.array(Card).max(30),
  counts: z.record(text, count),
  total: count,
  page: count,
  detail: Detail.nullable(),
  incidents: z.array(IncidentReading).max(30),
  log: z.array(Catalog.shape.decisions.unwrap().element).max(50),
  pending: z.array(Message).max(10),
});
type CardRow = z.infer<typeof Card>;
type WorkRow = z.infer<typeof Work>;
function controls(
  row: Row,
  status: WorkRow,
  coverage: z.infer<typeof Detail>["coverage"],
  rules: Rules | null,
  canOperate: boolean,
  catalog: Reading,
) {
  const restricted = !canOperate
    ? "Requires the library owner or operator."
    : catalog.stale
    ? "Read the current catalog before making changes."
    : catalog.refreshing || rules?.refreshing
    ? "Checking the latest evidence before enabling changes."
    : !rules
    ? "Confirm the installation settings first."
    : rules.storage === "unconfirmed"
    ? "Restore enrolled storage before acting."
    : rules.admission !== "open"
    ? "An operator must confirm admission before changes."
    : undefined;
  const add = (action: WorkRow["actions"][number]["action"], disabled?: string) =>
    status.actions.push({ action, disabled: restricted ?? disabled });
  if (restricted) { for (const a of status.actions) a.disabled = restricted; }
  const unsupported = rules?.scoped === false
    ? "The current provider cannot expand named requests."
    : undefined;
  if (status.phase === "decision") {
    if (row.canConfirm) {
      add(
        "confirm",
        rules?.profile === "devvm-nordvpn-local"
          ? undefined
          : "Series review requires an enrolled operator console.",
      );
    }
    if (row.candidates?.some((c) => c.match)) add("link");
    if (row.candidates?.some((c) => c.revision)) add("exclude");
  }
  if (row.state === "unrequested" && row.airDate) add("get-episode", unsupported);
  if (!row.key) return;
  add("rename");
  add("artwork");
  const local = rules && !rules.local
    ? "Only a local destination supports this operation."
    : undefined;
  if (row.key.startsWith("s-")) {
    add("get-aired", unsupported);
    add("through-finale", unsupported);
    add("follow", unsupported);
    if (row.follows?.length) add("stop-follow");
    if (coverage.allMissing) add("fill-series");
    if (coverage.missing) add("fill-season");
    if (coverage.allHeld) add("remove", local);
    if (coverage.held) add("remove-season", local);
    return;
  }
  if (status.possession === "verified" || status.reason === "awaiting-archive") {
    add("remove", local);
  }
  if (
    status.phase === "held" && row.cleaned && row.hash && row.replacementRequest && rules?.local
  ) add("replace");
  if (row.verified && row.delivered && !row.archived) add("inspect", local);
  if (
    row.archived && row.state === "transferred" ||
    !row.delivered && !row.hash && ["wanted", "unaired", "retry"].includes(status.phase)
  ) add("get");
}

const activeSwitch = (r: Row) =>
  r.releaseSwitch && !["committed", "cancelled"].includes(r.releaseSwitch.phase);
function canAnswer(r: Row) {
  return r.review &&
    (r.canConfirm ||
      /^review-tracked-[a-f0-9]{32}-episodes$/.test(r.id) &&
        r.candidates?.some((c) => c.revision || c.match?.revision));
}
/** A failed check is scoped to one receipt. A later verified copy supersedes it. */
export function possessionOf(row: {
  delivered?: unknown;
  verified?: boolean;
  archived?: boolean;
  state?: unknown;
  copyCheck?: { verifiedAt: string; state: string; checkedAt?: string };
  removals?: Removal[];
}, volumeUnavailable = false): WorkRow["possession"] {
  if (row.archived) return "archived";
  if (!row.delivered) return row.state === "missing" ? "unknown" : "none";
  if (volumeUnavailable || uncertainRemoval(row)) return "unknown";
  const check = row.copyCheck;
  if (check && check.verifiedAt === row.delivered) {
    if (check.state === "absent") return "missing";
    if (check.state !== "present") return "unknown";
  }
  return row.verified && ["transferred", "cleanup-pending"].includes(String(row.state))
    ? "verified"
    : "unknown";
}
// Match the media planner and prioritizeEpisodes. A prior search remains in the timeline,
// but cannot hold a corrected movie or a newly authorized copy in the old retry window.
function currentSearch(r: Row) {
  const search = r.search;
  if (!search?.searchedAt || r.state === "selected") return;
  const kind = r.key?.startsWith("m-") ? "movie" : "episode";
  if (
    kind === "movie" && search.outcome === "selected" ||
    supersedesSearch(kind, r, search.searchedAt)
  ) return;
  return search;
}
export function explain(
  r: Row,
  t: Transfer | undefined,
  rules: Rules | null,
  shared = false,
  stale = false,
  measuredAt?: number | null,
): WorkRow {
  const h = r.health, sw = r.releaseSwitch;
  const allowance = r.key?.startsWith("m-") ? rules?.movieLimit : rules?.episodeLimit;
  const attemptsRemaining = allowance != null && r.attempts != null
    ? Math.max(0, allowance - r.attempts)
    : null;
  const fresh = h && rules && h.observedAt <= Date.now() &&
    Date.now() - h.observedAt <= rules.gapMinutes * 60000;
  const disabled = rules?.storage === "unconfirmed"
    ? "Restore enrolled storage before acting."
    : stale
    ? "Refresh downloader and catalog evidence first."
    : !rules?.nativeReady
    ? "Requires a native Torlink connection and matching interface."
    : rules.admission !== "open"
    ? "Check admissions before acting."
    : undefined;
  const check = r.copyCheck?.verifiedAt === r.delivered ? r.copyCheck : undefined;
  const removal = uncertainRemoval(r);
  const possession = possessionOf(r, rules?.storage === "unconfirmed");
  const actions: WorkRow["actions"] = [];
  const provenance = [
    "catalog",
    ...(t ? ["downloader"] : []),
    ...(h ? ["transferObservation"] : []),
    ...(sw ? ["releaseSwitch"] : []),
    ...(r.search ? ["searchState"] : []),
    ...(r.delivered ? ["delivery history"] : []),
    ...(r.removals?.length ? ["archives"] : []),
  ];
  const search = currentSearch(r);
  const emptyAlternate = h?.alternateSearch && t?.bytes === 0 && h.bytes === 0 &&
    h.lastProgressAt == null && !disabled;
  const lastChange = [
    r.state === "resolved" ? r.observedAt : null,
    check?.checkedAt,
    r.removals?.[0]?.at,
    r.removedAt,
    r.delivered,
    r.yearCorrectedAt,
    r.replacementRequestedAt,
    r.copyRequestedAt,
    sw?.updatedAt,
    r.search?.searchedAt,
    h?.lastProgressAt ? new Date(h.lastProgressAt).toISOString() : null,
    h?.events?.length ? new Date(h.events.at(-1)!.at).toISOString() : null,
  ].filter((s): s is string => !!s).sort().at(-1) ?? null;
  const trigger = rules?.storage === "unconfirmed"
    ? "Restore and verify the enrolled volumes first."
    : rules?.admission === "unknown"
    ? "The operator must verify admission status."
    : rules?.admission === "paused"
    ? "Admissions must reopen."
    : !rules
    ? "Schedule unknown. An admitted media run is required."
    : rules.enabled
    ? "Next eligible media run."
    : "Schedule disabled. An operator must start a media run.";
  function result(
    phase: WorkRow["phase"],
    label: string,
    next: string,
    reason: string | null = null,
    actor = "Swamp",
  ): WorkRow {
    const trigger = phase === "held" && r.cleaned || phase === "resolved"
      ? "none"
      : actor === "Owner"
      ? "owner"
      : actor === "Operator"
      ? "operator"
      : actor === "Torlink"
      ? "downloader"
      : actor === "Swamp"
      ? "media-run"
      : "evidence";
    const rule = phase === "switching" || phase === "waiting"
      ? { name: "switchPolicy", revision: sw?.attemptId ?? r.hash }
      : r.review
      ? {
        name: "identity",
        revision: r.reviewRevision ?? r.candidates?.[0]?.match?.revision ??
          r.candidates?.[0]?.revision,
      }
      : removal
      ? { name: "archive", revision: removal.id }
      : r.delivered
      ? { name: "delivery", revision: r.delivered }
      : h
      ? { name: "transferObservation", revision: r.hash }
      : search
      ? { name: "searchState", revision: search.searchedAt }
      : { name: "catalog", revision: r.observedAt };
    const verification = possession === "verified"
      ? "confirmed"
      : possession === "archived"
      ? "historical"
      : possession === "unknown" || possession === "missing"
      ? "unknown"
      : phase === "verifying"
      ? "pending"
      : "none";
    const canSearch = phase === "wanted" || phase === "retry" ||
      search?.outcome !== "selected" &&
        (reason === "alternate-eligible" || phase === "metadata" && emptyAlternate);
    const eligibleAt = phase === "wanted" && r.eligibleAt
      ? r.eligibleAt
      : canSearch
      ? search?.nextSearchAt ?? null
      : null;
    return {
      subject: r.key ?? r.id,
      rule,
      trigger,
      verification,
      phase,
      label,
      next,
      reason,
      actor,
      actions,
      eligibleAt,
      possession,
      lastChange,
      provenance,
      attemptsRemaining: possession === "none" && phase !== "verifying" && phase !== "resolved"
        ? attemptsRemaining
        : null,
      observedAt: h?.observedAt ?? null,
      confidence: stale
        ? "Last known reading"
        : sw
        ? "Switch journal"
        : t || r.delivered
        ? "Recorded"
        : "Catalog only",
    };
  }
  if (r.state === "resolved") {
    return result(
      "resolved",
      "Review closed",
      r.reason || "Reconciliation no longer needs your answer.",
      "reconciled",
    );
  }
  if (r.review) {
    return canAnswer(r)
      ? result(
        "decision",
        "Your choice",
        r.reason || "Compare the title, numbering and air date.",
        "identity",
        "Owner",
      )
      : result(
        "review",
        "Evidence needed",
        r.reason || "Waiting for stronger evidence.",
        "identity",
      );
  }
  if (r.archived) {
    return result(
      "archived",
      "Removed locally",
      "History is retained. Only a new request can restore a copy.",
      "removed",
      "Owner",
    );
  }
  if (shared) {
    return result(
      "blocked",
      "Shared release",
      "Conflicting ownership. Preserve all bytes until the operator reconciles both claims.",
      "shared-hash",
      "Operator",
    );
  }
  if (activeSwitch(r)) {
    const paused = rules?.installed && (!rules.installed.enabled ||
      !rules.installed.titles.includes(r.key ?? ""));
    return result(
      "switching",
      "Changing release · " + sw!.phase,
      (paused
        ? "New switches are disabled for this title. The saved attempt can still finish. "
        : "") +
        "Check both hashes before resuming the saved attempt. Keep the original partial. " +
        trigger,
      "switch-journal",
    );
  }
  if (r.hold === "ambiguous-episode-coverage") {
    return result(
      "blocked",
      "Release covers multiple episodes",
      "Keep all files. An operator must check which episodes share this release. No automatic discard. A new downloader check must confirm detachment before retry.",
      r.hold,
      "Operator",
    );
  }
  if (r.hold) {
    const label = r.hold === "release-replacement-pending"
      ? "Replacement pending"
      : "Episode identity mismatch";
    return result(
      "blocked",
      label,
      "Keep this release on hold. Only the guarded rejection process can detach it. A fresh downloader check must confirm the old hash is absent before retry. " +
        trigger,
      r.hold,
    );
  }
  if (
    t?.state === "paused" && r.hash && !t.recovery && !r.reported &&
    canResumeTransfer(r.state, !!t.seed)
  ) {
    actions.push({ action: t.seed ? "reseed" : "resume", disabled });
  }
  const retryable = r.state === "failed" && attemptsRemaining != null && attemptsRemaining > 0;
  if (
    search && (r.state === "wanted" || retryable) &&
    ["provider-error", "authentication-error", "no-match", "no-releases"].includes(
      search.outcome ?? "",
    )
  ) {
    actions.push({
      action: "retry",
      disabled: stale ? "Refresh search evidence first." : undefined,
    });
  }
  if (rules?.storage === "unconfirmed" && r.delivered) {
    return result(
      "blocked",
      "Volume unavailable",
      "The receipt is retained. Confirm the enrolled volume before checking this file.",
      "volume",
      "Operator",
    );
  }
  if (removal) {
    return removal.status === "running"
      ? result(
        "blocked",
        "Removal in progress",
        "Wait for the archive worker to confirm this exact receipt. History is retained.",
        "removing",
      )
      : result(
        "blocked",
        "Removal needs review",
        "The approved batch changed. Check this copy against its receipt before making another selection. No automatic removal or replacement.",
        "removal-review",
        "Owner",
      );
  }
  if (check && check.state !== "present") {
    const state = check.state;
    return result(
      "blocked",
      state === "absent"
        ? "Missing at last check"
        : state === "changed"
        ? "File evidence changed"
        : state === "pending"
        ? "File check pending"
        : "Storage unconfirmed",
      state === "absent"
        ? "The last check found none of this receipt’s files. Recheck before requesting exactly this copy. Other titles stay unchanged."
        : state === "pending"
        ? "Wait for delivery and cleanup to finish, then check this receipt again. " + trigger
        : "Check storage and compare the retained receipt. No automatic request or overwrite.",
      state,
      state === "absent" ? "Owner" : state === "pending" ? "Swamp" : "Operator",
    );
  }
  if (r.reported && r.delivered && r.cleaned && r.state === "transferred") {
    return result(
      "blocked",
      "Wrong release reported",
      rules?.local
        ? "The file stays in place. Export it first, then review the exact files under Manage. Confirming removal keeps the receipt and reopens the request with this release excluded."
        : "The file stays in place. Ask the operator to review the reported copy before resuming the request.",
      "awaiting-archive",
      rules?.local ? "Owner" : "Operator",
    );
  }
  if (r.delivered && !r.verified && ["transferred", "cleanup-pending"].includes(r.state ?? "")) {
    return result(
      "blocked",
      "Delivery needs confirmation",
      "The timestamp alone cannot verify a file. Check the destination, recorded digest and any rejection before resuming.",
      "unverified-delivery",
      "Operator",
    );
  }
  if (possession === "verified") {
    return result(
      "held",
      t?.seed ? "On disk · seeding" : "Verified on disk",
      check?.state === "present"
        ? "Files matched the recorded manifest at the last check."
        : r.cleaned
        ? "Last verified at delivery."
        : "Staging cleanup pending. " + trigger,
    );
  }
  if (r.replacementRequest && r.hash) {
    actions.push({
      action: "replace",
      disabled: stale ? "Refresh the exact movie release first." : undefined,
    });
  }
  if (t?.recovery) {
    return result(
      "recovery",
      t.recovery === "isolated" ? "Recovery needs review" : "Recovering transfer",
      "Reconfirm storage, VPN and ownership. " + trigger,
      t.recoveryBlock ?? t.recovery,
      t.recovery === "isolated" ? "Operator" : "Swamp",
    );
  }
  if (retryable && search?.outcome === "authentication-error") return signIn();
  if (retryable) {
    return result(
      "retry",
      "Release attempt failed",
      "The catalog allows another search within the remaining attempts and source limits. " +
        trigger,
      search?.outcome ?? "failed",
    );
  }
  if (r.state === "failed" && attemptsRemaining === 0) {
    return result(
      "blocked",
      "Release attempt limit reached",
      "Review the last release and its rejection history. No automatic attempts remain.",
      "attempt-limit",
      "Operator",
    );
  }
  if (
    r.state === "missing" || r.state === "blocked" || r.state === "failed" ||
    r.state === "ignored"
  ) {
    return result(
      "blocked",
      "Needs inspection",
      r.reason || "Check the provider and last receipt before retrying. No automatic removal.",
      r.state,
      "Operator",
    );
  }
  if (
    t?.seed || ["seeding", "seed-stopped", "transfer-ready"].includes(r.state ?? "") ||
    t?.state === "completed"
  ) {
    return result(
      "verifying",
      "Awaiting verification",
      "Check paths, sizes and hashes before committing the receipt. " + trigger,
      "receipt-pending",
    );
  }
  if (t?.state === "queued") {
    return result(
      "queued",
      "Waiting for a slot",
      "A downloader slot must open.",
      "queue",
      "Torlink",
    );
  }
  if (t?.state === "paused") {
    return result(
      "paused",
      "Paused",
      "Review why the downloader paused before resuming.",
      "paused",
      "Owner",
    );
  }
  if (r.hash && r.state === "downloading") actions.push({ action: "recheck", disabled });
  if (t && stale) {
    return result(
      "unknown",
      "Last known transfer",
      "Refresh both readings before diagnosing a stall. Keep partial data.",
      "telemetry",
    );
  }
  if (t && h && !fresh) {
    return result(
      "baseline",
      "New sample needed",
      "The observation is outside the comparison window or policy is unknown. Preserve partial bytes. " +
        trigger,
      "sample-gap",
    );
  }
  if (t && h?.networkReady === false) {
    return result(
      "blocked",
      "Protected connection unconfirmed",
      "Wait for a fresh VPN and interface check. No switch is authorized.",
      "network",
      "Operator",
    );
  }
  if (
    t && h &&
    (!h.session || h.session !== t.session || measuredAt != null && measuredAt < h.observedAt)
  ) {
    return result(
      "baseline",
      "New sample needed",
      "The readings do not share a confirmed downloader session and time order. Wait for a new baseline and a comparable reading. Keep the existing bytes. " +
        trigger,
      "sample-session",
    );
  }
  if (t && h?.bytes != null && t.bytes != null && t.bytes !== h.bytes) {
    return t.bytes > h.bytes
      ? result(
        "moving",
        "Bytes increased",
        "The latest byte count exceeds the saved sample. Recheck health at reconciliation.",
        null,
        "Torlink",
      )
      : result(
        "baseline",
        "Counter reset",
        "Wait for comparable samples.",
        "counter-reset",
        "Torlink",
      );
  }
  if (t && h?.decision === "stall" && (t.bytes ?? h.bytes ?? 0) > 0) {
    const blocked = disabled ??
      (!rules?.configured.enabled
        ? "Switching is disabled."
        : !rules.configured.titles.includes(r.key ?? "")
        ? "This title is outside the switch list."
        : !rules.nativeReady || !rules.installed?.enabled ||
            !rules.installed.titles.includes(r.key ?? "")
        ? "Installed policy or native prerequisites do not match."
        : !r.hash || !h.alternateSearch || t.bytes == null || h.bytes == null
        ? "Fresh authorization for this hash is required."
        : attemptsRemaining != null && attemptsRemaining <= 1
        ? "Attempt limit reached."
        : null);
    actions.push({
      action: "switch",
      disabled: blocked || "Only the guarded media workflow can switch.",
    });
    return result(
      "waiting",
      "Waiting for peers",
      "Partial bytes are protected. " + (blocked
        ? blocked + " An operator can review switching.titles for " + r.key + "."
        : "Check the exact hash, fresh VPN sample, free staging space and ranked alternate before switching.") +
        " " + trigger,
      blocked ? "protected-partial" : "alternate-eligible",
    );
  }
  if (t && h?.decision === "metadata-timeout") {
    return result(
      "metadata",
      "Waiting for metadata",
      (emptyAlternate
        ? "Recheck ownership and zero bytes before a guarded alternate search. Any progress stops detachment. "
        : "No detachment. Prior progress, unconfirmed bytes or missing prerequisites protect this release. ") +
        trigger,
      "metadata-timeout",
    );
  }
  if (t && h?.decision === "progress") {
    return result(
      "moving",
      "Measured growth",
      "Continue while peers supply data.",
      null,
      "Torlink",
    );
  }
  if (t) {
    return result(
      "baseline",
      h?.decision === "idle" ? "No recent growth" : "Measuring progress",
      "Wait for comparable byte counts on the same hash and session.",
      "samples",
      "Torlink",
    );
  }
  if (r.state === "downloading") {
    return result(
      "unknown",
      "Awaiting downloader reading",
      "Check the next downloader snapshot. Missing telemetry does not prove a stall.",
      "telemetry",
    );
  }
  if (r.state === "unrequested" && !r.airDate) {
    return result(
      "unrequested",
      "Air date unknown",
      "No accepted target. Wait for an air date or choose another episode.",
      "undated",
      "Metadata provider",
    );
  }
  if (r.airDate && r.airDate > new Date().toISOString().slice(0, 10)) {
    return result("unaired", "Unaired", "Wait for a confirmed air date.", "air-date");
  }
  if (search?.outcome === "authentication-error") return signIn();
  function signIn() {
    return result(
      "blocked",
      "Source sign-in required",
      "An operator must restore provider credentials. " + trigger,
      "authentication-error",
      "Operator",
    );
  }
  if (search?.outcome === "provider-error") {
    return result(
      "retry",
      "Source unavailable",
      "Wait for the source probe and retry window. Other sources may continue. " + trigger,
      "provider-error",
    );
  }
  if (search?.outcome === "no-match" || search?.outcome === "no-releases") {
    return result(
      "wanted",
      "No eligible release",
      (r.reason || "Search again when the cooldown ends.") + " " + trigger,
      search.outcome,
    );
  }
  if (r.state === "unrequested") {
    return result(
      "unrequested",
      "Never requested",
      "Choose an episode or a follow to start work.",
      null,
      "Owner",
    );
  }
  return result(
    "wanted",
    r.state === "selected" ? "Release selected" : r.state === "deferred" ? "Deferred" : "Wanted",
    (r.reason || search?.outcome || "Waiting for eligible evidence.") + " " + trigger,
    search?.outcome ?? r.state ?? null,
  );
}

const normalize = (v: string) => v.normalize("NFKC").toLowerCase();
const indexes = new WeakMap<object, z.infer<typeof Catalog>>();
// Snapshots are immutable. Validate a new revision before the service discards its
// last good reading, then share that exact parse between pages and live updates.
export function catalogIndex(source: object) {
  const cached = indexes.get(source);
  if (cached) return cached;
  const parsed = Catalog.parse(source);
  indexes.set(source, parsed);
  return parsed;
}
const byTime = (a: CardRow, b: CardRow) =>
  (b.at ?? "").localeCompare(a.at ?? "") || a.id.localeCompare(b.id);
function makeCard(r: Row, w: WorkRow, t?: Transfer): CardRow {
  return {
    id: r.id,
    key: r.key,
    title: r.title || "Untitled record",
    subtitle: r.episodeTitle ?? r.reason,
    kind: r.seriesKey ? "episode" : r.key?.startsWith("s-") ? "series" : r.key ? "movie" : "record",
    artwork: r.artwork,
    year: r.year,
    airDate: r.airDate,
    label: w.label,
    phase: w.phase,
    at: r.delivered,
    removedAt: r.removedAt,
    bytes: t?.bytes ?? (activeSwitch(r) ? r.releaseSwitch?.bytes : undefined),
    total: t?.total,
    progress: t?.progress,
    speed: t?.speed,
    rank: t?.rank,
    seed: t?.seed,
    seriesKey: r.seriesKey,
    show: r.show,
    season: r.season,
    episode: r.episode,
  };
}

type CatalogData = z.infer<typeof Catalog>;
type LibraryEntry = { row?: Row; card: CardRow; membership: string[]; terms: string };
type ReceiptCard = { row: Row; card: CardRow; receipt: z.infer<typeof Delivery> };
const timelineOrder = (a: ReceiptCard, b: ReceiptCard) => byTime(a.card, b.card);
const words = (c: CardRow, other = "") =>
  normalize([
    c.title,
    c.show,
    c.year,
    c.subtitle,
    c.key,
    c.id,
    c.episode == null
      ? null
      : "S" + String(c.season).padStart(2, "0") + "E" + String(c.episode).padStart(2, "0"),
    other,
  ].join(" "));
const isRepair = (r: Row, w: WorkRow) =>
  [
    "review",
    "retry",
    "waiting",
    "blocked",
    "metadata",
    "switching",
    "recovery",
    "paused",
    "unknown",
  ].includes(w.phase) ||
  w.phase === "wanted" && !!currentSearch(r)?.partial || w.reason === "no-releases" ||
  w.reason === "no-match";
const isWanted = (r: Row, w: WorkRow) =>
  !!r.key && w.possession !== "missing" && w.possession !== "unknown" &&
  ["wanted", "blocked", "unaired", "retry", "recovery", "paused"].includes(w.phase);
const isActive = (w: WorkRow) => ["verifying", "switching", "unknown"].includes(w.phase);
function mailIndex(data: CatalogData, records: Map<string, Row>, rowDecisions: CardRow[]) {
  const origins = new Map(data.messages.filter((m) => m.requestId).map((m) => [m.requestId!, m]));
  for (const m of data.messages) for (const request of m.requests ?? []) origins.set(request, m);
  const waiting = data.messages.filter((m) =>
    m.waiting || m.retryAt || m.dispatch === "pending" || m.dispatch === "started"
  ).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const pending = waiting.slice(0, 10);
  const messagesByRow = new Map<Row, CatalogData["messages"]>();
  for (const message of data.messages) {
    const row = message.subject ? records.get(message.subject) : undefined;
    if (row) {
      const list = messagesByRow.get(row) ?? [];
      list.push(message);
      messagesByRow.set(row, list);
    }
  }
  const decisions: CardRow[] = data.messages.filter((m) =>
    (m.question || m.retryHold) && !m.answeredBy
  ).map((m) => ({
    id: m.id,
    title: (m.retryHold ? "Retry" : "Review") + " · " +
      (records.get(m.subject ?? "")?.title || m.topic || "conversation"),
    subtitle: m.question || "Reply unavailable · open to retry",
    kind: "message",
    message: m.id,
    phase: "decision",
    label: "Answer in Ask",
    at: m.createdAt,
  }));

  return { origins, waiting, pending, messagesByRow, decisions: decisions.concat(rowDecisions) };
}
function receiptTest(data: CatalogData, knownReceipts: Set<string>) {
  const read = new Set([...data.arrivals.seen, ...data.marks]);
  const unreadReceipt = (d: z.infer<typeof Delivery>) =>
    knownReceipts.has(d.id) && !d.reported && !d.removedAt && !d.missingAt && !read.has(d.id) &&
    d.at > (data.arrivals.through ?? "");
  return unreadReceipt;
}
function indexCatalog(data: CatalogData, rules: Rules | null, day: string) {
  // After an uncertain add the downloader may already show the alternate
  // before catalog commit. Join it only at the journal's adding checkpoint.
  const pendingHash = (row: Row) =>
    row.releaseSwitch?.phase === "adding" && row.hash &&
      row.hash.toLowerCase() === row.releaseSwitch.oldHash.toLowerCase()
      ? row.releaseSwitch.newHash.toLowerCase()
      : undefined;
  const claimed = new Map<string, number>();
  const reserved = new Map<string, number>(), submitting = new Set<string>();
  const switchHashes = (r: Row) =>
    activeSwitch(r)
      ? [r.releaseSwitch!.oldHash.toLowerCase(), r.releaseSwitch!.newHash.toLowerCase()]
      : [];
  const records = new Map<string, Row>();
  const groups = new Map<string, Row[]>();
  const intents = new Map<string, IntentRow[]>();
  const rowDecisions: CardRow[] = [];
  const knownReceipts = new Set(data.receipts);
  const unreadReceipt = receiptTest(data, knownReceipts);
  const absentAt = (r: Row, at: string) =>
    r.copyCheck?.verifiedAt === at && r.copyCheck.state === "absent"
      ? r.copyCheck.checkedAt
      : undefined;
  const series = new Map<string, Row>(
    data.shows.map((s) => [s.key, { ...s, title: s.name, id: "series:" + s.id }]),
  );
  for (const r of data.closed) records.set(r.id, r);
  for (const r of [...data.rows, ...data.coverage]) {
    records.set(r.id, r);
    if (r.key) records.set(r.key, r);
    if (r.hash && !r.archived) {
      const id = r.hash.toLowerCase();
      claimed.set(id, (claimed.get(id) ?? 0) + 1);
      const pending = pendingHash(r);
      if (pending) submitting.add(pending);
      for (const hash of switchHashes(r)) {
        if (hash !== id) reserved.set(hash, (reserved.get(hash) ?? 0) + 1);
      }
    }
    if (r.seriesKey) {
      const members = groups.get(r.seriesKey) ?? [];
      members.push(r);
      groups.set(r.seriesKey, members);
      if (!series.has(r.seriesKey)) {
        series.set(r.seriesKey, {
          id: "series:" + (r.showId ?? r.seriesKey),
          key: r.seriesKey,
          title: r.show,
          providerName: r.providerName,
          artwork: r.seriesArtwork,
          follows: r.follows,
        });
      }
    }
  }
  for (const [k, s] of series) {
    records.set(k, s);
    records.set(s.id, s);
  }
  for (const i of data.intents) {
    for (const k of new Set([...(i.targets ?? []), ...(i.series ? ["s-" + i.series] : [])])) {
      const list = intents.get(k) ?? [];
      list.push(i);
      intents.set(k, list);
    }
  }
  const shared = (hash: string) => (claimed.get(hash) ?? 0) + (reserved.get(hash) ?? 0) > 1;

  const byHash = new Map<string, Row[]>();
  const ordinal = new Map<Row, number>();
  const sharedRelease = (r: Row) =>
    shared(r.hash?.toLowerCase() ?? "") || switchHashes(r).some(shared);
  const addHash = (id: string | undefined, r: Row) => {
    if (!id) return;
    const list = byHash.get(id) ?? [];
    list.push(r);
    byHash.set(id, list);
  };
  const otherNames = (r: Row) => {
    const names = new Set([r.providerName, r.providerEpisodeTitle]);
    for (const subject of [r.key, r.seriesKey]) {
      if (!subject) continue;
      for (const intent of intents.get(subject) ?? []) {
        names.add(intent.title);
        names.add(intent.originalTitle);
      }
    }
    return [...names].filter(Boolean).join(" ");
  };
  const library: LibraryEntry[] = [],
    shelf: Row[] = [],
    deliveries: ReceiptCard[] = [],
    arrivals: ReceiptCard[] = [];
  const repairs: Row[] = [], active: Row[] = [], wanted: Row[] = [];
  const cards = new Map<Row, CardRow>();
  const receiptsByRow = new Map<Row, NonNullable<Row["deliveries"]>>();
  const include = (card: CardRow, membership: string[], row?: Row) => {
    library.push({ card, membership, row, terms: words(card, row ? otherNames(row) : "") });
  };
  let held = 0, titles = 0, missing: CardRow | undefined;
  for (const r of data.rows) {
    ordinal.set(r, ordinal.size);
    if (!r.archived) {
      addHash(r.hash?.toLowerCase(), r);
      addHash(pendingHash(r), r);
    }
    const w = explain(r, undefined, rules, sharedRelease(r));
    const c = makeCard(r, w);
    cards.set(r, c);
    if (w.phase === "decision") rowDecisions.push(c);
    if (isRepair(r, w)) repairs.push(r);
    if (isActive(w)) active.push(r);
    if (isWanted(r, w)) wanted.push(r);
    const onDisk = w.possession === "verified";
    const checkCopy = w.possession === "missing" || w.possession === "unknown";
    if (onDisk) held++;
    if (!missing && r.key && r.archived) missing = c;
    if (r.key) {
      titles++;
      include(c, [
        ...(onDisk ? ["shelf"] : []),
        ...(r.archived ? ["archived"] : []),
        ...(checkCopy ? ["checks"] : []),
        ...(!r.archived && !onDisk && !checkCopy && r.state !== "unrequested" ? ["wanted"] : []),
        ...(r.follows?.length ? ["followed"] : []),
      ], r);
      if (onDisk) shelf.push(r);
    }
    if (r.deliveries?.length) {
      receiptsByRow.set(
        r,
        r.deliveries.toSorted((a, b) => b.at.localeCompare(a.at)),
      );
    }
    for (const d of r.deliveries ?? []) {
      const verified = d.verified || knownReceipts.has(d.id);
      const absent = absentAt(r, d.at);
      const item = {
        row: r,
        receipt: d,
        card: {
          ...c,
          at: d.at,
          removedAt: d.removedAt,
          bytes: d.bytes,
          phase: "receipt",
          label: d.missingAt || absent
            ? "Missing at last check"
            : d.removedAt
            ? "Removed locally"
            : d.reported
            ? "Wrong release reported"
            : verified
            ? "Verified receipt"
            : "Historical delivery",
        },
      };
      deliveries.push(item);
      if (!absent && unreadReceipt(d)) arrivals.push(item);
    }
  }
  deliveries.sort(timelineOrder);
  arrivals.sort(timelineOrder);
  shelf.sort((a, b) => byTime(cards.get(a)!, cards.get(b)!));
  for (const r of data.coverage) {
    include(makeCard(r, explain(r, undefined, rules, sharedRelease(r))), [], r);
  }
  const episodes = new Map<string, ReturnType<typeof seasons>>();
  function seasons(members: Row[]) {
    const sorted = members.toSorted((a, b) =>
      Number(a.season) - Number(b.season) || Number(a.episode) - Number(b.episode)
    );
    const groups = new Map<number, Row[]>();
    for (const e of sorted) {
      if (e.season == null) continue;
      const season = groups.get(e.season) ?? [];
      season.push(e);
      groups.set(e.season, season);
    }
    const details = (rows: Row[]) => ({
      rows,
      held:
        rows.filter((e) => possessionOf(e, rules?.storage === "unconfirmed") === "verified").length,
      missing:
        rows.filter((e) =>
          e.key && (e.archived || !e.delivered) && (!e.airDate || e.airDate <= day)
        ).length,
      unrequested: rows.filter((e) => e.state === "unrequested").length,
      unaired:
        rows.filter((e) => explain(e, undefined, rules, sharedRelease(e)).phase === "unaired")
          .length,
    });
    return {
      all: details(sorted),
      part: new Map([...groups].map(([n, rows]) => [n, details(rows)])),
      numbers: [...groups.keys()].sort((a, b) => a - b),
    };
  }
  const empty = seasons([]);
  for (const r of series.values()) {
    const members = groups.get(r.key!) ?? [];
    const summary = seasons(members);
    episodes.set(r.key!, summary);
    const n = summary.all.held;
    const c = {
      ...makeCard(r, explain(r, undefined, rules)),
      phase: "series",
      label: n + " of " + members.length + " verified" + (r.follows?.length ? " · Following" : ""),
      at: members.reduce((last, e) => (e.delivered ?? "") > last ? e.delivered! : last, "") || null,
    };
    include(c, [
      ...(n ? ["shelf"] : []),
      ...(r.follows?.length ? ["followed"] : []),
      ...(members.some((e) => e.archived) ? ["archived"] : []),
    ], r);
  }
  for (const s of data.saved) {
    include({
      id: s.pick,
      title: s.title,
      year: s.year,
      kind: "movie",
      label: "Saved pick",
      brief: s.brief,
      phase: "saved",
    }, ["saved"]);
  }
  const collator = new Intl.Collator(undefined, { numeric: true });
  const title = (a: LibraryEntry, b: LibraryEntry) => collator.compare(a.card.title, b.card.title);
  const same = (a: LibraryEntry, b: LibraryEntry) => a.card.id.localeCompare(b.card.id);
  const release = (a: CardRow) => a.airDate ?? String(a.year ?? "");
  const orders = {
    title: library.toSorted((a, b) => title(a, b) || same(a, b)),
    "title-desc": library.toSorted((a, b) => -title(a, b) || same(a, b)),
    release: library.toSorted((a, b) =>
      release(b.card).localeCompare(release(a.card)) || title(a, b)
    ),
    delivery: library.sort((a, b) => byTime(a.card, b.card)),
  };
  const counts: Record<string, number> = Object.fromEntries(filters.map((f) => [f, 0]));
  for (const e of library) {
    counts.all++;
    for (const f of e.membership) counts[f]++;
  }
  const closed = data.closed.toSorted((a, b) =>
    (b.observedAt ?? "").localeCompare(a.observedAt ?? "")
  ).map((r) => ({ ...makeCard(r, explain(r, undefined, rules)), at: r.observedAt }));
  const requests: CardRow[] = data.intents.map((i) => ({
    id: i.id,
    request: i.id,
    title: i.title,
    subtitle: i.selection.scope,
    label: i.endReason === "finale"
      ? "Finale covered"
      : i.endedAt
      ? "Stopped"
      : i.targets
      ? i.targets.length + (i.targets.length === 1 ? " target" : " targets")
      : "Awaiting expansion",
    kind: "request",
    phase: "request",
    at: i.acceptedAt,
  })).sort(byTime);

  const decisionsByRow = new Map<Row, CatalogData["decisions"]>();
  const log = new Map<string, CatalogData["decisions"]>();
  for (const decision of data.decisions) {
    const history = log.get(decision.target) ?? [];
    history.push(decision);
    log.set(decision.target, history);
    for (
      const row of new Set([
        records.get(decision.target),
        decision.action === "link" && decision.match
          ? records.get("e-" + decision.match)
          : undefined,
      ])
    ) {
      if (!row) continue;
      const list = decisionsByRow.get(row) ?? [];
      list.push(decision);
      decisionsByRow.set(row, list);
    }
  }
  for (const list of decisionsByRow.values()) {
    list.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  }
  return {
    records,
    claimed,
    submitting,
    pendingHash,
    sharedRelease,
    byHash,
    ordinal,
    knownReceipts,
    rowDecisions,
    ...mailIndex(data, records, rowDecisions),
    intents,
    absentAt,
    unreadReceipt,
    episodes,
    empty,
    receiptsByRow,
    library,
    orders,
    counts,
    cards,
    shelf,
    arrivals,
    deliveries,
    wanted,
    repairs,
    active,
    closed,
    missing,
    titles,
    held,
    requests,
    decisionsByRow,
    log,
  };
}

// Keep mutable controls and tracker state out of the immutable card index. Only
// storage and attempt limits affect the classification of rows without a live
// transfer. Air dates change at UTC midnight even if no writer runs.
type Prepared = ReturnType<typeof indexCatalog>;
const prepared = new WeakMap<CatalogData, { key: string; value: Prepared }>();
// Only the independent inbox, acknowledgement and budget projections can
// share a parsed title index. Construct the new source here so a caller
// cannot smuggle in changed rows behind an already validated parse.
const summary = Catalog.pick({ messages: true, arrivals: true, marks: true });
export function withOwnerSummary<
  T extends { messages: unknown; marks: unknown; arrivals: unknown; remaining: unknown },
>(
  source: T,
  { messages, marks, arrivals: reading, remaining }: Pick<
    T,
    "messages" | "marks" | "arrivals" | "remaining"
  >,
) {
  const next = { ...source, messages, marks, arrivals: reading, remaining };
  const original = catalogIndex(source);
  const data = { ...original, ...summary.parse(next) };
  indexes.set(next, data);
  const cached = prepared.get(original);
  if (cached) {
    const prior = cached.value;
    const unreadReceipt = receiptTest(data, prior.knownReceipts);
    const arrivals = prior.deliveries.filter(({ row, receipt }) => {
      return !prior.absentAt(row, receipt.at) && unreadReceipt(receipt);
    });
    prepared.set(data, {
      key: cached.key,
      value: {
        ...prior,
        ...mailIndex(data, prior.records, prior.rowDecisions),
        arrivals,
        unreadReceipt,
      },
    });
  }
  return next;
}

export function prepareOwnerView(source: object, rules: Rules | null) {
  const data = catalogIndex(source);
  const day = new Date().toISOString().slice(0, 10);
  const key = [day, rules?.storage === "unconfirmed", rules?.movieLimit, rules?.episodeLimit].join(
    "/",
  );
  const cached = prepared.get(data);
  if (cached?.key === key) return cached.value;
  const value = indexCatalog(data, rules, day);
  prepared.set(data, { key, value });
  return value;
}

export function ownerView(
  source: object,
  downloads: unknown,
  rules: Rules | null,
  catalog: Reading,
  live: Reading,
  input: unknown,
  canOperate = true,
  commands: Operation[] = [],
) {
  const q = OwnerQuery.parse(input);
  const data = catalogIndex(source);
  const torrents = ObservedTransfer.array().parse(downloads);
  const hashes = new Map(torrents.map((t) => [t.id.toLowerCase(), t]));

  const index = prepareOwnerView(source, rules);
  const {
    claimed,
    submitting,
    pendingHash,
    sharedRelease,
    origins,
    intents,
    absentAt,
    unreadReceipt,
    decisions,
    missing,
    held,
    waiting,
    pending,
  } = index;
  const unclaimed = (t: Transfer) =>
    !claimed.has(t.id.toLowerCase()) && !submitting.has(t.id.toLowerCase());
  const newcomers = new Map<string, Row>();
  for (const t of torrents) {
    if (unclaimed(t)) {
      newcomers.set(t.id, { id: t.id, title: t.title, hash: t.id, state: t.state });
    }
  }
  const links = (r: Row) =>
    (intents.get(r.key ?? r.id) ?? []).slice((q.intentPage - 1) * 40, q.intentPage * 40).map((
      { targets, ...i },
    ) => ({ ...i, total: targets?.length ?? null, origin: origins.get(i.id) }));
  const transfer = (r: Row) =>
    r.hash && !r.archived
      ? hashes.get(r.hash.toLowerCase()) ?? hashes.get(pendingHash(r) ?? "")
      : undefined;
  const work = (r: Row) => {
    const status = explain(
      r,
      transfer(r),
      rules,
      sharedRelease(r),
      live.stale || catalog.stale || !!rules?.stale,
      live.observed,
    );
    if (!canOperate) {
      for (const action of status.actions) {
        action.disabled = "Requires the library owner or operator.";
      }
    }
    return status;
  };

  const changed = new Map<Row, WorkRow>();
  const dynamic = new Map<Row, CardRow>();
  const extras = new Map<Row, number>();
  const refresh = (r: Row) => {
    if (changed.has(r)) return;
    const w = work(r);
    changed.set(r, w);
    dynamic.set(r, makeCard(r, w, transfer(r)));
  };
  for (const t of torrents) for (const r of index.byHash.get(t.id.toLowerCase()) ?? []) refresh(r);
  for (const r of newcomers.values()) {
    extras.set(r, index.ordinal.size + extras.size);
    refresh(r);
  }
  const card = (r: Row) =>
    dynamic.get(r) ?? index.cards.get(r) ?? makeCard(r, work(r), transfer(r));
  const position = (r: Row) => index.ordinal.get(r) ?? extras.get(r)!;
  function merge(base: Row[], predicate: (r: Row, w: WorkRow) => boolean, max = Infinity) {
    const rows: Row[] = [];
    for (const r of base) {
      if (!changed.has(r)) rows.push(r);
      if (rows.length >= max) break;
    }
    for (const [r, w] of changed) if (predicate(r, w)) rows.push(r);
    return rows.sort((a, b) => position(a) - position(b)).slice(0, max).map(card);
  }
  const active = merge(index.active, (r, w) => !!transfer(r) || isActive(w));
  const paintReceipt = (entry: ReceiptCard) => {
    const now = dynamic.get(entry.row);
    if (!now) return entry.card;
    const { at, removedAt, bytes, phase, label } = entry.card;
    return { ...now, at, removedAt, bytes, phase, label };
  };
  const needle = normalize(q.q);
  const matches = (c: CardRow) => !needle || words(c).includes(needle);
  const counts: Record<string, number> = Object.fromEntries(filters.map((f) => [f, 0]));
  let list: CardRow[] = [], total = 0, page = 1;
  if (q.view === "library") {
    const all = !needle && q.kind === "all";
    const sorted = index.orders[q.sort];
    const entries: LibraryEntry[] = [];
    if (all) Object.assign(counts, index.counts);
    // One bounded scan for unseen terms. Never rebuild aliases, sort or classify on this path.
    const offset = (q.page - 1) * 30;
    for (const e of sorted) {
      if (!all) {
        if (q.kind !== "all" && q.kind !== e.card.kind || needle && !e.terms.includes(needle)) {
          continue;
        }
        counts.all++;
        for (const f of e.membership) counts[f]++;
      }
      if (q.filter !== "all" && !e.membership.includes(q.filter)) continue;
      if (total >= offset && entries.length < 30) entries.push(e);
      total++;
      if (all && entries.length === 30) {
        total = counts[q.filter];
        break;
      }
    }
    page = Math.min(q.page, Math.max(1, Math.ceil(total / 30)));
    if (page !== q.page && total) {
      for (let i = sorted.length - 1; entries.length < total - (page - 1) * 30 && i >= 0; i--) {
        const e = sorted[i];
        if (
          q.kind !== "all" && q.kind !== e.card.kind || needle && !e.terms.includes(needle) ||
          q.filter !== "all" && !e.membership.includes(q.filter)
        ) continue;
        entries.unshift(e);
      }
    }
    list = entries.map((e) => e.row ? dynamic.get(e.row) ?? e.card : e.card);
  } else {
    if (q.view === "today") {
      const progressing = active.filter((c) => c.phase !== "held");
      const wanted = merge(index.wanted, isWanted, 8);
      list = [
        ...progressing,
        ...wanted.filter((c) => !active.some((a) => a.id === c.id)),
        ...(!progressing.length && !wanted.length ? index.shelf.slice(0, 6).map(card) : []),
      ].slice(0, 6);
    } else if (q.view === "deliveries") {
      const filtered = needle ? index.deliveries.filter((e) => matches(e.card)) : index.deliveries;
      total = filtered.length;
      page = Math.min(q.page, Math.max(1, Math.ceil(total / 30)));
      list = filtered.slice((page - 1) * 30, page * 30).map(paintReceipt);
    } else {
      list = (q.view === "decisions"
        ? decisions
        : q.view === "repairs"
        ? [...merge(index.repairs, isRepair), ...index.closed]
        : q.view === "requests"
        ? index.requests
        : q.view === "transfers"
        ? active.filter((c) =>
          q.stage === "all" || (q.stage === "finishing"
            ? c.phase === "verifying"
            : q.stage === "seeding"
            ? c.seed
            : q.stage === "queued"
            ? c.phase === "queued"
            : !c.seed && c.phase !== "queued")
        )
        : []).filter(matches);
    }
    if (q.view !== "deliveries") {
      total = list.length;
      page = Math.min(q.page, Math.max(1, Math.ceil(total / 30)));
      list = list.slice((page - 1) * 30, page * 30);
    }
  }
  const selected = q.item ? newcomers.get(q.item) ?? index.records.get(q.item) : undefined;
  let detail = null;
  if (selected) {
    const r = selected;
    const members = index.episodes.get(r.seriesKey ?? r.key ?? "") ?? index.empty;
    const selectedSeason = q.season === undefined
      ? members.all
      : members.part.get(q.season) ?? index.empty.all;
    const { rows: episodes, held, missing, unrequested } = selectedSeason;
    const start = (q.detailPage - 1) * 40;
    let unaired = selectedSeason.unaired;
    for (const [row, w] of changed) {
      if (
        !row.seriesKey || row.seriesKey !== (r.seriesKey ?? r.key) ||
        q.season !== undefined && row.season !== q.season
      ) continue;
      unaired += Number(w.phase === "unaired") - Number(index.cards.get(row)?.phase === "unaired");
    }
    const coverage = {
      allHeld: members.all.held,
      held,
      missing,
      allMissing: members.all.missing,
      unrequested,
      unaired,
    };
    const status = work(r);
    controls(r, status, coverage, rules, canOperate, catalog);
    const receipts = index.receiptsByRow.get(r) ?? [];
    // A bookmark or stats link can name a receipt outside the visible history page.
    const pinned = q.receipt === "latest"
      ? receipts[0]
      : q.receipt
      ? receipts.find((d) => d.at === q.receipt)
      : undefined;
    const receipt = (d: z.infer<typeof Delivery>) => {
      const missingAt = d.missingAt ?? absentAt(r, d.at);
      return { ...d, missingAt, unread: !missingAt && unreadReceipt(d) };
    };
    const candidateCount = r.candidates?.length ?? r.details?.length ?? 0;
    const evidencePage = <T>(values: T[] | undefined) =>
      values?.slice((q.candidatePage - 1) * 40, q.candidatePage * 40);
    const decisions = index.decisionsByRow.get(r) ?? [];
    const related = intents.get(r.key ?? r.id) ?? [];
    detail = {
      ...timeline(r, related, origins, decisions, commands, q.timelinePage, q.timelineOrder),
      candidateCount,
      intentCount: related.length,
      decisions: decisions.slice(-20),
      row: {
        ...r,
        artworkRevision: r.key ? data.pins[r.key] ?? null : undefined,
        deliveries: undefined,
        removals: r.removals?.slice(0, 12),
        candidates: evidencePage(r.candidates),
        details: evidencePage(r.details),
        rejections: r.rejections?.slice(-20),
        identityLinks: r.identityLinks?.slice(0, 20),
        follows: r.follows?.slice(0, 40),
      },
      work: status,
      transfer: transfer(r) ?? null,
      intents: links(r),
      messages: index.messagesByRow.get(r)?.slice(-20) ?? [],
      episodes: episodes.slice(start, start + 40).map((e) => card(e)),
      episodeCount: episodes.length,
      held: coverage.held,
      coverage,
      seasons: members.numbers,
      selectedReceipt: pinned && receipt(pinned),
      receipts: receipts.slice(start, start + 40).map(receipt),
      receiptCount: receipts.length,
    };
  }
  return OwnerView.parse({
    version: 1,
    pendingCount: waiting.length,
    catalog,
    live,
    rules,
    summary: {
      decisions: decisions.length,
      waiting: active.filter((c) => c.phase === "waiting").length,
      moving: active.filter((c) => c.phase === "moving").length,
      verifying: active.filter((c) => c.phase === "verifying").length,
      transfers: active.length,
      unread: index.arrivals.length,
      titles: index.titles,
      held,
    },
    missing,
    decisions: decisions.slice(0, 3),
    arrivals: q.view === "today" ? index.arrivals.slice(0, 8).map(paintReceipt) : [],
    briefs: q.view === "today" ? upcomingBriefs(data.briefs) : [],
    items: list,
    counts,
    total,
    page,
    detail,
    incidents: q.view === "automation" || q.view === "repairs"
      ? data.incidents.slice(0, 30).map(incidentReading)
      : [],
    log: q.item
      ? index.log.get(q.item)?.slice(-20) ?? []
      : q.view === "repairs"
      ? data.decisions.slice(-50)
      : [],
    pending,
  });
}
