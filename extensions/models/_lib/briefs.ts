import { verifiedDelivery } from "./requests.ts";
import { createHash } from "node:crypto";
import { z } from "npm:zod@4.5.1";
import { MovieIdentityFields } from "./catalog_identity.ts";

const Tags = z.array(z.string().trim().min(1).max(60)).max(12);
export const PublicLink = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
}, "A public HTTPS source is required");
// Legacy records can contain private hosts, credentials in queries or signed links.
// Never fetch a citation. Only a dedicated provider adapter may authorize a network target.
export function publicCitation(value?: string) {
  if (!value || value.length > 4096 || !PublicLink.safeParse(value).success) return;
  const url = new URL(value);
  const host = url.hostname;
  if (
    url.port || !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(host) ||
    /\.(?:local|internal|localhost|lan|home|arpa|onion)$/.test(host)
  ) return;
  return url.origin + url.pathname;
}
export const BriefSettings = z.strictObject({
  text: z.string().trim().min(1).max(4000),
  cadence: z.enum(["once", "friday"]).default("once"),
  timezone: z.string().max(100).refine((value) => {
    try {
      if (!/^[A-Za-z][A-Za-z0-9_+./-]*$/.test(value)) return false;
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
  // Writer-only provenance. Excluded from SaveBrief and all client settings.
  useTaste: z.boolean().optional(),
  curator: z.strictObject({ tasteRevision: z.int().nonnegative(), useTaste: z.boolean() })
    .optional(),
  actor: z.enum(["board", "terminal-owner", "operator"]).optional(),
  command: z.uuid().optional(),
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
  tasteRevision: z.int().nonnegative().optional(),
  queuedBy: z.enum(["board", "terminal-owner", "operator", "schedule"]).optional(),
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
  actor: z.enum(["board", "terminal-owner", "operator", "automation"]).optional(),
  brief: Brief.shape.id,
  run: BriefRun.shape.id,
  pick: Pick.shape.id,
  revision: z.number().int().positive(),
  decision: BriefDecision.shape.decision,
  changedAt: z.iso.datetime(),
  requestId: z.string().optional(),
  shared: z.boolean().optional(),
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

// Alias matches are conservative. A conflicting year or provider ID can
// identify an existing claim, but can never authorize an acquisition.
export function sameMovie(a: Pick | Sighting, b: Holding) {
  return Boolean(
    (a.imdbId && b.imdbId === a.imdbId) ||
      (a.tmdbId && b.tmdbId === a.tmdbId) ||
      (a.localId && b.localId === a.localId) ||
      (b.year === a.year &&
        [b.title, b.originalTitle].some((t) =>
          typeof t === "string" && canonical(t) === canonical(a.title)
        )),
  );
}
export function contradicts(a: Pick | Sighting, b: Holding) {
  return Boolean(
    b.year && a.year !== b.year ||
      (a.tmdbId && b.tmdbId && a.tmdbId !== b.tmdbId) ||
      (a.imdbId && b.imdbId && a.imdbId !== b.imdbId) ||
      (a.localId && b.localId && a.localId !== b.localId),
  );
}
function movieKeys(s: Sighting) {
  return [
    pickIdentity(s),
    ...s.imdbId ? ["imdb:" + s.imdbId] : [],
    ...s.tmdbId ? ["tmdb:" + s.tmdbId] : [],
    ...s.localId ? ["local:" + s.localId] : [],
  ];
}

export function rank(
  sightings: Sighting[],
  holdings: Holding[],
  settings: Settings,
  day: string,
  previous: Pick[] = [],
): Pick[] {
  // Merge a connected set of aliases before scoring. Conflicting IDs remain in
  // the same group so that no representation can bypass the identity check.
  const groups = new Map<string, Sighting[]>();
  const aliases = new Map<string, string>();
  // Reuse the first published ID in this brief. Import no old claims or dates.
  // If current evidence joins previously distinct IDs, keep it for review only.
  const published = new Map<string, Pick>();
  for (const old of previous) {
    for (const key of movieKeys(old)) if (!published.has(key)) published.set(key, old);
  }
  for (const sighting of sightings) {
    const keys = movieKeys(sighting);
    const priorIds = keys.flatMap((key) => published.get(key)?.id ?? []);
    keys.push(...priorIds);
    const id = priorIds[0] ?? pickIdentity(sighting);
    const prior = new Set(keys.map((k) => aliases.get(k)).filter((v): v is string => !!v));
    const first = prior.values().next().value ?? id;
    const group = groups.get(first) ?? [];
    for (const other of prior) {
      if (other !== first) {
        group.push(...groups.get(other) ?? []);
        groups.delete(other);
        for (const [k, v] of aliases) if (v === other) aliases.set(k, first);
      }
    }
    group.push(sighting);
    groups.set(first, group);
    for (const k of keys) aliases.set(k, first);
  }
  return [...groups.entries()].map(([id, sources]) => {
    const s = {
      ...sources[0],
      imdbId: sources.find((r) => r.imdbId)?.imdbId,
      tmdbId: sources.find((r) => r.tmdbId)?.tmdbId,
    };
    const verified = (claim: Sighting["evidence"][number]["claims"][number]) =>
      sources.filter((row) => row.evidence.some((source) => source.claims.includes(claim)));
    const matches = holdings.filter((row) => sources.some((r) => sameMovie(r, row)));
    const row = matches.length === 1 ? matches[0] : undefined;
    const prior = new Set(
      sources.flatMap((r) => movieKeys(r).flatMap((k) => published.get(k) ?? [])),
    );
    const conflict = matches.length > 1 || new Set([...prior].map((p) => p.id)).size > 1 ||
      [...sources, ...prior, ...matches].some((item) => contradicts(s, item));
    const local = Boolean(
      !conflict && row && verifiedDelivery(row) && !row.wrongDeliveryHash && !row.archivedAt &&
        !row.missingAt,
    );
    const language = [...new Set(verified("language").map((r) => r.language).filter(Boolean))];
    const runtime = [...new Set(verified("runtime").map((r) => r.minutes).filter(Boolean))];
    const genres = [...new Set(verified("genre").flatMap((r) => r.genres.map(canonical)))];
    const release = verified("home-release").map((r) => r.release).find((r) =>
      r?.region === settings.region && r.date <= day
    );
    const unknowns: string[] = [], matched: string[] = [];
    if (conflict || !verified("identity").length) unknowns.push("Confirm the film identity");
    if (genres.length > 12 || sources.flatMap((item) => item.evidence).length > 16) {
      unknowns.push(
        "More evidence than one pick can display. Check the sources before requesting.",
      );
    }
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
    if (row?.transferredAt && !local && !row.archivedAt && !row.missingAt) {
      unknowns.push("Check the previous delivery evidence before requesting.");
    }
    if (row?.missingAt) {
      unknowns.push(
        "The previous file is unavailable. Review its receipt before requesting a copy.",
      );
    }
    if (row?.archivedAt) {
      unknowns.push("Previously removed. Request a new copy explicitly from the title.");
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
      genres: genres.slice(0, 12),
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

// Convert a Friday wall-clock time without assuming an offset or adding seven UTC days.
export function nextFriday(
  settings: { cadence: Settings["cadence"]; timezone: string },
  now: Date,
  completed?: string,
) {
  if (settings.cadence !== "friday") return null;
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: settings.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const wall = (at: number) => {
    const t = Object.fromEntries(fmt.formatToParts(at).map((p) => [p.type, Number(p.value)]));
    return Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute);
  };
  const local = new Date(wall(+now));
  const day = new Date(
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() + (5 - local.getUTCDay() + 7) % 7,
      10,
    ),
  );
  if (completed === "friday-" + day.toISOString().slice(0, 10)) {
    day.setUTCDate(day.getUTCDate() + 7);
  }
  let utc = +day;
  for (let i = 0; i < 3; i++) utc += +day - wall(utc);
  if (wall(utc) !== +day) throw Error("Unable to resolve local Friday");
  return new Date(utc).toISOString();
}
export function previewBrief(raw: unknown, now = new Date(), completed?: string) {
  const settings = BriefSettings.parse(raw);
  const text = settings.text.toLowerCase();
  const friday = /\b(?:every\s+friday|fridays|weekly\s+(?:on\s+)?friday)\b/.test(text);
  const badTime = [
    ...text.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b|\b(\d{1,2}):(\d{2})\b/g),
  ].some((m) => Number(m[1] ?? m[4]) !== 10 || Number(m[2] ?? m[5] ?? 0) !== 0 || m[3] === "p");
  const unsupportedHour = [...text.matchAll(/\b(?:fridays?|every\s+week)\s+at\s+(\d{1,2})\b/g)]
    .some((m) => Number(m[1]) !== 10);
  const warning = unsupportedHour || badTime ||
      /\b(?:at\s+(?:noon|midnight)|friday\s+(?:evenings?|nights?|afternoons?)|(?:every|each)\s+(?:\d+|two|three)\s+(?:days?|weeks?)|biweekly)\b/
        .test(text) ||
      /\b(daily|hourly|nightly|fortnightly|monthly|weekdays?|weekends?|every\s+(?:other|day|week|month|night|hour)|(?:mondays?|tuesdays?|wednesdays?|thursdays?|saturdays?|sundays?)\b)/
        .test(text) ||
      (/\bweekly\b/.test(text) && !friday) || (settings.cadence !== "friday" && friday)
    ? "Choose once or Friday at 10 am and remove the conflicting schedule from the instruction."
    : null;
  return { version: 1 as const, settings, next: nextFriday(settings, now, completed), warning };
}
