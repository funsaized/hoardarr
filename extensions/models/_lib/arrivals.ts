import { z } from "npm:zod@4.5.1";
import { Subject } from "./artwork.ts";

export const FileRecord = z.strictObject({
  subject: Subject,
  verifiedAt: z.iso.datetime().optional(),
});
const Arrival = z.strictObject({
  subject: Subject,
  verifiedAt: z.iso.datetime(),
});
export const Acknowledge = z.strictObject({
  receipts: z.array(Arrival).min(1).max(20),
  batch: z.boolean().default(false),
});
export const ArrivalReading = z.object({
  through: z.iso.datetime().nullable(),
  seen: z.array(z.string()).max(500),
});
