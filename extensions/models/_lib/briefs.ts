import { createHash } from "node:crypto";
import { z } from "npm:zod@4.5.1";
import { MovieIdentityFields } from "./catalog_identity.ts";

const Tags = z.array(z.string().trim().min(1).max(60)).max(12);
export const PublicLink = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
}, "A public HTTPS source is required");
export const BriefSettings = z.strictObject({
  text: z.string().trim().min(1).max(4000),
  cadence: z.enum(["once", "friday"]).default("once"),
  timezone: z.string().max(100).refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "Use an IANA time zone").default("UTC"),
  region: z.string().regex(/^[A-Z]{2}$/).default("US"),
  language: z.string().trim().min(2).max(60).optional(),
  maxMinutes: z.number().int().positive().max(600).optional(),
  genres: Tags.default([]),
  preferences: Tags.default([]),
  exclude: Tags.default([]),
  limit: z.number().int().min(1).max(12).default(3),
  acquisition: z.enum(["suggestions", "automatic"]).default("suggestions"),
});
export const Brief = z.object({
  id: z.uuid(),
  owner: z.literal("installation"),
  revision: z.number().int().positive(),
  changedAt: z.iso.datetime(),
  paused: z.boolean(),
  settings: BriefSettings,
});
export const Evidence = z.strictObject({
  url: PublicLink,
  retrievedAt: z.iso.datetime(),
  claims: z.array(z.enum(["identity", "language", "runtime", "genre", "home-release", "artwork"]))
    .min(1).max(6),
});
export const Sighting = z.object({
  ...MovieIdentityFields,
  title: z.string().trim().min(1).max(500),
  year: z.number().int().min(1800).max(2200),
  language: z.string().max(60).optional(),
  minutes: z.number().int().positive().max(600).optional(),
  genres: Tags.default([]),
  release: z.object({ region: z.string().regex(/^[A-Z]{2}$/), date: z.iso.date() }).optional(),
  evidence: z.array(Evidence).min(1).max(16),
});
export const Pick = Sighting.extend({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  subject: z.string().optional(),
  local: z.boolean(),
  eligible: z.boolean(),
  unknowns: z.array(z.string()),
  matched: z.array(z.string()),
});
export const BriefRun = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  brief: Brief,
  occurrence: z.string().max(80),
  createdAt: z.iso.datetime(),
  deadline: z.iso.datetime(),
  state: z.enum(["queued", "complete", "failed"]),
  finishedAt: z.iso.datetime().optional(),
  automaticDone: z.boolean().optional(),
  picks: z.array(Pick).max(48),
  note: z.string().max(500).optional(),
});
export const BriefObservation = z.object({
  id: BriefRun.shape.id,
  sightings: z.array(Sighting).max(100),
  note: z.string().max(500).optional(),
});
export const SaveBrief = z.strictObject({
  id: z.uuid(),
  revision: z.number().int().nonnegative(),
  settings: BriefSettings,
});
export const BriefCommand = z.strictObject({
  id: z.uuid(),
  revision: z.number().int().positive(),
  key: z.uuid(),
});
export const BriefDecision = z.strictObject({
  run: BriefRun.shape.id,
  pick: Pick.shape.id,
  decision: z.enum(["save", "pass", "undo", "useful", "get"]),
  revision: z.number().int().nonnegative().default(0),
});
export const Decision = z.object({
  brief: Brief.shape.id,
  run: BriefRun.shape.id,
  pick: Pick.shape.id,
  revision: z.number().int().positive(),
  decision: BriefDecision.shape.decision,
  changedAt: z.iso.datetime(),
  requestId: z.string().optional(),
  subject: z.string().optional(),
});
export const briefWriteOps = {
  "briefs.save": "saveBrief",
  "briefs.pause": "pauseBrief",
  "briefs.resume": "resumeBrief",
  "briefs.run": "runBrief",
  "briefs.decide": "decideBrief",
} as const;
export const briefReads = ["briefs.list", "briefs.get"] as const;

export const digest = (parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const canonical = (name: string) => name.normalize("NFKC").trim().toLowerCase();
export const pickIdentity = (s: z.infer<typeof Sighting>) =>
  digest(["movie", canonical(s.title), s.year]);
export const decisionName = (brief: string, pick: string) => `decision-${brief}-${pick}`;

export function friday(settings: z.infer<typeof BriefSettings>, now: Date) {
  if (settings.cadence !== "friday") return;
  const fields = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: settings.timezone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "numeric",
      hourCycle: "h23",
    }).formatToParts(now).map(({ type, value }) => [type, value]),
  );
  if (fields.weekday === "Fri" && Number(fields.hour) >= 10) {
    return [fields.year, fields.month, fields.day].join("-");
  }
}

type Sighting = z.infer<typeof Sighting>;
type Pick = z.infer<typeof Pick>;
type Settings = z.infer<typeof BriefSettings>;
type Holding = Record<string, unknown>;

export function rank(
  sightings: Sighting[],
  holdings: Holding[],
  settings: Settings,
  day: string,
): Pick[] {
  const groups = new Map<string, Sighting[]>();
  for (const sighting of sightings) {
    const id = pickIdentity(sighting);
    const group = groups.get(id) ?? [];
    group.push(sighting);
    groups.set(id, group);
  }
  return [...groups.entries()].map(([id, sources]) => {
    const s = sources[0];
    const verified = (claim: Sighting["evidence"][number]["claims"][number]) =>
      sources.filter((row) => row.evidence.some((source) => source.claims.includes(claim)));
    const matches = holdings.filter((row) =>
      (s.imdbId && row.imdbId === s.imdbId) || (s.tmdbId && row.tmdbId === s.tmdbId) ||
      (row.year === s.year && canonical(String(row.title)) === canonical(s.title))
    );
    const row = matches.length === 1 ? matches[0] : undefined;
    const conflict = matches.length > 1 ||
      (row?.imdbId && s.imdbId && row.imdbId !== s.imdbId) ||
      (row?.tmdbId && s.tmdbId && row.tmdbId !== s.tmdbId) ||
      new Set(sources.map((item) => item.imdbId).filter(Boolean)).size > 1 ||
      new Set(sources.map((item) => item.tmdbId).filter(Boolean)).size > 1;
    const local = Boolean(!conflict && row?.transferredAt && !row.archivedAt);
    const language = [...new Set(verified("language").map((r) => r.language).filter(Boolean))];
    const runtime = [...new Set(verified("runtime").map((r) => r.minutes).filter(Boolean))];
    const genres = [...new Set(verified("genre").flatMap((r) => r.genres.map(canonical)))];
    const release = verified("home-release").map((r) => r.release).find((r) =>
      r?.region === settings.region && r.date <= day
    );
    const unknowns: string[] = [], matched: string[] = [];
    if (conflict || !verified("identity").length) unknowns.push("Confirm the film identity");
    if (settings.language) {
      if (language.length === 1 && canonical(language[0]!) === canonical(settings.language)) {
        matched.push(language[0]!);
      } else unknowns.push(`Original language requires evidence for ${settings.language}`);
    }
    if (settings.maxMinutes) {
      if (runtime.length === 1 && runtime[0]! <= settings.maxMinutes) {
        matched.push(runtime[0] + " minutes");
      } else unknowns.push(`Runtime must be ${settings.maxMinutes} minutes or less`);
    }
    for (const genre of settings.genres) {
      if (genres.includes(canonical(genre))) matched.push(genre);
      else unknowns.push(`Genre requires evidence for ${genre}`);
    }
    for (const genre of settings.exclude) {
      if (!genres.length || genres.includes(canonical(genre))) {
        unknowns.push(`Check exclusion for ${genre}`);
      }
    }
    if (local) matched.push("Verified file");
    else if (release) matched.push(`${release.region} home release · ${release.date}`);
    else unknowns.push(`${settings.region} home release requires dated evidence`);
    for (const preference of settings.preferences) {
      if (genres.includes(canonical(preference))) matched.push(preference);
    }
    return Pick.parse({
      ...s,
      id,
      imdbId: s.imdbId ?? row?.imdbId,
      tmdbId: row?.tmdbId ?? s.tmdbId,
      localId: row?.localId,
      catalogId: row?.catalogId,
      subject: row && !conflict ? "m-" + (row.catalogId ?? row.tmdbId) : undefined,
      local,
      eligible: !unknowns.length,
      release,
      genres,
      language: language.length === 1 ? language[0] : undefined,
      minutes: runtime.length === 1 ? runtime[0] : undefined,
      evidence: sources.flatMap((r) => r.evidence).slice(0, 16),
      unknowns,
      matched,
    });
  }).sort((a, b) =>
    Number(b.eligible) - Number(a.eligible) || Number(b.local) - Number(a.local) ||
    b.matched.length - a.matched.length || a.title.localeCompare(b.title) || a.year - b.year
  ).slice(0, 48);
}
