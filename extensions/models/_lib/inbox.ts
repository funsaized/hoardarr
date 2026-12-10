import { z } from "npm:zod@4.5.1";
import { createHash } from "node:crypto";
import { ScopeSchema } from "./requests.ts";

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
  RemovalReceipt.extend({ subject: z.string().regex(/^[mes]-[1-9]\d{0,15}$/) }),
  RemovalReceipt.extend({ titles: z.array(z.string().min(1)).min(1) }),
]);
export const Actor = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/);
export const MessageInput = z.strictObject({
  key: z.string().min(1).max(200),
  text: z.string().trim().min(1).max(4000),
  parent: MessageId.optional(),
  previous: MessageId.optional(),
  subject: z.string().min(1).max(160).optional(),
});
export const Proposal = z.strictObject({
  resolutionId: z.uuid(),
  tmdbId: z.number().int().positive().optional(),
  localId: z.uuid().optional(),
  selection: ScopeSchema,
  category: z.enum(["tv", "anime"]).default("tv"),
  defer: z.boolean().default(false),
}).refine((p) => Boolean(p.tmdbId) !== Boolean(p.localId), "Choose one candidate");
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
export const Message = z.strictObject({
  id: MessageId,
  actor: Actor,
  input: MessageInput,
  createdAt: z.iso.datetime(),
  claim: Claim.nullable(),
  reply: Reply.nullable(),
  requestId: z.string().nullable(),
  answeredBy: MessageId.nullable(),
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
export async function putMessage(ctx: Context, actor: string, input: z.infer<typeof MessageInput>) {
  const id = messageId(actor, input.key);
  const saved = await ctx.readResource(id);
  const message: Message = saved ? Message.parse(saved) : {
    id,
    actor,
    input,
    createdAt: new Date().toISOString(),
    claim: null,
    reply: null,
    requestId: null,
    answeredBy: null,
    dispatch: null,
  };
  if (JSON.stringify(message.input) !== JSON.stringify(input)) throw Error("Message key conflict");
  if (
    input.previous && (input.parent || (await readMessage(ctx, input.previous)).actor !== actor)
  ) {
    throw Error("Invalid conversation link");
  }
  const parent = input.parent ? await readMessage(ctx, input.parent) : null;
  if (
    parent &&
    (parent.actor !== actor || parent.reply?.kind !== "question" ||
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
  const result = await saveMessage(ctx, message);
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
  const m = rows.find((m) => !m.reply && (!m.claim || Date.parse(m.claim.until) <= now));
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
) {
  const m = await readMessage(ctx, id);
  if (m.claim?.actor !== actor || m.claim.token !== token) throw Error("Reasoning claim changed");
  if (m.reply) {
    if (JSON.stringify(m.reply) !== JSON.stringify(reply)) throw Error("Message already answered");
    return await saveMessage(ctx, m);
  }
  if (Date.parse(m.claim.until) <= Date.now()) throw Error("Reasoning claim expired");
  return await saveMessage(ctx, { ...m, reply });
}
