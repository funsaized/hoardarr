import { z } from "npm:zod@4.5.1";
import { testing as movies } from "./movie_catalog_definition.ts";
import { testing as episodes } from "./episode_catalog_definition.ts";
import { compareRelease, type Policy } from "./policy.ts";
import { excluded, Hash, Subject } from "./release_choice.ts";

const publicText = z.string().min(1).max(500).refine((s) =>
  !/(?:magnet:|:\/\/|token=|passkey|authorization|password)/i.test(s)
);
const source = z.enum([
  "Pier",
  "Beam",
  "Coast",
  "yts",
  "tpb-movies",
  "eztv",
  "tpb-tv",
  "nyaa",
  "subsplease",
]);
const Claim = z.object({
  name: publicText,
  infoHash: z.string().toLowerCase().pipe(Hash),
  sizeBytes: z.int().nonnegative(),
  seeders: z.int().nonnegative(),
  leechers: z.int().nonnegative().optional(),
  source,
});
export const Search = z.object({
  target: Subject,
  query: z.uuid(),
  edition: z.uuid(),
  observedAt: z.iso.datetime(),
  results: Claim.array().max(600),
  sources: z.partialRecord(source, z.boolean()).refine((x) =>
    Object.keys(x).length > 0 && Object.keys(x).length <= 3
  ),
});
const Result = Claim.extend({
  reasons: z.string().array(),
  variants: z.array(Claim.pick({ source: true, seeders: true, leechers: true })).max(3),
});
export const Hunt = z.strictObject({
  target: Subject,
  query: z.uuid(),
  edition: z.uuid(),
  observedAt: z.iso.datetime(),
  expires: z.iso.datetime(),
  title: publicText,
  sources: Search.shape.sources.optional(),
  truncated: z.boolean(),
  rows: Result.array().max(200),
  recommendation: Hash.optional(),
  claims: z.string().array(),
  attemptsLeft: z.int(),
  floor: z.int(),
  maxBytes: z.int(),
  acquisition: z.string(),
  policy: z.string(),
  ifMatch: z.string(),
  active: z.string().optional(),
  retained: z.int(),
  blocker: z.string().optional(),
  current: z.string().optional(),
  prior: z.array(z.object({ name: publicText, selectedAt: z.iso.datetime() })).max(3),
});
export function compareHunt(
  search: z.infer<typeof Search>,
  row: Record<string, unknown>,
  policy: Policy,
  occupied: Set<string>,
) {
  const evaluate = search.target.startsWith("m-")
    ? (r: z.infer<typeof Claim>) =>
      movies.evaluateRelease(movies.schemas.movie.parse(row), r, policy)
    : (r: z.infer<typeof Claim>) =>
      episodes.evaluateRelease(episodes.schemas.episode.parse(row), r, policy);
  const groups = new Map<string, z.infer<typeof Claim>[]>();
  for (const r of search.results) {
    if (!search.sources[r.source]) continue;
    const group = groups.get(r.infoHash) ?? [];
    group.push(r);
    groups.set(r.infoHash, group);
  }
  const ranked = [...groups.values()].map((group) => {
    const reasons = (r: z.infer<typeof Claim>) => evaluate(r).reasons;
    const best = group.sort((a, b) =>
      Number(!!reasons(a).length) - Number(!!reasons(b).length) || compareRelease(a, b, policy)
    )[0];
    const failures = reasons(best);
    if (!best.sizeBytes) {
      failures.push("unknown-size");
    }
    if (
      group.some((x) =>
        x.name !== best.name || x.sizeBytes !== best.sizeBytes
      )
    ) {
      failures.push(
        "conflicting-metadata",
      );
    }
    if (excluded(row, best.infoHash)) failures.push("excluded");
    if (occupied.has(best.infoHash)) failures.push("already-claimed");
    const variants = [...new Map(group.map((r) => [r.source, r])).values()];
    return Result.parse({ ...best, reasons: failures, variants });
  }).sort((a, b) =>
    Number(!!a.reasons.length) - Number(!!b.reasons.length) || compareRelease(a, b, policy)
  );
  return {
    rows: ranked.slice(0, 200),
    truncated: ranked.length > 200,
    recommendation: ranked.find((r) => !r.reasons.length)?.infoHash,
  };
}
