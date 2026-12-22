import { z } from "npm:zod@4.5.1";
import { digest } from "./briefs.ts";
import { episodeCatalogId, movieCatalogId } from "./catalog_identity.ts";
import { compareHunt, Hunt, Search } from "./hunt.ts";
import { PolicySchema, releaseHold } from "./policy.ts";
import {
  acquisitionId,
  Choice,
  choices,
  policyRevision,
  SelectedCandidate,
} from "./release_choice.ts";
import { partialIdentity, ReleaseSwitch, SwitchPolicy } from "./switch_release.ts";
import { TransferObservation } from "./transfer_observation.ts";
import { RequestSchema, targetKey } from "./requests.ts";
import { bound, commandDigest, commandName, type Intake, Journal } from "./terminal_command.ts";
import type { Runtime } from "./runtime.ts";
import { Demand, ledger, Limits } from "./media_reservation.ts";
import { capacity, volume } from "./reservations.ts";

export const HuntSettings = z.object({
  installation: z.uuid().optional(),
  // No general grant API. A disconnected qualification can supply a closed set of bids.
  forecast: z.object({
    limits: Limits,
    bids: Demand.array().max(100),
    expires: z.iso.datetime(),
    paused: z.boolean(),
  }).optional(),
  policies: z.object({ movie: PolicySchema, episode: PolicySchema }),
  staging: z.string(),
  floor: z.int().nonnegative(),
  switching: SwitchPolicy,
});
type Context = Runtime & {
  globalArgs: {
    movies: string;
    episodes: string;
    libraryRoot?: string;
    storage?: unknown;
    huntSettings?: z.infer<typeof HuntSettings>;
  };
  readResource(name: string): Promise<Record<string, unknown> | null>;
};
type Review = Pick<Extract<Intake, { op: "release.review" }>, "key" | "fresh" | "target"> & {
  op?: "release.review";
};
export async function inspectHunt(
  ctx: Context,
  c: Review,
  settings: z.infer<typeof HuntSettings>,
  observation?: z.infer<typeof Search>,
) {
  const { target } = c,
    movie = target.startsWith("m-"),
    p = movie ? settings.policies.movie : settings.policies.episode;
  const rows = [
    ...(await ctx.readModelData(ctx.globalArgs.movies, "movie")).map(({ attributes: r }) => ({
      key: "m-" + movieCatalogId(r),
      r,
    })),
    ...(await ctx.readModelData(ctx.globalArgs.episodes, "episode")).map(({ attributes: r }) => ({
      key: "e-" + episodeCatalogId(r),
      r,
    })),
  ];
  const matches = rows.filter((x) => x.key === target);
  if (matches.length !== 1) return;
  const { r } = matches[0], acquisition = acquisitionId(target, r), policy = policyRevision(p);
  const occupied = new Set<string>();
  for (const { key, r } of rows) {
    if (r.infoHash && (key !== target || r.status !== "selected")) {
      occupied.add(String(r.infoHash).toLowerCase());
    }
  }
  const space = (await ledger(ctx)).space.filter((x) => x.phase !== "complete");
  for (const x of space) occupied.add(x.hash);
  const pins = await choices(ctx), pin = pins.get(target);
  for (const [key, other] of pins) {
    if (key !== target && other.candidate) occupied.add(other.candidate.infoHash);
  }
  let pending = space.some((x) =>
    x.target === target && x.phase === "adding" && r.status === "selected"
  );
  for (const rec of await ctx.readModelData("pipeline", "releaseSwitch")) {
    const j = ReleaseSwitch.parse(rec.attributes);
    if (!["committed", "cancelled"].includes(j.phase)) {
      occupied.add(j.oldHash);
      occupied.add(j.candidate.infoHash);
      if (j.key === target) pending = true;
    }
  }
  const claims = (await ctx.readModelData("requests", "request")).map((x) =>
    RequestSchema.parse(x.attributes)
  )
    .filter((x) => x.targets?.some((t) => targetKey(t) === target)).map((x) => x.id).sort();
  const title = movie
    ? r.title + " (" + r.year + ")"
    : r.showName + " · S" + String(r.seasonNumber).padStart(2, "0") + "E" +
      String(r.episodeNumber).padStart(2, "0") + " · " + (r.episodeTitle ?? "?") + " · " +
      r.airDate;
  const attempts = z.int().nonnegative().parse(r.attempts);
  let blocker = pending
    ? "Effect unresolved · reconcile first"
    : r.transferredAt || r.archivedAt
    ? "Delivery history · review copy"
    : !["wanted", "selected", "failed", "downloading"].includes(String(r.status)) ||
        releaseHold(movie ? "movie" : "episode", r.infoHash, r.error)
    ? "Not selectable"
    : attempts >= p.maxAttempts
    ? "Attempts exhausted"
    : undefined;
  let partial, active;
  if (r.status === "downloading") {
    active = String(r.releaseName);
    const h = (await ctx.readModelData("pipeline", "transferObservation")).find((x) =>
      x.name === "transfer-health-" + (movie ? "movie-" : "episode-") + target.slice(2)
    );
    const health = TransferObservation.safeParse(h?.attributes).data;
    if (!settings.switching.enabled || !settings.switching.titles.includes(target)) {
      blocker = "Outside switch allowlist";
    } else if (
      attempts >= p.maxAttempts - 1 || health?.decision !== "stall" ||
      health.sample.hash !== r.infoHash ||
      !health.sample.networkReady || !health.sample.active || !health.sample.metadataReady ||
      health.sample.bytes === undefined || !health.sample.total ||
      health.sample.bytes >= health.sample.total ||
      Date.now() - health.sample.observedAt > 900000 || Date.now() < health.sample.observedAt
    ) blocker = "Need a fresh qualifying stall";
    else {
      const identity = await partialIdentity(settings.staging, active);
      if (!identity) blocker = "Partial missing";
      else {partial = {
          ...identity,
          name: active,
          session: health.sample.session,
          bytes: health.sample.bytes,
        };}
    }
  }
  const search = c.fresh
    ? observation ?? Search.safeParse(
      (await ctx.readModelData("fixture", "evidence")).find((x) => x.name === "hunt-" + target)
        ?.attributes,
    ).data
    : undefined;
  if (c.fresh && (!search || search.query !== c.key || search.target !== target)) return;
  const comparison = search ? compareHunt(search, r, p, occupied) : { rows: [], truncated: false };
  const observedAt = search?.observedAt ?? new Date().toISOString();
  const prior = Hunt.shape.prior.parse(r.rankedReleases ?? []);
  const ifMatch = digest([
    target,
    acquisition,
    policy,
    settings.switching,
    settings.floor,
    r,
    claims,
    pin,
    space,
    partial,
    search,
    comparison,
    blocker,
  ]);
  const hunt = Hunt.parse({
    ...comparison,
    target,
    title,
    active,
    retained: partial?.bytes ?? 0,
    blocker,
    current: pin?.candidate?.name ?? pin?.mode,
    claims,
    attemptsLeft: Math.max(0, p.maxAttempts - attempts),
    maxBytes: p.maxSizeBytes,
    floor: settings.floor,
    acquisition,
    policy,
    ifMatch,
    prior,
    query: c.key,
    edition: search?.edition ?? c.key,
    sources: search?.sources,
    observedAt,
    expires: new Date(Date.parse(observedAt) + 300000).toISOString(),
  });
  const episode = String(r.episodeNumber).padStart(2, "0");
  const query = movie
    ? r.title + (r.year ? " " + r.year : "")
    : r.showName + " " + (r.category === "anime"
      ? r.seasonNumber + "x" + episode
      : "S" + String(r.seasonNumber).padStart(2, "0") + "E" + episode);
  return {
    hunt,
    partial,
    attempts,
    oldHash: r.infoHash,
    pending,
    space,
    query,
    category: movie ? "movies" : String(r.category),
  };
}

export async function huntCommand(
  ctx: Context,
  c: Extract<Intake, { op: "release.review" | "release.apply" }>,
  idle: boolean,
) {
  const settings = ctx.globalArgs.huntSettings;
  if (
    !settings || ctx.globalArgs.storage ||
    ctx.globalArgs.libraryRoot !== ctx.repoDir + "/payload/library" ||
    settings.staging !== ctx.repoDir + "/payload/downloads" || !await bound(ctx.repoDir, c)
  ) throw Error("Wrong fixture");
  const digest = commandDigest(c), name = commandName(c.key), raw = await ctx.readResource(name);
  const prior = raw ? Journal.parse(raw) : undefined;
  if (prior && (prior.digest !== digest || commandDigest(prior.command) !== digest)) {
    throw Error("Conflict");
  }
  if (prior && prior.state !== "reserved") return { dataHandles: [] };
  const save = async (fields: Partial<Journal>) => ({
    dataHandles: [
      await ctx.writeResource(
        "terminalCommand",
        name,
        Journal.parse({
          actor: "terminal",
          at: new Date().toISOString(),
          command: c,
          digest,
          ...fields,
        }),
      ),
    ],
  });
  const reject = (outcome: string, reason = "changed") =>
    save({ state: "rejected", reason: reason as Journal["reason"], outcome });
  if (c.op === "release.review") {
    const review = await inspectHunt(ctx, c, settings);
    return review
      ? save({ state: "review", hunt: review.hunt })
      : reject("No longer here · refresh");
  }
  const choiceName = "release-choice-" + c.target;
  const previous = Choice.safeParse(await ctx.readResource(choiceName)).data;
  if (prior && previous?.key === c.key) {
    return save({
      state: "accepted",
      outcome: "Recovered · " + (previous.candidate?.infoHash ?? previous.mode),
    });
  }
  if (!idle) return reject("Media busy · check transfer before choosing");
  const old = Journal.safeParse(await ctx.readResource(commandName(c.review))).data;
  if (
    old?.command.op !== "release.review" || old.command.key !== c.review ||
    old.command.target !== c.target ||
    !await bound(ctx.repoDir, old.command) || old.digest !== commandDigest(old.command) ||
    old.state !== "review" ||
    !old.hunt || old.hunt.ifMatch !== c.ifMatch || old.hunt.edition !== c.edition
  ) return reject("Review changed");
  const current = await inspectHunt(ctx, old.command, settings);
  if (!current || current.hunt.ifMatch !== c.ifMatch || current.pending) {
    return reject(
      current?.hunt.active ? "Transfer started · review switch" : "Evidence changed · search again",
    );
  }
  const { hunt, partial, attempts, oldHash } = current;
  const picking = c.mode === "choose" || c.mode === "switch";
  const match = hunt.rows.find((x) => x.infoHash === c.infoHash && !x.reasons.length);
  if (
    (picking && (!match || !old.command.fresh || !!hunt.active !== (c.mode === "switch"))) ||
    (!picking && c.infoHash) || c.mode === "hold" && hunt.active ||
    c.mode === "automatic" && !previous ||
    c.mode !== "automatic" && hunt.blocker
  ) return reject(hunt.blocker ?? "Choice unavailable");
  const candidate = match
    ? SelectedCandidate.parse({
      name: match.name,
      infoHash: match.infoHash,
      source: match.source,
      seeders: match.seeders,
      sizeBytes: match.sizeBytes,
      selectedAt: hunt.observedAt,
    })
    : undefined;
  if (candidate) {
    const n = candidate.sizeBytes;
    const others = current.space.filter((x) => x.target !== hunt.target);
    const stage = others.reduce((sum, x) => sum + x.stage, 0);
    const copy = others.reduce((sum, x) => sum + x.copy + x.scratch, 0);
    if (
      capacity(
        await volume(settings.staging, settings.floor),
        await volume(ctx.globalArgs.libraryRoot, settings.floor),
        n + stage,
        n + copy,
        1048576,
      ).some((x) => x.shortfall)
    ) {
      return reject("Hold · insufficient space for staging and verification");
    }
  }
  if (Date.now() >= Date.parse(old.hunt.expires) || Date.now() < Date.parse(old.hunt.observedAt)) {
    return reject("Review expired", "expired");
  }
  const choice = Choice.parse({
    actor: "terminal",
    key: c.key,
    installation: c.installation,
    generation: c.generation,
    target: c.target,
    acquisition: hunt.acquisition,
    policy: hunt.policy,
    evidence: c.ifMatch,
    mode: c.mode,
    candidate,
    attempts,
    edition: c.edition,
    expires: old.hunt.expires,
    partial,
    oldHash: oldHash ?? undefined,
  });
  await save({ state: "reserved" });
  await ctx.writeResource("releaseChoice", choiceName, choice);
  return save({
    state: "accepted",
    outcome: candidate
      ? candidate.name.replace(/\.mkv$/i, "").split("-").at(-1)?.slice(0, 40) +
        " locked · waiting for " + (partial ? "switch" : "submission")
      : c.mode === "hold"
      ? "Held for your choice"
      : "Hoardarr may choose",
  });
}
