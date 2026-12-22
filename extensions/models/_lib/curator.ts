import { MovieSubject } from "./catalog_identity.ts";
import { Choice } from "./release_choice.ts";
import { z } from "npm:zod@4.5.1";
import { Brief, BriefSettings, canonical, digest, rank, Sighting } from "./briefs.ts";
import { weekStart } from "./release_feed.ts";
import { Guard, payloadHold } from "./reservations.ts";

const units = z.int().nonnegative(), id = MovieSubject;
const stamp = z.string().regex(/^[a-f\d]{64}$/);
const vote = z.enum(["+", "-"]);
const feature = z.strictObject({
  target: id,
  genres: z.string().array().max(12),
  evidence: stamp,
  at: z.iso.datetime(),
  vote,
});
export const Taste = z.strictObject({
  revision: units.default(0),
  votes: feature.array().default([]),
  preferences: BriefSettings.shape.preferences,
  undo: z.strictObject({ target: id, previous: feature.optional() }).optional(),
});
export type Taste = z.infer<typeof Taste>;
export function changeTaste(
  t: Taste,
  seed: z.infer<typeof Sighting>,
  action: "+" | "-" | "undo" | "forget" | "clear",
  at: string,
) {
  const target = id.parse("m-" + seed.tmdbId);
  const old = t.votes.find((v) => v.target === target);
  if (action === "undo" && t.undo?.target !== target) throw Error("Vote changed");
  if (action === old?.vote) return false;
  const next = action === "undo"
    ? t.undo?.previous
    : action === "+" || action === "-"
    ? feature.parse({
      target,
      vote: action,
      at,
      genres: seed.evidence.some((x) => x.claims.includes("genre"))
        ? seed.genres.map(canonical)
        : [],
      evidence: digest([seed]),
    })
    : undefined;
  t.undo = action === "+" || action === "-" ? { target, previous: old } : undefined;
  t.votes = t.votes.filter((x) => x.target !== target);
  if (next) t.votes.push(next);
  if (action === "clear") {
    t.votes = [];
    t.preferences = [];
  }
  t.revision++;
  return true;
}
// rank() performs the alias, holdings and hard evidence checks. Never revive a rejected pick.
export function ranked(picks: ReturnType<typeof rank>, taste: Taste) {
  return picks.map((pick, index) => {
    const genres = pick.genres.map(canonical);
    const matched = [...new Set(taste.preferences.map(canonical))].filter((g) =>
      genres.includes(g)
    );
    const seeds = taste.votes.flatMap((v) => {
      const shared = v.genres.filter((g) => genres.includes(g));
      return shared.length
        ? [{ target: v.target, shared, evidence: v.evidence, points: v.vote === "+" ? 1 : -1 }]
        : [];
    });
    const votes = Math.min(3, Math.max(-3, seeds.reduce((n, v) => n + v.points, 0)));
    const missing = [
      ...pick.unknowns,
      ...genres.length ? [] : ["genre"],
      ...pick.minutes ? [] : ["runtime"],
    ];
    return {
      pick,
      index,
      missing,
      score: pick.eligible
        ? { matched, seeds, votes, total: matched.length + votes, revision: taste.revision }
        : null,
    };
  }).sort((a, b) =>
    Number(b.pick.eligible) - Number(a.pick.eligible) ||
    (b.score?.total ?? 0) - (a.score?.total ?? 0) || a.index - b.index ||
    a.pick.id.localeCompare(b.pick.id)
  );
}

export function wall(now: Date, zone: string) {
  const fields = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "short",
    }).formatToParts(now).map((x) => [x.type, x.value]),
  );
  return {
    date: [fields.year, fields.month, fields.day].join("-"),
    time: fields.hour + ":" + fields.minute,
    zone: fields.timeZoneName,
  };
}
const plus = (date: string, n: number) =>
  new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
export function firstFriday(now: Date, zone: string) {
  const day = wall(now, zone).date;
  return plus(day, (11 - new Date(day).getUTCDay()) % 7 + 1);
}
// One occurrence key per local date. There is no search for missed dates.
export function due(
  now: Date,
  zone: string,
  first: string,
  time: string,
  last?: string,
  end?: string,
  weekday = 5,
) {
  const local = wall(now, zone);
  if (
    local.date >= first && (!last || last < local.date) && (!end || local.date <= end) &&
    local.time >= time && new Date(local.date).getUTCDay() === weekday
  ) return local.date;
}
export const CuratorPolicy = z.strictObject({
  reviews: z.boolean().default(false),
  automatic: z.boolean().default(false),
  guard: Guard.prefault({}),
  common: units.default(20),
  weeklyBytes: units.default(4 * 2 ** 30),
  filmBytes: units.positive().default(4 * 2 ** 30),
  perCall: units.default(0),
  modelMicros: units.default(0),
});
export const Grant = z.strictObject({
  owner: z.literal("terminal"),
  installation: z.uuid(),
  generation: z.uuid(),
  rule: z.uuid(),
  revision: units.positive(),
  settings: BriefSettings,
  first: z.iso.date(),
  end: z.iso.date().optional(),
  time: z.literal("10:00"),
  sources: z.string().array().min(1),
  useTaste: z.boolean(),
  tasteRevision: units,
  seed: id,
  shared: units,
  regional: units,
  weekly: units,
  filmBytes: units.positive(),
  weekBytes: units,
  floor: units,
  modelMicros: units,
  perCall: units,
  conversion: stamp,
  status: z.enum(["suggestions", "held", "automatic", "paused", "revoked"]),
  initial: z.iso.datetime().optional(),
  guard: Guard.optional(),
  configuration: stamp.optional(),
  reviews: stamp.array().optional(),
});
export type Grant = z.infer<typeof Grant>;
export function suggestion(g: Grant, taste: Taste, now: Date) {
  if (g.status !== "held" && g.status !== "suggestions") throw Error("Rule inactive");
  return Brief.parse({
    id: g.rule,
    owner: "installation",
    revision: g.revision,
    changedAt: now.toISOString(),
    paused: false,
    settings: { ...g.settings, acquisition: "suggestions" },
    curator: { useTaste: g.useTaste, tasteRevision: taste.revision },
  });
}
// An owner may explicitly include the first run. It expires in 30 minutes.
// Only the scheduler can produce an automatic occurrence. Manual previews
// and legacy held grants always remain suggestions.
export function occurrence(g: Grant, now: Date) {
  if (g.status === "paused" || g.status === "revoked") return;
  if (
    g.status === "automatic" && g.initial && +now >= Date.parse(g.initial) &&
    +now - Date.parse(g.initial) < 30 * 60_000
  ) return "initial-" + g.rule;
  const date = due(now, g.settings.timezone, g.first, g.time, undefined, g.end);
  if (date) return "friday-" + date;
}
export function scheduled(g: Grant, taste: Taste, now: Date) {
  if (g.status !== "automatic") return suggestion(g, taste, now);
  const brief = suggestion({ ...g, status: "suggestions" }, taste, now);
  return Brief.parse({ ...brief, settings: { ...brief.settings, acquisition: "automatic" } });
}
export function admission(g: Grant, revision: number, now: Date, last?: string) {
  if (g.revision !== revision || g.status !== "held") return "No current authorization";
  if (!due(now, g.settings.timezone, g.first, g.time, last, g.end)) return "No occurrence due";
  // No caller, including a scheduler, can supply a quota assertion.
  return payloadHold({ reservation: g.filmBytes, files: [g.filmBytes] }, true);
}

const Cost = z.strictObject({
  key: z.uuid(),
  week: z.iso.date(),
  maximum: units.positive(),
  actual: units.optional(),
  unknown: z.boolean(),
});
export type Cost = z.infer<typeof Cost>;
export function reserveCost(
  book: Cost[],
  key: string,
  now: Date,
  maximum: number,
  limits: z.infer<typeof CuratorPolicy>,
) {
  if (
    !units.positive().safeParse(maximum).success || maximum > limits.perCall ||
    book.some((c) => c.key === key || c.unknown)
  ) return false;
  const week = weekStart(now);
  let left = limits.modelMicros;
  for (const c of book) {
    if (c.week === week || c.actual === undefined) left -= c.actual ?? c.maximum;
  }
  if (maximum > left) return false;
  book.push(Cost.parse({ key, week, maximum, unknown: false }));
  return true;
}
export function settleCost(book: Cost[], key: string, actual?: number) {
  const c = book.find((c) => c.key === key);
  if (!c || c.actual !== undefined && c.actual !== actual) throw Error("Check prior usage");
  c.unknown = actual === undefined || !units.safeParse(actual).success || actual > c.maximum;
  if (!c.unknown) c.actual = actual;
}

export type PickEvent = {
  target: string;
  at: string;
  source: "digital" | "feed" | "friday" | "named";
};
export type Arrival = { target: string; at: string; current: boolean; removed?: boolean };
export function reconcileWeek(now: Date, zone: string, picks: PickEvent[], deliveries: Arrival[]) {
  const start = weekStart(now),
    reset = plus(start, 7),
    local = weekStart(new Date(wall(now, zone).date));
  const events = picks.filter((x) =>
    Date.parse(x.at) >= Date.parse(start) && Date.parse(x.at) <= +now
  );
  const auto = [...new Set(events.filter((x) => x.source !== "named").map((x) => x.target))];
  const receipts = deliveries.filter((x) =>
    Date.parse(x.at) <= +now && wall(new Date(x.at), zone).date >= local
  );
  const arrived = [
    ...new Set(receipts.filter((x) => x.current && !x.removed).map((x) => x.target)),
  ];
  return {
    start,
    local,
    reset,
    resetLocal: wall(new Date(reset), zone),
    events,
    auto,
    arrived,
    receipts: receipts.length,
    unique: new Set(receipts.map((x) => x.target)).size,
    removed: receipts.filter((x) => x.removed).length,
    both: auto.filter((x) => arrived.includes(x)),
    earlier: arrived.filter((x) => !auto.includes(x)),
    waiting: auto.filter((x) => !arrived.includes(x)),
  };
}
export const Edition = z.strictObject({
  revision: stamp,
  excluded: id.array(),
  titles: id.array().max(20),
  week: z.iso.date(),
});
export function different(
  picks: ReturnType<typeof rank>,
  taste: Taste,
  week: string,
  excluded: string[],
) {
  const omit = new Set(excluded);
  const titles = ranked(picks, taste).flatMap(({ pick: p }) =>
    p.eligible && !p.local && p.tmdbId && !omit.has("m-" + p.tmdbId) ? ["m-" + p.tmdbId] : []
  ).slice(0, 20);
  return Edition.parse({
    week,
    excluded,
    titles,
    revision: digest([week, excluded, titles, taste.revision, picks]),
  });
}
const Batch = z.strictObject({
  owner: z.literal("terminal"),
  installation: z.uuid(),
  generation: z.uuid(),
  revoked: z.boolean().default(false),
  policy: stamp,
  key: z.uuid(),
  edition: stamp,
  titles: id.array().max(20),
  week: z.iso.date(),
  kind: z.enum(["draft", "dated", "extra"]),
  filmBytes: units.positive(),
  used: z.boolean(),
});
export type Batch = z.infer<typeof Batch>;
export function consumeExtra(
  b: Batch,
  current: z.infer<typeof Edition>,
  now: Date,
  remaining: number,
) {
  if (
    b.revoked || b.kind !== "extra" || b.used || b.week !== weekStart(now) ||
    b.edition !== current.revision || b.titles.some((x) => !current.titles.includes(x)) ||
    b.titles.length > Math.floor(remaining / b.filmBytes)
  ) throw Error("Allowance changed");
  b.used = true;
  return b.titles;
}
export const Desk = z.strictObject({
  pending: z.strictObject({
    key: z.uuid(),
    turn: z.uuid(),
    slot: stamp,
    target: id,
    requestId: z.string(),
    choice: Choice,
  }).optional(),
  taste: Taste.prefault({}),
  costs: Cost.array().default([]),
  rules: Grant.array().default([]),
  edition: Edition.optional(),
  batches: Batch.array().default([]),
  reviewed: stamp.array().default([]),
  latest: z.uuid().optional(),
  decisions: z.array(
    z.strictObject({
      key: z.uuid(),
      review: z.uuid(),
      slot: stamp,
      action: z.string(),
      at: z.iso.datetime(),
      requestId: z.string().optional(),
    }),
  ).default([]),
});
export type Desk = z.infer<typeof Desk>;
