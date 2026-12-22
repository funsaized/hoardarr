/** Installed search never borrows authority or evidence from a terminal test session. */
import { z } from "npm:zod@4.5.1";
import { Hunt, Search } from "./hunt.ts";
import { HuntSettings, inspectHunt } from "./hunt_review.ts";
import { ledger, outstanding } from "./media_reservation.ts";
import { guardedCapacity } from "./reservations.ts";
import { Choice, Hash, installedChoice, SelectedCandidate, Subject } from "./release_choice.ts";
import { invoke, type Runtime } from "./runtime.ts";

export const OwnerSearch = HuntSettings.extend({
  installation: z.uuid(),
  provider: z.enum(["torlink", "fixture", "offline"]),
  interface: z.string().optional(),
  perSource: z.int().positive().max(16),
  timeoutSeconds: z.int().positive().max(300),
});
export const Edition = z.object({
  key: z.uuid(),
  installation: z.uuid(),
  generation: z.uuid(),
  target: Subject,
  fresh: z.boolean(),
});
export const Pin = Edition.omit({ fresh: true }).extend({
  review: z.uuid(),
  edition: z.uuid(),
  ifMatch: z.string().regex(/^[a-f0-9]{64}$/),
  mode: z.enum(["hold", "choose", "switch", "automatic"]),
  infoHash: Hash.optional(),
});
export const Observation = Edition.extend({ hunt: Hunt, restriction: z.string().optional() });
export type Edition = z.infer<typeof Edition>;
export type Pin = z.infer<typeof Pin>;
type Context = Runtime & {
  readResource(name: string): Promise<Record<string, unknown> | null>;
  globalArgs: {
    ownerSearch?: z.infer<typeof OwnerSearch>;
    movies: string;
    episodes: string;
    libraryRoot?: string;
    storage?: unknown;
  };
};
const evidenceName = (key: string) => "owner-comparison-" + key;

async function admission(ctx: Context, s: z.infer<typeof OwnerSearch>, bytes = 0) {
  if (
    s.provider !== "fixture" || ctx.globalArgs.storage ||
    ctx.globalArgs.libraryRoot !== ctx.repoDir + "/payload/library" ||
    s.staging !== ctx.repoDir + "/payload/downloads"
  ) return "Suggestions only · storage enforcement unproven";
  return await guardedCapacity(
    s.staging,
    ctx.globalArgs.libraryRoot,
    { floor: s.floor, buffer: 0, parallel: 1 },
    outstanding(await ledger(ctx)),
    bytes,
  );
}
async function protectedSearch(
  ctx: Context,
  s: z.infer<typeof OwnerSearch>,
  input: Edition,
  query: string,
  category: string,
) {
  if (s.provider === "fixture") {
    if (ctx.globalArgs.storage || s.staging !== ctx.repoDir + "/payload/downloads") {
      throw Error("Invalid fixture");
    }
    const records = await invoke(ctx, "fixture", "hunt", {
      target: input.target,
      query: input.key,
      title: query,
    });
    return Search.parse(
      records.find((r) => r.name === "comparison-" + r.attributes.edition)?.attributes,
    );
  }
  if (s.provider !== "torlink" || !ctx.globalArgs.storage || !s.interface) {
    throw Error("Protected search unavailable");
  }
  const sample = (await invoke(ctx, "torlink", "sampleTransfers")).find((r) =>
    r.name === "telemetry-current"
  );
  const reading = z.object({
    capturedAt: z.iso.datetime(),
    recoveryBlock: z.never().optional(),
    network: z.object({
      online: z.literal(true),
      interface: z.literal(s.interface),
      address: z.string().min(1),
    }),
  }).parse(sample?.attributes);
  const age = Date.now() - Date.parse(reading.capturedAt);
  if (age < 0 || age > 15000) throw Error("Check protected connection");
  const records = await invoke(ctx, "torlink-search", "observeReleases", {
    queryId: input.key,
    selection: { query, key: input.target, category },
    interface: s.interface,
    perSource: s.perSource,
    timeoutSeconds: s.timeoutSeconds,
  });
  const row = records.find((r) => r.name === "observed-" + input.target)?.attributes;
  return Search.parse({ ...row, query: row?.queryId });
}

export async function observeOwner(ctx: Context, input: Edition, idle: boolean) {
  const s = ctx.globalArgs.ownerSearch;
  if (!s || input.installation !== s.installation) throw Error("Search installation changed");
  const empty = { dataHandles: [] };
  if (!idle && input.fresh) return empty;
  const prior = await inspectHunt(ctx, { ...input, fresh: false }, s);
  if (!prior) return empty;
  let review = prior;
  if (input.fresh) {
    if (s.provider === "offline") return empty;
    const source = await protectedSearch(ctx, s, input, prior.query, prior.category);
    const next = await inspectHunt(ctx, input, s, source);
    if (!next || next.hunt.acquisition !== prior.hunt.acquisition) return empty;
    review = next;
  }
  const restriction = await admission(ctx, s) ?? undefined;
  const record = Observation.parse({ ...input, hunt: review.hunt, restriction });
  return {
    dataHandles: [await ctx.writeResource("ownerComparison", evidenceName(input.key), record)],
  };
}

export async function pinOwner(ctx: Context, input: Pin, idle: boolean) {
  const s = ctx.globalArgs.ownerSearch, empty = { dataHandles: [] };
  if (!idle || !s || s.provider !== "fixture" || !installedChoice(input, s.installation)) {
    return empty;
  }
  const old = Observation.safeParse(await ctx.readResource(evidenceName(input.review))).data;
  if (
    !old || old.restriction || old.installation !== s.installation ||
    old.generation !== input.generation || old.target !== input.target ||
    old.hunt.edition !== input.edition ||
    old.hunt.ifMatch !== input.ifMatch || old.key !== input.review || !old.fresh
  ) return empty;
  const editions = (await ctx.readModelData("fixture", "evidence")).filter((r) =>
    r.name === "comparison-" + input.edition
  );
  if (editions.length !== 1) return empty;
  const latest = (await ctx.readModelData("requests", "ownerComparison")).filter((r) =>
    r.attributes.target === input.target && r.attributes.fresh
  ).map((r) => Observation.parse(r.attributes)).sort((a, b) =>
    b.hunt.observedAt.localeCompare(a.hunt.observedAt)
  );
  if (latest[0]?.key !== old.key || latest[1]?.hunt.observedAt === old.hunt.observedAt) {
    return empty;
  }
  const current = await inspectHunt(ctx, old, s, Search.parse(editions[0].attributes));
  if (!current || current.hunt.ifMatch !== input.ifMatch || current.pending) return empty;
  const { hunt, attempts, oldHash, partial } = current;
  const existing = Choice.safeParse(await ctx.readResource("release-choice-" + input.target)).data;
  if (
    existing && (existing.actor !== "terminal-owner" || !installedChoice(existing, s.installation))
  ) return empty;
  const picking = input.mode === "switch" || input.mode === "choose";
  if (
    input.mode === "automatic" && (!existing || existing.acquisition !== hunt.acquisition) ||
    input.mode === "hold" && hunt.active || input.mode !== "automatic" && hunt.blocker ||
    picking !== !!input.infoHash || picking && !!hunt.active !== (input.mode === "switch")
  ) return empty;
  const item = hunt.rows.find((r) => r.infoHash === input.infoHash && !r.reasons.length);
  if (picking && !item) return empty;
  const candidate = item &&
    SelectedCandidate.parse({
      infoHash: item.infoHash,
      source: item.source,
      name: item.name,
      seeders: item.seeders,
      sizeBytes: item.sizeBytes,
      selectedAt: hunt.observedAt,
    });
  if (await admission(ctx, s, candidate?.sizeBytes)) return empty;
  if (Date.now() >= Date.parse(old.hunt.expires) || Date.now() < Date.parse(old.hunt.observedAt)) {
    return empty;
  }
  const choice = Choice.parse({
    key: input.key,
    installation: s.installation,
    generation: input.generation,
    actor: "terminal-owner",
    target: hunt.target,
    acquisition: hunt.acquisition,
    policy: hunt.policy,
    evidence: input.ifMatch,
    mode: input.mode,
    candidate,
    attempts,
    edition: input.edition,
    expires: old.hunt.expires,
    partial,
    oldHash: oldHash ?? undefined,
  });
  return {
    dataHandles: [
      await ctx.writeResource("releaseChoice", "release-choice-" + choice.target, choice),
    ],
  };
}
