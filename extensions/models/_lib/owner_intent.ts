/** Only exact, positive, owner-authored commands can authorize an inferred request. */
import { z } from "npm:zod@4.5.1";
import { BriefSettings, canonical } from "./briefs.ts";
import { ResolutionSchema, ScopeSchema } from "./requests.ts";

const title = z.string().trim().min(1).max(500);
export const Slot = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("title"),
    title: title.optional(),
    mediaKind: z.enum(["movie", "tv"]),
    year: z.number().int().optional(),
    selection: ScopeSchema.optional(),
  }),
  z.strictObject({ kind: z.literal("brief"), settings: BriefSettings }),
  z.strictObject({
    kind: z.literal("manage"),
    subject: z.string().max(160),
    action: z.enum(["rename", "get-copy", "remove-copy", "stop-follow"]),
  }),
  z.strictObject({
    kind: z.literal("brief-control"),
    id: z.uuid(),
    action: z.enum(["edit", "pause", "resume", "run"]),
  }),
]);
export type Slot = z.infer<typeof Slot>;
// Curators can draft a new instruction. They can't choose automatic
// acquisition, supply an accepted identity or edit an existing instruction.
export const CuratorDraft = z.discriminatedUnion("kind", [
  Slot.options[0].extend({ title, selection: ScopeSchema }),
  Slot.options[1],
]).refine((draft) =>
  draft.kind === "brief"
    ? draft.settings.acquisition === "suggestions"
    : !draft.selection.downloadAgain &&
      (draft.selection.scope === "movie") === (draft.mediaKind === "movie")
);
export const Proposal = z.strictObject({
  resolutionId: z.uuid(),
  tmdbId: z.number().int().positive().optional(),
  localId: z.uuid().optional(),
  selection: ScopeSchema,
  category: z.enum(["tv", "anime"]).default("tv"),
  defer: z.boolean().default(false),
}).refine((p) => Boolean(p.tmdbId) !== Boolean(p.localId), "Choose one candidate");
export const Choice = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("cancel") }),
  z.strictObject({ kind: z.literal("open") }),
  z.strictObject({ kind: z.literal("title"), proposal: Proposal }),
  Slot.options[1],
]);
export const Plan = z.array(z.strictObject({
  proposal: Slot,
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  choice: Choice.optional(),
  command: z.uuid().optional(),
  fingerprint: z.string().optional(),
  result: z.enum(["cancelled", "accepted", "scheduled", "opened"]).optional(),
  requestId: z.string().optional(),
  brief: z.uuid().optional(),
  decidedAt: z.iso.datetime().optional(),
  actor: z.enum(["operator", "board", "terminal", "terminal-owner"]).optional(),
})).min(1).max(8);

export function named(text: string) {
  const m =
    /^(get|download|request|follow)\s+(.+?)(?:\s*\((\d{4})\))?(?:,?\s+(?:s(\d{1,4})e(\d{1,4})|season\s+(\d{1,4})(?:,?\s+episode\s+(\d{1,4}))?))?[.!]?$/i
      .exec(text.trim());
  if (
    !m || m[2].length > 500 || m[4] && Number(m[5]) === 0 || m[7] && Number(m[7]) === 0 ||
    /[?;\n]|\b(?:these|those|them|this one|that one|every|weekly|fridays?|and bring|instead|unless|except|don't|never|not|and then)\b/i
      .test(m[2])
  ) return;
  const season = Number(m[4] ?? m[6]), episode = Number(m[5] ?? m[7]);
  const follow = m[1].toLowerCase() === "follow";
  if (follow && episode) return;
  const selection = ScopeSchema.safeParse(
    episode
      ? { scope: "episode", season, episode }
      : Number.isFinite(season)
      ? { scope: follow ? "through-finale" : "season", season }
      : follow
      ? { scope: "follow" }
      : { scope: "movie" },
  );
  if (!selection.success || m[3] && (+m[3] < 1800 || +m[3] > 2200)) return;
  return {
    title: m[2].trim(),
    year: m[3] ? Number(m[3]) : undefined,
    mediaKind: selection.data.scope === "movie" ? "movie" as const : "tv" as const,
    selection: selection.data,
  };
}
export function authorized(
  actor: string,
  text: string,
  resolution: z.infer<typeof ResolutionSchema>,
  selection: z.infer<typeof ScopeSchema>,
) {
  const intent = named(text);
  const [match] = resolution.candidates;
  return ["operator", "board"].includes(actor) && !!intent && !resolution.local &&
    !resolution.tmdbId && !resolution.imdbId && resolution.candidates.length === 1 &&
    // A curator may not narrow a remake to one year the owner never chose.
    (resolution.year === undefined || resolution.year === intent.year) &&
    intent.mediaKind === resolution.mediaKind && intent.mediaKind === match.mediaKind &&
    canonical(intent.title) === canonical(match.title) &&
    canonical(intent.title) === canonical(resolution.query) &&
    (intent.year === undefined || intent.year === match.year) &&
    JSON.stringify(intent.selection) === JSON.stringify(selection);
}
// These are drafts. No parse, including "find", grants purchase or acquisition authority.
export function drafts(text: string, region: string, timezone: string): Slot[] {
  const clauses = text.trim().split(
    /(?:,\s*|;\s*|\s+and\s+)(?:and\s+)?(?=(?:find|suggest|get|follow|keep up|download|only bother)\b)/i,
  );
  if (clauses.length > 8) return [];
  const slots: Slot[] = [];
  for (const part of clauses) {
    if (/^only bother me about choices/i.test(part)) continue;
    if (/^(?:keep up with|follow) this season\b/i.test(part)) {
      slots.push({ kind: "title", mediaKind: "tv" });
      continue;
    }
    if (
      /\b(?:find|suggest)\b/i.test(part) && /\bevery friday\b/i.test(part) &&
      /\bmyster(?:y|ies)\b/i.test(part)
    ) {
      const limit = /\b(?:find|suggest) (\d{1,2})\b/i.exec(part);
      const minutes = /\bunder (\d{1,3}) minutes/i.exec(part);
      const settings = BriefSettings.safeParse({
        text: part,
        timezone,
        region,
        cadence: "friday",
        genres: ["Mystery"],
        limit: limit ? Number(limit[1]) : 3,
        maxMinutes: minutes ? Number(minutes[1]) - 1 : /\bshort\b/i.test(part) ? 99 : undefined,
      });
      if (!settings.success) return [];
      slots.push({ kind: "brief", settings: settings.data });
      continue;
    }
    const exact = named(part);
    if (!exact || clauses.length === 1) return [];
    slots.push({ kind: "title", ...exact });
  }
  return slots;
}
