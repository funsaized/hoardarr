/** Read the prior command journal without reopening its listener or restoring the last plan. */
import { z } from "npm:zod@4.5.1";
import type { Config } from "../config.ts";

const legacy = z.object({
  id: z.string().max(160),
  mode: z.string().max(60),
  status: z.string().max(200),
  started: z.number(),
  finished: z.number().optional(),
  runId: z.uuid().nullish().transform((v) => v ?? undefined),
  subject: z.string().max(180).optional(),
  authority: z.string().max(80).optional(),
  subjectLabel: z.string().max(512).optional(),
  commandKey: z.string().max(180).optional(),
  action: z.string().max(60).optional(),
  revision: z.string().max(180).optional(),
});
export async function legacyOperations(config: Config) {
  if (!config.guest) return [];
  const path = config.guest.projectRoot + "/state/maintenance/board-history.json";
  try {
    const info = await Deno.lstat(path);
    if (!info.isFile || info.size > 16 * 1024 * 1024 || await Deno.realPath(path) !== path) {
      throw Error("Untrusted history");
    }
    const rows = z.object({ history: z.array(legacy).max(50) }).parse(
      JSON.parse(await Deno.readTextFile(path)),
    ).history.map((r) => ({
      ...r,
      status: r.status === "Running" ? "Check original operation" : r.status,
      actor: r.authority ?? "board",
    }));
    const keys = rows.flatMap(
      (r) => [r.id, ...r.commandKey && r.commandKey !== r.id ? [r.commandKey] : []],
    );
    if (new Set(keys).size !== keys.length) throw Error("Ambiguous operation history");
    return rows;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    throw e;
  }
}
