import { z } from "npm:zod@4.5.1";
import { createHash } from "node:crypto";
import { ReceiptSchema, RelativePathSchema, TransferSchema } from "./contracts.ts";
import { Subject } from "./artwork.ts";

const offset = z.number().int().nonnegative().max(10000000).default(0);
export const FileRecord = z.strictObject({
  subject: Subject,
  verifiedAt: z.iso.datetime().optional(),
  offset,
  fileOffset: offset,
});
const File = z.strictObject({
  path: RelativePathSchema,
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const Receipt = z.strictObject({
  verifiedAt: z.iso.datetime(),
  manifest: File.shape.sha256,
  dir: RelativePathSchema.nullable(),
  files: z.array(File),
});
export const FilePage = z.array(Receipt.extend({
  version: z.literal(1),
  total: offset,
  offset,
  fileOffset: offset,
  fileCount: offset,
  files: z.array(File).max(40),
})).max(10);

/** Preserve v1's array of receipts, with explicit page bounds for large manifests and long histories.
 * Never use this display window as authority for removal. */
export function filePage(rows: unknown[], query: z.infer<typeof FileRecord>) {
  return FilePage.parse(
    rows.slice(query.offset, query.offset + 10).map((value) => {
      const { files, ...receipt } = Receipt.parse(value);
      return {
        ...receipt,
        version: 1,
        total: rows.length,
        offset: query.offset,
        fileCount: files.length,
        fileOffset: query.fileOffset,
        files: files.slice(query.fileOffset, query.fileOffset + 40),
      };
    }),
  );
}
const Arrival = z.strictObject({
  subject: Subject,
  verifiedAt: z.iso.datetime(),
  manifest: File.shape.sha256.optional(),
});
export const Acknowledge = z.strictObject({
  receipts: z.array(Arrival).min(1).max(20),
  batch: z.boolean().default(false),
});
export const ArrivalReading = z.object({
  through: z.iso.datetime().nullable(),
  seen: z.array(z.string()).max(500),
});

type Evidence = {
  readModelData: (
    model: string,
    spec: string,
  ) => Promise<{ attributes: Record<string, unknown> }[]>;
  queryData?: (predicate: string, select: string) => Promise<unknown[]>;
};
// Require the exact immutable receipt, independent of anything cached by the board.
// The pipeline names deliveries by subject, sequence and aggregate. Only filter
// on metadata here. Never open every file manifest for a single arrival.
export async function verifyArrivals(
  ctx: Evidence,
  receipts: z.infer<typeof Acknowledge>["receipts"],
) {
  const keys = [...new Set(receipts.map((r) => r.subject))];
  const selected = ctx.queryData && await ctx.queryData(
    'modelName=="pipeline" && specName=="deliveryReceipt" && ns=="" && (' +
      keys.map((k) => "name.startsWith(" + JSON.stringify("delivery-" + k + "-") + ")").join(
        " || ",
      ) + ")",
    "attributes",
  );
  const matches = (rows: unknown[], r: typeof receipts[number]) =>
    rows.filter((value) => {
      const entry = value as { item?: string; receipt?: { verifiedAt?: string } };
      return entry?.item === r.subject && entry.receipt?.verifiedAt === r.verifiedAt;
    });
  // Legacy/imported resources and namespaced stores can have different names.
  const rows = selected && receipts.every((r) => matches(selected, r).length)
    ? selected
    : (await ctx.readModelData("pipeline", "deliveryReceipt")).map((r) => r.attributes);
  for (const request of receipts) {
    const found = matches(rows, request);
    if (found.length !== 1) throw Error("Unknown verified delivery or ambiguous receipt");
    if (request.manifest === undefined) continue;
    const row = found[0] as Record<string, unknown>;
    const receipt = ReceiptSchema.parse(row.receipt);
    const m = TransferSchema.parse(row.manifest);
    if (
      receipt.manifestSha256 !== request.manifest || m.aggregateSha256 !== request.manifest ||
      receipt.key !== m.key ||
      m.key !== (request.subject.startsWith("m-") ? request.subject.slice(2) : request.subject) ||
      receipt.totalBytes !== m.totalBytes || m.entries.reduce((sum, e) =>
          sum + e.bytes, 0) !== m.totalBytes ||
      new Set(m.entries.map((e) => e.relativePath)).size !== m.entries.length ||
      createHash("sha256").update(
          m.entries.map((e) => e.sha256 + "  " + e.relativePath + "\n").join(""),
        ).digest("hex") !== request.manifest
    ) {
      throw Error("Delivery manifest changed");
    }
  }
}
