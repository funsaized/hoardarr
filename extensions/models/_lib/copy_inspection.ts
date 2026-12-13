/** Inspect exactly one local delivery. Absence is an observation, never a deletion or an archive. */
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { z } from "npm:zod@4.5.1";
import { ReceiptSchema, TransferSchema } from "./contracts.ts";
import { assertLease } from "./runtime.ts";
import { RequestId, RequestSchema, targetKey, verifiedDelivery } from "./requests.ts";
import { canonicalDirectory } from "./storage.ts";
import { checkedPath, verifyFiles } from "../local_destination.ts";

export const CheckCopy = z.strictObject({
  subject: z.string().regex(/^[me]-[1-9]\d{0,15}$/),
  verifiedAt: z.iso.datetime(),
});
export const CopyReading = CheckCopy.extend({
  checkedAt: z.iso.datetime(),
  state: z.enum(["present", "absent", "archived", "changed", "unknown", "offline", "pending"]),
  revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
export type CopyReading = z.infer<typeof CopyReading>;
type Row = Record<string, unknown>;
type Reader = {
  signal: AbortSignal;
  readModelData(model: string, spec: string): Promise<{ attributes: Row }[]>;
};

export async function inspectDelivery(
  ctx: Reader,
  root: string | undefined,
  row: Row | undefined,
  selection: z.infer<typeof CheckCopy>,
): Promise<CopyReading> {
  const { subject, verifiedAt } = CheckCopy.parse(selection);
  const result = (state: CopyReading["state"], revision?: string): CopyReading => ({
    subject,
    verifiedAt,
    state,
    revision,
    checkedAt: new Date().toISOString(),
  });
  if (!row || row.transferredAt !== verifiedAt || !verifiedDelivery(row)) return result("unknown");
  if (row.archivedAt) return result("archived");
  if (!root) return result("unknown");
  if (!row.localCleanedAt || row.status !== "transferred" || row.wrongDeliveryHash) {
    return result("pending");
  }
  const records = (await ctx.readModelData("pipeline", "deliveryReceipt")).filter((
    { attributes: r },
  ) => r.item === subject && (r.receipt as Row)?.verifiedAt === verifiedAt);
  if (records.length !== 1) return result("unknown");
  const { manifest, receipt } = records[0].attributes;
  const m = TransferSchema.safeParse(manifest), r = ReceiptSchema.safeParse(receipt);
  if (!m.success || !r.success || !m.data.libraryRelativeDir || r.data.provider !== "local") {
    return result("unknown");
  }
  const { entries, aggregateSha256, totalBytes, key, libraryRelativeDir } = m.data;
  if (
    key !== r.data.key || key !== (subject.startsWith("m-") ? subject.slice(2) : subject) ||
    row.sha256 !== aggregateSha256 || r.data.manifestSha256 !== aggregateSha256 ||
    r.data.totalBytes !== totalBytes ||
    row.remotePath !== r.data.destination ||
    resolve(root, libraryRelativeDir) !== r.data.destination ||
    entries.reduce((sum, e) => sum + e.bytes, 0) !== totalBytes ||
    new Set(entries.map((e) => e.relativePath)).size !== entries.length ||
    createHash("sha256").update(
        entries.map((e) => e.sha256 + "  " + e.relativePath + "\n").join(""),
      ).digest("hex") !== aggregateSha256
  ) return result("changed");
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(45000)]);
  try {
    await canonicalDirectory(root);
    const before = await Deno.stat(root);
    const dir = await checkedPath(root, r.data.destination);
    let absent = 0;
    for (const entry of entries) {
      signal.throwIfAborted();
      const file = await checkedPath(dir, join(dir, entry.relativePath));
      try {
        if (!(await Deno.lstat(file)).isFile) return result("changed");
      } catch (e) {
        if (!(e instanceof Deno.errors.NotFound)) throw e;
        absent++;
      }
    }
    if (absent && absent !== entries.length) return result("changed");
    if (!absent) {
      try {
        await verifyFiles(dir, entries, signal, r.data.files);
      } catch (e) {
        if (e instanceof Deno.errors.PermissionDenied || signal.aborted) return result("unknown");
        return result("changed");
      }
    }
    await canonicalDirectory(root);
    const after = await Deno.stat(root);
    if (before.dev !== after.dev || before.ino !== after.ino) return result("offline");
    if (!absent) return result("present");
    // A different or inaccessible mount is not evidence of a missing file.
    if (
      !r.data.files?.length || r.data.files.some((f) => f.identity.device !== String(after.dev))
    ) return result("unknown");
    const revision = createHash("sha256").update(
      JSON.stringify([subject, verifiedAt, aggregateSha256, dir, after.dev, after.ino]),
    ).digest("hex");
    return result("absent", revision);
  } catch {
    return result("offline");
  }
}

export const RestoreMissing = z.object({
  owner: z.uuid(),
  requestId: RequestId,
  root: z.string().startsWith("/"),
});
/** The catalog writer re-reads the request, lease, exact delivery, mount and file evidence. */
export async function confirmedMissing<T extends Row>(
  ctx: Reader & { repoDir: string },
  args: z.infer<typeof RestoreMissing>,
  prefix: "e-" | "m-",
  load: (id: number) => Promise<T | null | undefined>,
) {
  await assertLease(ctx.repoDir, args.owner);
  const saved = (await ctx.readModelData("requests", "request")).find((r) =>
    r.attributes.id === args.requestId
  );
  const request = RequestSchema.parse(saved?.attributes);
  const evidence = request.copySelection?.absence;
  const target = request.targets?.[0];
  if (
    !target || request.targets?.length !== 1 || !evidence || request.ingestedAt ||
    !request.intent.selection.downloadAgain || !request.copySelection?.subject.startsWith(prefix) ||
    targetKey(target) !== request.copySelection.subject
  ) throw Error("Missing copy authority changed");
  const subject = targetKey(target);
  const row = await load(Number(subject.slice(2)));
  if (!row || row.transferredAt !== evidence.verifiedAt) return;
  const reading = await inspectDelivery(ctx, args.root, row, {
    subject,
    verifiedAt: evidence.verifiedAt,
  });
  if (reading.state !== "absent" || reading.revision !== evidence.revision) {
    throw Error("File evidence changed");
  }
  await assertLease(ctx.repoDir, args.owner);
  return row;
}
