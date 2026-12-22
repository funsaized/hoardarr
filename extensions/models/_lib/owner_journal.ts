/** One authenticated writer reserves an effect. A second writer can only read its status. */
import { z } from "npm:zod@4.5.1";
import { inventoryDigest } from "./migration.ts";

export const OwnerVerb = z.enum([
  "messages.put",
  "messages.decide",
  "messages.retry",
  "titles.resolve",
  "titles.request",
  "arrivals.ack",
  "library.rename",
  "artwork.change",
  "copies.inspect",
  "copies.request",
  "copies.preview",
  "copies.week",
  "lineups.save",
  "copies.remove",
  "follows.finale",
  "follows.stop",
  "release.compare",
  "release.pin",
  "taste.change",
  "briefs.save",
  "briefs.run",
  "briefs.pause",
  "briefs.resume",
  "briefs.decide",
  "operations.preview",
  "operations.discover",
  "operations.run",
  "operations.replace",
  "operations.resolve",
  "operations.confirm",
]);
export const OwnerStamp = z.strictObject({
  key: z.uuid(),
  installation: z.uuid(),
  generation: z.uuid(),
  uid: z.int().positive(),
  actor: z.literal("terminal-owner"),
  op: OwnerVerb,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  nonce: z.uuid(),
  subject: z.string().max(180).optional(),
  revision: z.string().max(180).optional(),
});
const result = z.json().refine((value) =>
  new TextEncoder().encode(JSON.stringify(value)).length <= 32768
);
const finished = z.strictObject({
  state: z.enum(["complete", "rejected", "unknown"]),
  result,
});
export const RecordOwner = OwnerStamp.extend({ outcome: finished.optional() });
export type RecordOwner = z.infer<typeof RecordOwner>;
export const OwnerRecord = RecordOwner.extend({
  started: z.iso.datetime(),
  finished: z.iso.datetime().optional(),
})
  .refine((r) => !!r.outcome === !!r.finished);
export type OwnerRecord = z.infer<typeof OwnerRecord>;
export const ownerRecordName = (key: string) => "owner-command-" + z.uuid().parse(key);

export function ownerTransition(
  input: RecordOwner,
  previous: unknown,
  at: string,
): OwnerRecord | null {
  const { outcome, ...stamp } = RecordOwner.parse(input);
  if (previous == null) {
    if (outcome) throw Error("No reservation");
    return OwnerRecord.parse({ ...stamp, started: at });
  }
  const { started, finished: _, outcome: prior, ...held } = OwnerRecord.parse(previous);
  if (inventoryDigest(held) !== inventoryDigest(stamp)) throw Error("Command key conflict");
  if (!outcome) return null;
  if (prior) {
    if (inventoryDigest(prior) !== inventoryDigest(outcome)) throw Error("Outcome conflict");
    return null;
  }
  return OwnerRecord.parse({ ...held, started, finished: at, outcome });
}
