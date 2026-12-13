/** The private board socket can split the policy check from regional catalog accounting.
 * No filesystem identity, provider settings or raw records leave the service. */
import { z } from "npm:zod@4.5.1";
import { Automation } from "./owner_view.ts";
import { StorageSchema } from "../extensions/models/_lib/storage.ts";
import { weeklyAdmission } from "../extensions/models/_lib/release_feed.ts";

export const Policy = z.strictObject({
  rules: Automation,
  weekly: z.strictObject({ model: z.string().min(1), language: z.string().min(1) }).optional(),
  storage: StorageSchema.optional(),
});
export type Policy = z.infer<typeof Policy>;
type Regional = { region: string; language: string; completedAt: string; discoveredAt: string };
export type RegionalRow = { spec: string; data: Regional };
export function weeklyReading(
  records: RegionalRow[],
  region: string,
  limit: number,
  language: string,
  now: Date,
) {
  const rows = (spec: string) => records.filter((r) => r.spec === spec).map((r) => r.data);
  const account = weeklyAdmission(region, limit, now, rows("digitalReleaseMovie"), rows("movie"));
  const completedAt = rows("digitalReleaseRun").filter((r) =>
    r.region === region && r.language === language && r.completedAt.slice(0, 10) >= account.week
  ).map((r) => r.completedAt).sort().at(-1);
  return { ...account, completedAt, language };
}
