import { z } from "npm:zod@4.5.1";
import { ArchiveItem, VerifiedFile } from "../extensions/models/_lib/archive.ts";
import { movieCatalogId } from "../extensions/models/_lib/catalog_identity.ts";
import type { Message, Reply } from "../extensions/models/_lib/inbox.ts";
import { verifiedDelivery } from "../extensions/models/_lib/requests.ts";

type Answer = Extract<z.infer<typeof Reply>, { kind: "answer" }>;
type Batch = { period: "week" | "rolling"; expected?: number; asOf: string };
type Movie = Record<string, unknown>;
const command = /^(?:please\s+)?(?:archive|arhive|remove)\s+(.+?)[.!]?$/i;
const byDelivery =
  /^(?:all\s+)?(?:the\s+)?(?:(\d+)\s+)?movies(?:\s+(?:(?:we|i)\s+)?(?:downloaded|delivered))?\s+(this week|(?:last|past) (?:7|seven) days)(?:\s*\((\d+)\))?$/i;
const byWeek = /^(?:all\s+)?this week['’]s\s+(?:(\d+)\s+)?movies$/i;
const followup =
  /^(?:please\s+)?(?:prepare(?: them| the (?:movies|batch))? for review(?:\s+(?:and|an)\s+i(?:['’]?ll| will) confirm)?|remove(?: them| the movies)? now|confirm the selected batch)[.!]?$/i;
const dayMs = 86400000;

export function movieArchiveIntent(
  message: z.infer<typeof Message>,
  lookup: (id: string) => z.infer<typeof Message> | undefined,
): Batch | { reply: Answer } | null {
  if (!["board", "operator"].includes(message.actor)) return null;
  let turn: z.infer<typeof Message> | undefined = message;
  const seen = new Set<string>();
  while (turn && turn.actor === message.actor && !seen.has(turn.id)) {
    if (
      turn !== message && turn.reply?.kind === "answer" && turn.reply.removal &&
      "titles" in turn.reply.removal &&
      Date.parse(message.createdAt) - Date.parse(turn.createdAt) < dayMs
    ) return { reply: turn.reply };
    const scope = command.exec(turn.input.text)?.[1];
    const delivery = scope && byDelivery.exec(scope);
    const week = scope && byWeek.exec(scope);
    if (delivery || week) {
      const count = delivery ? delivery[3] ?? delivery[1] : week![1];
      return {
        period: delivery && delivery[2].toLowerCase() !== "this week" ? "rolling" : "week",
        expected: count === undefined ? undefined : Number(count),
        asOf: turn.createdAt,
      };
    }
    if (!followup.test(turn.input.text)) break;
    seen.add(turn.id);
    const previous: string | undefined = turn.input.parent ?? turn.input.previous;
    turn = previous ? lookup(previous) : undefined;
  }
  return null;
}

const VerifiedPreview = z.object({
  previewId: z.uuid().optional(),
  fileCount: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  items: z.array(ArchiveItem),
  files: z.array(VerifiedFile),
});

export async function movieArchiveReview(
  batch: Batch,
  movies: Movie[],
  preview: (ids: number[]) => Promise<unknown>,
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): Promise<Answer> {
  const cutoff = new Date(batch.asOf);
  const calendar = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: timezone,
  });
  const monday = new Date(calendar.format(cutoff) + "T00:00:00Z");
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  const start = monday.toISOString().slice(0, 10);
  const within = (movie: Movie) => {
    if (!verifiedDelivery(movie)) return false;
    const at = new Date(String(movie.transferredAt));
    if (!Number.isFinite(at.valueOf()) || at > cutoff) return false;
    return batch.period === "week" ? calendar.format(at) >= start : +at >= +cutoff - 7 * dayMs;
  };
  const answer = (text: string): Answer => ({ kind: "answer", text });
  const recent = movies.filter(within);
  const local = recent.filter((movie) => !movie.archivedAt);
  const ids = local.map(movieCatalogId);
  const when = batch.period === "week"
    ? "since " + start + " (" + timezone + ")"
    : "in the last 7 days";
  const count = `I found ${ids.length} ${
    ids.length === 1 ? "movie" : "movies"
  } on disk delivered ${when}.`;
  const note = batch.expected !== undefined && batch.expected !== ids.length
    ? ` You mentioned ${batch.expected}. ${count}`
    : "";
  if (!ids.length) return answer(count);
  const result = VerifiedPreview.parse(await preview(ids));
  if (!result.previewId) {
    const unresolved = result.items.filter((item) => item.outcome !== "would-archive")
      .map((item) => item.reason ? item.title + " · " + item.reason : item.title);
    return answer(("The movie batch needs review before removal." + note +
      (unresolved.length ? "\n" + unresolved.join("\n") : "")).slice(0, 2000));
  }
  // A copy can change between selecting by date and collecting file evidence.
  const expected = new Map(local.map((movie, index) => ["m-" + ids[index], movie.transferredAt]));
  const confirmed = new Set(result.items.map((item) => item.key));
  const evidenced = new Set(result.files.map((file) => file.key));
  if (
    expected.size !== local.length || expected.size !== confirmed.size ||
    expected.size !== evidenced.size || result.fileCount !== result.files.length ||
    result.items.some((item) => item.outcome !== "would-archive") ||
    result.files.some((file) => expected.get(file.key) !== file.transferredAt) ||
    [...expected.keys()].some((key) => !confirmed.has(key) || !evidenced.has(key))
  ) return answer("The batch changed while I was verifying it. Ask for a new review.");
  return {
    kind: "answer",
    text:
      `Ready to review ${ids.length} ${ids.length === 1 ? "movie" : "movies"} delivered ${when}.` +
      (batch.expected !== undefined && batch.expected !== ids.length
        ? ` You mentioned ${batch.expected}.`
        : "") +
      " Open Review file removal to see the exact titles and confirm.",
    removal: {
      id: result.previewId,
      files: result.fileCount,
      bytes: result.bytes,
      titles: result.items.map((item) => item.title),
    },
  };
}
