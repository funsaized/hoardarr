import { libraryItemId, TransferSubject } from "./catalog_identity.ts";
import { z } from "npm:zod@4.5.1";
import { digest } from "./briefs.ts";
import type { Runtime } from "./runtime.ts";
import type { Policy } from "./policy.ts";

export const Subject = TransferSubject;
export const Hash = z.string().regex(/^[0-9a-f]{40}$/);
const revision = z.string().regex(/^[0-9a-f]{64}$/);
export const SelectedCandidate = z.strictObject({
  infoHash: Hash,
  name: z.string().min(1).max(500),
  source: z.string().min(1).max(60),
  sizeBytes: z.int().positive(),
  seeders: z.int().nonnegative(),
  selectedAt: z.iso.datetime(),
});
export const Choice = z.strictObject({
  target: Subject,
  acquisition: revision,
  actor: z.enum(["terminal", "terminal-owner"]),
  installation: z.uuid(),
  generation: z.uuid(),
  key: z.uuid(),
  policy: revision,
  evidence: revision,
  edition: z.uuid(),
  expires: z.iso.datetime(),
  mode: z.enum(["hold", "choose", "switch", "automatic"]),
  candidate: SelectedCandidate.optional(),
  oldHash: Hash.optional(),
  attempts: z.int().nonnegative(),
  partial: z.object({
    dev: z.int(),
    ino: z.int(),
    bytes: z.int().nonnegative(),
    session: z.uuid(),
    name: z.string(),
  }).optional(),
});
export type Choice = z.infer<typeof Choice>;
export function installedChoice(
  c: Pick<Choice, "installation" | "generation">,
  installation?: string,
) {
  return !!installation && c.installation === installation &&
    c.generation === libraryItemId(installation, "generation:original");
}
export const policyRevision = (p: Policy) =>
  digest([
    p.version,
    p.resolution,
    p.sources,
    p.ranking,
    p.maxAttempts,
    p.minSeeders,
    p.maxSizeBytes,
  ]);
export const acquisitionId = (target: string, r: Record<string, unknown>) =>
  digest([
    target,
    r.discoveredAt,
    r.tmdbId,
    r.localId,
    r.tmdbEpisodeId,
    r.showTmdbId,
    r.title,
    r.year,
    r.showName,
    r.showYear,
    r.seasonNumber,
    r.episodeNumber,
    r.category,
    r.airDate,
    r.copyRequestedAt,
    r.replacementRequestedAt,
    (r.previousDeliveries as unknown[] | undefined)?.length ?? 0,
  ]);
export async function choices(ctx: Pick<Runtime, "readModelData">) {
  const map = new Map<string, Choice>();
  for (const record of await ctx.readModelData("requests", "releaseChoice")) {
    const c = Choice.parse(record.attributes);
    if (map.has(c.target) || record.name !== "release-choice-" + c.target) {
      throw Error("Ambiguous release choice");
    }
    if (c.mode !== "automatic") map.set(c.target, c);
  }
  return map;
}
export function allowed(c: Choice, r: Record<string, unknown>, policy: Policy, now = Date.now()) {
  const x = c.candidate;
  return !!x && c.mode !== "hold" && c.policy === policyRevision(policy) &&
    acquisitionId(c.target, r) === c.acquisition && !r.transferredAt && !r.archivedAt &&
    c.attempts === r.attempts && c.attempts < policy.maxAttempts &&
    Date.parse(x.selectedAt) <= now && now < Date.parse(c.expires) &&
    now - Date.parse(x.selectedAt) < 300000 && !excluded(r, x.infoHash, now);
}
export function excluded(row: Record<string, unknown>, hash: string, now = Date.now()) {
  return (row.rejectedReleases as { infoHash: string }[] | undefined)?.some((r) =>
    r.infoHash.toLowerCase() === hash
  ) ||
    Object.entries(row.stalledReleases ?? {}).some(([h, until]) =>
      h.toLowerCase() === hash && Date.parse(String(until)) > now
    ) ||
    String(row.wrongDeliveryHash).toLowerCase() === hash;
}

type Reader = Pick<Runtime, "readModelData">;
export async function selectorPins(
  ctx: { readModelData?: Reader["readModelData"]; globalArgs?: { downloadProvider?: string } },
) {
  if (ctx.globalArgs?.downloadProvider !== "fixture" || !ctx.readModelData) {
    return new Map<string, Choice>();
  }
  return await choices({ readModelData: ctx.readModelData.bind(ctx) });
}

// A fourth-row candidate has no policy rank. Only an owned, journaled switch can commit it.
export async function checkAlternate(
  ctx: Parameters<typeof selectorPins>[0],
  target: string,
  oldHash: string,
  attemptId: string,
  candidate: { rank?: number; infoHash: string; name: string; sizeBytes: number },
) {
  const pin = (await selectorPins(ctx)).get(target);
  if (candidate.rank !== undefined && !pin) return;
  if (
    pin?.mode !== "switch" || pin.oldHash !== oldHash || !pin.candidate ||
    pin.candidate.infoHash !== candidate.infoHash ||
    pin.candidate.name !== candidate.name || pin.candidate.sizeBytes !== candidate.sizeBytes ||
    !ctx.readModelData
  ) {
    throw Error("Different release choice");
  }
  const journals = await ctx.readModelData("pipeline", "releaseSwitch");
  if (
    !journals.some(({ attributes: j }) =>
      j.key === target && j.attemptId === attemptId && j.phase === "adding" &&
      j.oldHash === oldHash && j.choiceKey === pin.key &&
      (j.candidate as { infoHash: string }).infoHash === candidate.infoHash
    )
  ) {
    throw Error("No matching release switch");
  }
}
