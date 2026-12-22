import { MovieSubject } from "../../extensions/models/_lib/catalog_identity.ts";
import { z } from "npm:zod@4.5.1";

// The terminal never supplies a principal, datastore, predicate or command.
export const commandLimit = 32 * 1024, replyLimit = 1024 * 1024;
const id = z.uuid(), count = z.number().int().nonnegative();
const v = z.literal(2);
const token = z.string().max(128).regex(/^[a-zA-Z0-9:-]+$/);
const cursor = { boot: id, seq: count };
export const Query = z.strictObject({
  view: z.enum(["tonight", "explore", "library", "queue", "review"]),
  q: z.string().max(300),
  collection: z.array(MovieSubject).min(1).max(20).refine((ids) => new Set(ids).size === ids.length)
    .optional(),
  sort: z.enum(["delivery", "title", "title-desc"]),
  activeOnly: z.literal(true).optional(),
  shelf: z.string().regex(/^(?:shows|s-[1-9]\d{0,15}(?::\d{1,6})?)$/).optional(),
  anchor: token.optional(),
  offset: count.max(150000),
  limit: count.min(1).max(30),
});
export type Query = z.infer<typeof Query>;
export const Request = z.discriminatedUnion("op", [
  z.strictObject({ v, op: z.literal("subscribe"), resume: z.strictObject(cursor).optional() }),
  z.strictObject({
    v,
    op: z.literal("read"),
    queryId: id,
    consistency: z.enum(["available", "strict"]),
    query: Query,
  }),
  z.strictObject({ v, op: z.literal("cancel"), queryId: id }),
  z.strictObject({ v, op: z.literal("ack"), ...cursor }),
]);
export type Request = z.infer<typeof Request>;
const instant = z.iso.datetime();
const hash = z.string().regex(/^[a-f0-9]{40}$/);
export const Sample = z.strictObject({
  hash,
  status: z.enum(["downloading", "seeding", "paused"]).optional(),
  seed: z.boolean().optional(),
  bytes: count,
  total: count.positive(),
  observedAt: instant,
}).refine((r) => r.bytes <= r.total);
export type Sample = z.infer<typeof Sample>;
export function nextSamples(samples: Sample[], values: Sample[]) {
  const next = Sample.array().max(64).parse(values);
  if (new Set(next.map((s) => s.hash)).size !== next.length) {
    throw Error("Duplicate transfer observation");
  }
  // One complete sample set per adapter tick. Never let a late poll
  // move a new subscriber back to an earlier observation of a hash.
  const prior = new Map(samples.map((s) => [s.hash, s]));
  const now = Date.now();
  const updated = next.map((s) => {
    const old = prior.get(s.hash);
    if (!old) return s;
    const t = Date.parse(old.observedAt);
    if (t <= now && t > Date.parse(s.observedAt)) return old;
    if (
      s.observedAt === old.observedAt && s.total === old.total && s.bytes === old.bytes &&
      s.status === old.status && s.seed === old.seed
    ) {
      return old;
    }
    return s;
  });
  if (updated.length === samples.length && updated.every((s, i) => s === samples[i])) {
    return samples;
  }
  return updated;
}
const Row = z.strictObject({
  id: token,
  key: token.optional(),
  title: z.string().max(512),
  label: z.string().max(120),
  section: z.enum(["arrived", "flight", "decision", "library"]).optional(),
  recent: z.boolean().optional(),
  evidence: z.string().max(512).optional(),
  year: z.number().int().nullable().optional(),
  phase: token,
  hash: hash.optional(),
  delivered: instant.optional(),
  subtitle: z.string().max(512).optional(),
});
export type Row = z.infer<typeof Row>;
export const Window = z.strictObject({
  revision: id,
  observedAt: instant,
  freshness: z.enum(["historical", "stale", "current"]),
  offset: count,
  total: count,
  items: Row.array().max(30),
  previous: Row.array().max(30),
  next: Row.array().max(30),
  pin: Row.optional(),
  lead: Row.optional(),
  titles: count,
  unread: count,
  decisions: count,
  transfers: count,
  recovery: z.string().max(200).optional(),
});
export type Window = z.infer<typeof Window>;
type Envelope = { v: 2; boot: string; throughSeq: number };
export type Reply =
  & Envelope
  & (
    | {
      kind: "ready";
      reader: "paged" | "session";
      /** Advisory only. The separate command host authenticates every effect. */
      ownerCommands?: boolean;
      ownerAsk?: boolean;
      installation: string;
      generation: string;
      reset: boolean;
    }
    | { kind: "heartbeat" }
    | { kind: "catalog"; invalidated?: true }
    | { kind: "live"; samples: Sample[] }
    | { kind: "unavailable"; queryId: string }
    | ({ kind: "page"; queryId: string; samples: Sample[] } & Window)
    | (
      & { kind: "delta"; queryId: string; base: string; order: string[]; items: Row[] }
      & Omit<Window, "previous" | "next" | "items">
    )
  );
export function encode(frame: Reply) {
  const bytes = new TextEncoder().encode(JSON.stringify(frame) + "\n");
  if (bytes.length > replyLimit) throw Error("Oversized reply");
  return bytes;
}
export async function* requests(input: ReadableStream<Uint8Array>) {
  const buffer = new Uint8Array(commandLimit);
  const decoder = new TextDecoder("utf8", { fatal: true });
  let used = 0;
  for await (const chunk of input) {
    for (let i = 0; i < chunk.length;) {
      const nl = chunk.indexOf(10, i), end = nl < 0 ? chunk.length : nl;
      if (used + end - i >= commandLimit) throw Error("Oversized request");
      buffer.set(chunk.subarray(i, end), used);
      used += end - i;
      i = end + 1;
      if (nl >= 0) {
        yield Request.parse(JSON.parse(decoder.decode(buffer.subarray(0, used))));
        used = 0;
      }
    }
  }
  if (used) throw Error("Truncated request");
}
