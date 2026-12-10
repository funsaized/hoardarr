import { z } from "npm:zod@4.5.1";
import { Subject } from "../extensions/models/_lib/collection.ts";
import { MessageId, type Reply } from "../extensions/models/_lib/inbox.ts";

export const ManageChoice = z.strictObject({
  kind: z.literal("manage"),
  action: z.enum(["rename", "get-copy", "remove-copy", "stop-follow"]),
  scope: z.enum(["selected", "series", "season"]).default("selected"),
  season: z.number().int().nonnegative().optional(),
  name: z.string().trim().min(1).max(200).optional(),
});
export type SelectedSubject = {
  key: string;
  name: string;
  seriesKey?: string;
  seriesName?: string;
  season?: number;
  follows: { id: string; revision: string; scope?: string; season?: number }[];
};
type Frame = { version: 1; op: string; input: Record<string, unknown> };
type Answer = Extract<z.infer<typeof Reply>, { kind: "answer" }>;
const answer = (text: string): Answer => ({ kind: "answer", text });
const question = (text: string) => ({ kind: "question" as const, text, choices: [] });
function copyKey(message: string) {
  const hash = MessageId.parse(message).slice(4);
  // RFC 9562 custom UUID, derived from the stable, actor-scoped message digest.
  const variant = (8 + (parseInt(hash[16], 16) & 3)).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-${variant}${
    hash.slice(17, 20)
  }-${hash.slice(20, 32)}`;
}
/** The owner selected the subject. Inference supplies an action and display text, never IDs or revisions. */
export async function manageSelected(
  message: { id: string; actor: string },
  selected: SelectedSubject | undefined,
  intent: z.infer<typeof ManageChoice>,
  call: (frame: Frame, principal: string) => Promise<unknown>,
): Promise<z.infer<typeof Reply>> {
  if (!["operator", "board"].includes(message.actor)) {
    return answer("The library owner can make this change from the selected title.");
  }
  if (!selected || !Subject.safeParse(selected.key).success) {
    return question("Which title should I change? Open its library record and ask again.");
  }
  let key = selected.key, name = selected.name;
  let season: number | undefined;
  if (intent.scope === "series" || intent.scope === "season" || intent.action === "stop-follow") {
    if (!selected.seriesKey || !Subject.safeParse(selected.seriesKey).success) {
      return question("Which series should I use? Open a series or episode first.");
    }
    key = selected.seriesKey;
    name = selected.seriesName ?? selected.name;
  }
  if (intent.scope === "season") {
    season = intent.season ?? selected.season;
    if (season === undefined) return question("Which season should I use?");
  } else if (intent.season !== undefined) {
    return question("Should this change apply to just that season?");
  }
  const selection = { subject: key, ...(season === undefined ? {} : { season }) };
  const label = season === undefined ? name : `${name}, season ${season}`;
  const op = (method: string, input: Frame["input"]) =>
    call({ version: 1, op: method, input }, message.actor);
  if (intent.action === "rename") {
    if (season !== undefined) {
      return answer("You can rename the series or an individual episode. Which should I rename?");
    }
    if (!intent.name) return question("What display name should this title have?");
    const saved = z.object({ subject: Subject, name: z.string().min(1) }).parse(
      await op("library.rename", { subject: key, previous: name, name: intent.name }),
    );
    if (saved.subject !== key || saved.name !== intent.name) {
      throw Error("Unexpected library rename result");
    }
    return answer(`The library now lists this title as “${saved.name}”.`);
  }
  if (intent.action === "get-copy") {
    const saved = z.object({ id: z.string().min(1), count: z.number().int().positive() }).parse(
      await op("copies.request", { ...selection, key: copyKey(message.id) }),
    );
    return answer(
      `Requested ${saved.count} missing ${saved.count === 1 ? "copy" : "copies"} of ${label}.`,
    );
  }
  if (intent.action === "stop-follow") {
    const matches = selected.follows.filter((rule) =>
      season === undefined || rule.scope === "through-finale" && rule.season === season
    );
    if (matches.length > 1) {
      return question("Open the series and choose the specific follow to end.");
    }
    if (!matches.length) return answer(`The catalog has no active follow for ${label}.`);
    const rule = matches[0];
    const observed = z.object({
      requests: z.array(z.object({ id: z.string(), following: z.boolean() })),
    }).parse(await op("follows.stop", { id: rule.id, revision: rule.revision }));
    if (!observed.requests.some((r) => r.id === rule.id && !r.following)) {
      throw Error("Follow change unconfirmed");
    }
    return answer(`Stopped following ${name}.`);
  }
  const preview = z.object({
    id: z.uuid().nullable(),
    files: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    needsReview: z.boolean(),
  }).parse(await op("copies.preview", selection));
  if (preview.needsReview || !preview.id || !preview.files) {
    return answer(
      preview.needsReview
        ? `The file record for ${label} needs review before removal.`
        : `I found no verified files available to remove for ${label}.`,
    );
  }
  const size = new Intl.NumberFormat("en").format(preview.bytes);
  return {
    kind: "answer",
    text: `Ready to remove ${preview.files} ${
      preview.files === 1 ? "file" : "files"
    } from ${label} (${size} bytes). Review and confirm the removal.`,
    removal: { id: preview.id, files: preview.files, bytes: preview.bytes, subject: key },
  };
}
