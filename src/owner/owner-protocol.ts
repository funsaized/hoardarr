import { Keep, WeeklyReview } from "./lineup.ts";
/** The broker obtains the actor from the peer. No path, role or executable travels in a frame. */
import { z } from "npm:zod@4.5.1";
import { Edition, Pin } from "../../extensions/models/_lib/owner_hunt.ts";
import { PreferenceChange } from "../../extensions/models/_lib/owner_taste.ts";
import { OwnerVerb } from "../../extensions/models/_lib/owner_journal.ts";
import { permittedOperations } from "../library_contract.ts";
import { operationArguments } from "./operations.ts";

export const ownerReads = [
  "capabilities",
  "authority.get",
  "owner.read",
  "transfers.history",
  "automation.get",
  "automation.history",
  "messages.get",
  "messages.list",
  "messages.progress",
  "arrivals.get",
  "files.get",
  "release.saved",
  "release.edition",
  "taste.get",
  "lineups.read",
  "week.read",
  "copies.status",
  "briefs.get",
  "briefs.list",
  "briefs.preview",
  "history.find",
  "cases.get",
  "requests.get",
  "library.find",
  "library.stats",
  "operations.list",
  "operations.status",
  "runs.history",
  "service.feed",
  "service.health",
  "reference.get",
] as const;
const base = { v: z.literal(2), input: z.record(z.string(), z.unknown()).default({}) };
export const ReadFrame = z.strictObject({ ...base, op: z.enum(ownerReads) });
export const EffectFrame = z.strictObject({
  ...base,
  op: OwnerVerb,
  key: z.uuid(),
  installation: z.uuid(),
  generation: z.uuid(),
  revision: z.uuid(),
  recovery: z.strictObject({
    action: z.enum(["retry", "withdraw"]),
    revision: z.uuid(),
  }).optional(),
});
export type EffectFrame = z.infer<typeof EffectFrame>;
export const actor = "terminal-owner";
const v1 = new Set(permittedOperations(actor));
const keyed = new Set([
  "titles.request",
  "messages.put",
  "messages.decide",
  "messages.retry",
  "copies.request",
  "follows.finale",
  "briefs.pause",
  "briefs.resume",
  "briefs.run",
]);
export function effectInput(frame: EffectFrame): Record<string, unknown> {
  const { op, key, input } = frame;
  if (op.startsWith("operations.")) {
    if (
      op === "operations.resolve" && ["pause", "resume", "reseed"].includes(String(input.action)) &&
      !input.control
    ) {
      throw Error("Current transfer required");
    }
    operationArguments(op.slice(11), input);
    return input;
  }
  if (op === "copies.week") return WeeklyReview.parse(input);
  if (op === "lineups.save") return Keep.parse(input);
  if (op === "copies.remove") {
    return z.strictObject({ id: z.uuid(), preview: z.uuid(), exported: z.literal(true) }).parse(
      input,
    );
  }
  if (op === "release.compare" || op === "release.pin") {
    const mask = { key: true, installation: true, generation: true } as const;
    const args = (op === "release.compare" ? Edition.omit(mask) : Pin.omit(mask)).strict().parse(
      input,
    );
    return { ...args, key, installation: frame.installation, generation: frame.generation };
  }
  if (op === "taste.change") return PreferenceChange.parse(input);
  if (!v1.has(op) || Object.hasOwn(input, "key")) throw Error("Unsupported owner operation");
  // Existing grants are preserved. Neither an imported proposal nor free text is authorization.
  const { settings } = op === "messages.decide"
    ? z.object({ settings: z.unknown().optional() }).parse(input.choice)
    : input;
  if (settings != null) {
    z.object({ acquisition: z.literal("suggestions").optional() }).parse(settings);
  }
  if (op === "messages.decide") {
    const choice = z.object({
      proposal: z.object({
        selection: z.object({ downloadAgain: z.never().optional() }),
        defer: z.literal(false).optional(),
      }).optional(),
    }).parse(input.choice);
    if (choice.proposal && "downloadAgain" in choice.proposal.selection) {
      throw Error("Use copy controls");
    }
  }
  if (op === "messages.put" && /^\s*\//.test(String(input.text))) {
    throw Error("Use the dedicated editor");
  }
  if (
    op === "titles.request" &&
    z.object({ downloadAgain: z.never().optional() }).safeParse(input.selection).success === false
  ) throw Error("Use the dedicated copy controls");
  return keyed.has(op) ? { ...input, key } : input;
}

/** Remove connection details and render terminal controls visibly, including embedded bidi overrides. */
export function publicValue(raw: unknown) {
  return JSON.parse(JSON.stringify(raw, (key, value) => {
    if (
      [
        "token",
        "magnet",
        "authorization",
        "providerUrl",
        "apiKey",
        "cookie",
        "headers",
        "stderr",
        "url",
        "telemetrySession",
      ].includes(key)
    ) return undefined;
    if (typeof value !== "string") return value;
    return value.replace(/(?:magnet:\?|(?:https?|ssh|file):\/\/)[^\s]*/gi, "[private locator]")
      .replace(
        /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
        (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
      );
  }));
}
