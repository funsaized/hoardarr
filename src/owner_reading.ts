import { z } from "npm:zod@4.5.1";
import {
  Claim,
  maxImmediateAttempts,
  maxTurnFailures,
  Message,
  MessageId,
} from "../extensions/models/_lib/inbox.ts";

// Claims confer authority to the work adapter only. The owner sees only the name and expiry.
export const OwnerMessage = Message.extend({ claim: Claim.omit({ token: true }).nullable() });
export type OwnerMessage = z.infer<typeof OwnerMessage>;
export const fileProjection =
  '{"verifiedAt":attributes.receipt.verifiedAt,"manifest":attributes.receipt.manifestSha256,' +
  '"dir":"libraryRelativeDir" in attributes.manifest ? attributes.manifest.libraryRelativeDir : null,' +
  '"files":attributes.manifest.entries.map(e,{"path":e.relativePath,"bytes":e.bytes,"sha256":e.sha256})}';
export const pageInput = z.strictObject({
  offset: z.number().int().min(0).max(10000000).default(0),
  limit: z.number().int().min(1).max(40).default(40),
});
export const idInput = z.strictObject({ id: MessageId });
export const publicMessage = (m: OwnerMessage) => ({
  id: m.id,
  plan: m.plan,
  attention: m.attention,
  text: m.input.text,
  askAgent: m.input.askAgent,
  actor: m.actor,
  fromBrief: m.input.key.startsWith("brief/") || undefined,
  responder: m.reply && m.claim ? m.claim.actor : undefined,
  previous: m.input.previous,
  working: !m.reply && !!m.claim && Date.parse(m.claim.until) > Date.now(),
  parent: m.input.parent,
  subject: m.input.subject,
  createdAt: m.createdAt,
  state: m.requestId
    ? "accepted"
    : m.reply?.kind === "question"
    ? (m.answeredBy ? "answered" : "question")
    : m.reply?.kind === "answer"
    ? "answered"
    : m.reply
    ? "proposed"
    : "saved",
  retryAt: m.retryAt,
  retryHold: m.retryHold,
  retries: m.retries,
  attemptsLeft: Math.max(0, maxTurnFailures - (m.retries ?? 0)),
  dispatchAttempts: m.dispatchAttempts,
  immediateLeft: Math.max(0, maxImmediateAttempts - (m.dispatchAttempts ?? 0)),
  dispatch: m.dispatch,
  dispatchReason: m.dispatchReason,
  nextAttempt: m.nextAttempt,
  reply: m.reply?.kind === "request"
    ? null
    : m.reply?.kind === "question"
    ? { kind: m.reply.kind, text: m.reply.text, choices: m.reply.choices }
    : m.reply,
  requestId: m.requestId,
  answeredBy: m.answeredBy,
});

export function messagePage(rows: ReturnType<typeof publicMessage>[], limit: number) {
  // Keep a full turn available via messages.get and reserve headroom in the 1 MiB socket.
  const encoder = new TextEncoder();
  const budget = Math.floor(900000 / limit);
  return rows.map((row) => {
    if (encoder.encode(JSON.stringify(row)).byteLength <= budget) return row;
    return { ...row, plan: undefined, reply: null, truncated: true };
  });
}
