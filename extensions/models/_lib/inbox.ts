import { CatalogSubject, MovieSubject } from "./catalog_identity.ts";
import { Choice, Plan, Proposal, Slot } from "./owner_intent.ts";
import { digest } from "./briefs.ts";
import { z } from "npm:zod@4.5.1";
import { createHash } from "node:crypto";

// Terminal composition is deliberately outside the v1 executable message queue.
export const Composition = z.strictObject({
  version: z.literal(2),
  text: z.string().min(1).max(4000),
  subjects: z.array(MovieSubject).max(7).refine((a) => new Set(a).size === a.length),
  seed: MovieSubject.optional(),
  query: z.string().max(500),
  filter: z.string().max(500),
  revision: z.int().nonnegative(),
  short: z.boolean(),
  second: z.boolean(),
});
export const MessageId = z.string().regex(/^msg-[a-f0-9]{64}$/);
export const StatsView = z.strictObject({
  range: z.enum(["1h", "24h", "7d"]),
  metric: z.enum(["summary", "bytes", "transfers", "activeMs", "coverage"]),
});
const RemovalReceipt = z.strictObject({
  id: z.uuid(),
  files: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
});
const RemovalPreview = z.union([
  RemovalReceipt.extend({ subject: CatalogSubject }),
  RemovalReceipt.extend({ titles: z.array(z.string().min(1)).min(1) }),
]);
export const Actor = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/);
export const MessageInput = z.strictObject({
  key: z.string().min(1).max(200),
  text: z.string().trim().min(1).max(4000),
  parent: MessageId.optional(),
  previous: MessageId.optional(),
  askAgent: z.literal(true).optional(),
  subject: z.string().min(1).max(160).optional(),
  timezone: z.string().max(100).optional(),
});
export { Proposal } from "./owner_intent.ts";
export const DecideMessage = z.strictObject({
  id: MessageId,
  slot: z.number().int().min(0).max(7),
  key: z.uuid(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  choice: Choice,
});
export const Reply = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("request"), proposal: Proposal }),
  z.strictObject({
    kind: z.literal("question"),
    text: z.string().min(1).max(2000),
    choices: z.array(z.string().min(1).max(200)).max(20),
    options: z.array(z.strictObject({ label: z.string().min(1).max(200), proposal: Proposal })).max(
      20,
    ).optional(),
  }),
  z.strictObject({
    kind: z.literal("answer"),
    text: z.string().min(1).max(2000),
    stats: StatsView.optional(),
    removal: RemovalPreview.optional(),
  }),
]);
export const Claim = z.strictObject({ actor: Actor, token: z.uuid(), until: z.iso.datetime() });
export const RetryMessage = z.strictObject({
  id: MessageId,
  key: z.uuid(),
  revision: z.iso.datetime(),
});
export const maxTurnFailures = 18;
export const maxImmediateAttempts = 8;
export const Message = z.strictObject({
  attention: z.literal("decisions").optional(),
  retryHold: z.iso.datetime().optional(),
  resumed: RetryMessage.extend({ actor: Actor }).optional(),
  dispatchAttempts: z.number().int().nonnegative().optional(),
  id: MessageId,
  actor: Actor,
  input: MessageInput,
  createdAt: z.iso.datetime(),
  claim: Claim.nullable(),
  reply: Reply.nullable(),
  requestId: z.string().nullable(),
  answeredBy: MessageId.nullable(),
  plan: Plan.optional(),
  replyDigest: z.string().optional(),
  retries: z.number().int().nonnegative().optional(),
  retryAt: z.iso.datetime().optional(),
  dispatchAt: z.iso.datetime().optional(),
  nextAttempt: z.iso.datetime().optional(),
  dispatchReason: z.string().max(300).optional(),
  dispatch: z.enum(["pending", "started", "served", "deferred"]).nullable(),
});
export type Message = z.infer<typeof Message>;
export const messageId = (actor: string, key: string) =>
  "msg-" + createHash("sha256").update(JSON.stringify([actor, key])).digest("hex");
export const messageKey = (id: string) => "library-v1/" + MessageId.parse(id);
type Context = {
  readResource(name: string): Promise<Record<string, unknown> | null>;
  readModelData(model: string, spec: string): Promise<{ attributes: Record<string, unknown> }[]>;
  writeResource(
    spec: string,
    name: string,
    value: Record<string, unknown>,
  ): Promise<{ name: string }>;
};
export async function readMessage(ctx: Context, id: string) {
  return Message.parse(await ctx.readResource(MessageId.parse(id)));
}
export async function saveMessage(ctx: Context, m: Message) {
  return { dataHandles: [await ctx.writeResource("message", m.id, Message.parse(m))] };
}
export function withPlan(m: Message, slots: Slot[]): Message {
  return {
    ...m,
    plan: slots.map((proposal, i) => ({ proposal, revision: digest([m.id, i, proposal]) })),
    reply: {
      kind: "question",
      choices: [],
      text: "Each choice is independent. You can finish one and return to the others later.",
    },
  };
}
export async function putMessage(
  ctx: Context,
  actor: string,
  input: z.infer<typeof MessageInput>,
  slots: Slot[] = [],
) {
  if (/^(?:slot|brief|titles|copies)\//.test(input.key)) throw Error("Reserved message key");
  const id = messageId(actor, input.key);
  const saved = await ctx.readResource(id);
  const message: Message = saved ? Message.parse(saved) : {
    id,
    actor,
    input,
    // This preference belongs to the saved instruction.
    attention: ["board", "terminal-owner", "operator"].includes(actor) &&
        /(?:^|,|\band\s+)\s*only bother me about choices you can[’']t make[.!]?$/i.test(input.text)
      ? "decisions"
      : undefined,
    createdAt: new Date().toISOString(),
    claim: null,
    reply: null,
    requestId: null,
    answeredBy: null,
    dispatch: null,
  };
  if (JSON.stringify(message.input) !== JSON.stringify(input)) throw Error("Message key conflict");
  // Preserve the issuer of a pre-upgrade turn when the same owner continues in the terminal.
  const sameOwner = (prior: string) =>
    prior === actor || (actor === "terminal-owner" && prior === "board");
  if (
    input.previous && (input.parent || !sameOwner((await readMessage(ctx, input.previous)).actor))
  ) {
    throw Error("Invalid conversation link");
  }
  const parent = input.parent ? await readMessage(ctx, input.parent) : null;
  if (
    parent &&
    (parent.plan || !sameOwner(parent.actor) || parent.reply?.kind !== "question" ||
      (parent.answeredBy && parent.answeredBy !== id))
  ) throw Error("Question is unavailable or already answered");
  // The durable child is the reservation if execution stopped before linking its parent.
  if (parent && !parent.answeredBy) {
    const children = await ctx.readModelData("requests", "message");
    if (
      children.some((r) => {
        const child = Message.parse(r.attributes);
        return child.input.parent === parent.id && child.id !== id;
      })
    ) throw Error("Question already answered");
  }
  if (!saved && parent && input.text.startsWith("/brief ")) {
    // Never interpret an agent-authored option as a privileged slash command.
    message.reply = {
      kind: "answer",
      text:
        "A clarification cannot change discovery settings. Review the brief in Discover or start a new conversation.",
    };
    slots = [];
  }
  if (!saved && message.attention && !slots.length && /^only bother me/i.test(input.text)) {
    message.reply = {
      kind: "answer",
      text:
        "Today asks only for choices that require you. Activity keeps the record of routine progress and repairs.",
    };
  }
  const result = await saveMessage(
    ctx,
    !saved && slots.length ? withPlan(message, slots) : message,
  );
  if (parent && !parent.answeredBy) await saveMessage(ctx, { ...parent, answeredBy: id });
  return result;
}
export async function claimMessage(ctx: Context, actor: string, id?: string) {
  const now = Date.now();
  const rows = id
    ? [await readMessage(ctx, id)]
    : (await ctx.readModelData("requests", "message")).map((r) => Message.parse(r.attributes)).sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
  const m = rows.find((m) =>
    !m.reply && !m.retryHold && (!m.retryAt || Date.parse(m.retryAt) <= now) &&
    (!m.claim || Date.parse(m.claim.until) <= now)
  );
  if (!m) return { dataHandles: [] };
  return await saveMessage(ctx, {
    ...m,
    claim: { actor, token: crypto.randomUUID(), until: new Date(now + 180000).toISOString() },
  });
}
export async function renewMessageClaim(ctx: Context, actor: string, id: string, token: string) {
  const m = await readMessage(ctx, id);
  const now = Date.now();
  if (m.reply || m.claim?.actor !== actor || m.claim.token !== token) {
    throw Error("Reasoning claim changed");
  }
  if (Date.parse(m.claim.until) <= now) throw Error("Reasoning claim expired");
  return await saveMessage(ctx, {
    ...m,
    claim: { ...m.claim, until: new Date(now + 180000).toISOString() },
  });
}
export async function replyMessage(
  ctx: Context,
  actor: string,
  id: string,
  token: string,
  reply: z.infer<typeof Reply>,
  slots: Slot[] = [],
) {
  const m = await readMessage(ctx, id);
  if (m.claim?.actor !== actor || m.claim.token !== token) throw Error("Reasoning claim changed");
  // For request replies the writer can derive a question from the authority
  // check. Bind only to supplied arguments so the same reply still replays.
  const fingerprint = digest(reply.kind === "request" ? [reply] : [reply, ...slots]);
  if (m.reply) {
    if (
      m.replyDigest
        ? m.replyDigest !== fingerprint
        : slots.length || JSON.stringify(m.reply) !== JSON.stringify(reply)
    ) throw Error("Message already answered");
    return await saveMessage(ctx, m);
  }
  if (Date.parse(m.claim.until) <= Date.now()) throw Error("Reasoning claim expired");
  const planned = slots.length ? withPlan(m, slots) : { ...m, reply };
  if (slots.length && reply.kind === "question") planned.reply = reply;
  return await saveMessage(ctx, {
    ...planned,
    retryAt: undefined,
    retryHold: undefined,
    replyDigest: fingerprint,
  });
}
