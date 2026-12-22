import { allowed, type Choice, choices, excluded, installedChoice } from "./release_choice.ts";
import { episodePolicy, moviePolicy, type Policy } from "./policy.ts";
import { capacity, volume } from "./reservations.ts";
import { episodeCoverage } from "./episode_identity.ts";
import { z } from "npm:zod@4.5.1";
import {
  advanceSwitch,
  alternate,
  needsCandidateRefresh,
  partialIdentity,
  payloadName,
  refreshedCandidate,
  ReleaseSwitch,
  retainPartial,
  type Switch,
  SwitchPolicy,
} from "./switch_release.ts";
import { assertLease, invoke, recordExternalIntent, type Runtime } from "./runtime.ts";
import { episodeCatalogId, movieCatalogId } from "./catalog_identity.ts";
import { TransferObservation } from "./transfer_observation.ts";

type Options = {
  policy: z.infer<typeof SwitchPolicy>;
  expectedInterface: string;
  stagingRoot: string;
  minFreeBytes: number;
  maxGapMs: number;
  seedTime: string;
  movies: string;
  episodes: string;
  libraryRoot?: string;
  fixture?: boolean;
  installation?: string;
  policies?: { movie: Policy; episode: Policy };
  movieLimit: number;
  episodeLimit: number;
};
const Snapshot = z.object({
  capturedAt: z.iso.datetime(),
  telemetrySession: z.uuid(),
  recoveryBlock: z.string().optional(),
  network: z.object({
    online: z.boolean(),
    interface: z.string().nullable(),
    address: z.string().nullable(),
  }),
  torrents: z.array(
    z.object({
      infoHash: z.string(),
      name: z.string(),
      status: z.string(),
      metadataReady: z.boolean().optional(),
      downloadedBytes: z.number().optional(),
      totalBytes: z.number().optional(),
    }),
  ),
  seeds: z.array(z.object({ id: z.string(), name: z.string(), status: z.string() })),
});
export async function switchReleases(ctx: Runtime, owner: string, opts: Options) {
  await assertLease(ctx.repoDir, owner);
  const prior = (await ctx.readModelData("pipeline", "releaseSwitch")).map((r) =>
    ReleaseSwitch.parse(r.attributes)
  );
  const pending = prior.filter((r) => !["cancelled", "committed"].includes(r.phase));
  if (!pending.length && (!opts.policy.enabled || !opts.policy.titles.length)) return;
  const pins = opts.fixture ? await choices(ctx) : new Map<string, Choice>();
  for (const pin of pins.values()) {
    if (pin.actor === "terminal-owner" && !installedChoice(pin, opts.installation)) {
      throw Error("Switch ownership changed");
    }
  }
  const keyed = new Map<string, Record<string, unknown>>();
  for (const [name, kind] of [[opts.movies, "movie"], [opts.episodes, "episode"]]) {
    for (const { attributes: r } of await ctx.readModelData(name, kind)) {
      keyed.set(kind === "movie" ? "m-" + movieCatalogId(r) : "e-" + episodeCatalogId(r), r);
    }
  }
  async function sample() {
    await assertLease(ctx.repoDir, owner);
    const records = await invoke(ctx, opts.fixture ? "fixture" : "torlink", "sampleTransfers");
    const reading = Snapshot.parse(records.find((r) => r.name === "telemetry-current")?.attributes);
    const age = Date.now() - Date.parse(reading.capturedAt);
    if (
      age < 0 || age > 15000 || reading.recoveryBlock || !reading.network.online ||
      !reading.network.address ||
      reading.network.interface !== opts.expectedInterface
    ) {
      throw new Error("Release switch requires fresh downloader and VPN readings");
    }
    return reading;
  }
  const available = async () => {
    if (opts.fixture) return (await volume(opts.stagingRoot, opts.minFreeBytes)).free;
    const records = await invoke(ctx, "staging-disk", "check");
    const result = records.find((r) => r.attributes.path === opts.stagingRoot);
    return z.number().int().nonnegative().parse(result?.attributes.availableBytes);
  };
  const observations = new Map(
    (await ctx.readModelData("pipeline", "transferObservation")).map(
      (r) => [r.name, TransferObservation.parse(r.attributes)],
    ),
  );
  for (
    const key of new Set([
      ...pending.map((r) => r.key),
      ...opts.policy.enabled ? opts.policy.titles : [],
    ])
  ) {
    const row = keyed.get(key);
    if (!row) continue;
    const movie = key.startsWith("m-"),
      id = Number(key.slice(2)),
      catalog = movie ? opts.movies : opts.episodes;
    const foreign = [...keyed].filter(([k]) => k !== key).map(([, v]) => v);
    const claims = new Set(
      foreign.flatMap((r) => typeof r.infoHash === "string" ? [r.infoHash.toLowerCase()] : []),
    );
    for (const attempt of pending) {
      if (attempt.key === key) continue;
      claims.add(attempt.oldHash);
      claims.add(attempt.candidate.infoHash);
    }
    const pin: Choice | undefined = pins.get(key);
    for (const [target, chosen] of pins) {
      if (target !== key && chosen.candidate) claims.add(chosen.candidate.infoHash);
    }
    const blocked = new Set(claims);
    const safeSpace = async (n: number) => {
      if (await available() < opts.minFreeBytes + n) return false;
      if (!opts.libraryRoot) return !pin;
      return capacity(
        await volume(opts.stagingRoot, opts.minFreeBytes),
        await volume(opts.libraryRoot, opts.minFreeBytes),
        n,
        n,
        1048576,
      ).every((d) => !d.shortfall);
    };
    const policy = movie
      ? opts.policies?.movie ?? moviePolicy
      : opts.policies?.episode ?? episodePolicy;
    const permits = () =>
      !pin || pin.mode === "switch" && pin.oldHash === row.infoHash && allowed(pin, row, policy);

    const covers = (name: unknown) =>
      movie || typeof name === "string" && episodeCoverage(name, row).kind === "exact";
    const ranked = z.array(z.record(z.string(), z.unknown())).parse(row.rankedReleases ?? [])
      .filter((release) => covers(release.name));
    const maxAttempts = movie ? opts.movieLimit : opts.episodeLimit;
    // The allowlist controls new switches. The exact saved attempt can
    // finish after a policy change, subject to the active safety checks.
    const withinLimit = Number(row.attempts) < maxAttempts - 1;
    for (
      const [hash, until] of Object.entries(
        z.record(z.string(), z.string()).parse(row.stalledReleases ?? {}),
      )
    ) {
      if (Date.parse(until) > Date.now()) blocked.add(hash);
    }
    for (
      const rejection of z.array(z.object({ infoHash: z.string() })).parse(
        row.rejectedReleases ?? [],
      )
    ) blocked.add(rejection.infoHash.toLowerCase());
    let journal = pending.find((r) => r.key === key);
    let phase = journal?.phase;
    const save = async (s: Switch) => {
      phase = s.phase;
      await ctx.writeResource("releaseSwitch", "switch-" + key, s);
    };
    if (journal && journal.choiceKey !== pin?.key) continue;
    if (!journal) {
      if (!permits() || opts.fixture && !pin) continue;
      if (
        row.status !== "downloading" || typeof row.infoHash !== "string" ||
        blocked.has(row.infoHash.toLowerCase()) || !withinLimit
      ) continue;
      const health = observations.get("transfer-health-" + (movie ? "movie-" : "episode-") + id);
      if (
        health?.decision !== "stall" || health.sample.hash !== row.infoHash ||
        health.sample.bytes === undefined ||
        Date.now() - health.sample.observedAt > opts.maxGapMs ||
        Date.now() < health.sample.observedAt
      ) continue;
      const snap = await sample();
      const old = snap.torrents.find((r) => r.infoHash === row.infoHash);
      if (
        !old || !payloadName(old.name) || old.status !== "downloading" ||
        old.downloadedBytes !== health.sample.bytes || !old.metadataReady ||
        snap.telemetrySession !== health.sample.session || !health.sample.active ||
        !health.sample.networkReady ||
        !health.sample.metadataReady || !old.totalBytes || old.totalBytes !== health.sample.total ||
        health.sample.bytes >= old.totalBytes || foreign.some((r) =>
          r.releaseName === old.name && !r.localCleanedAt
        )
      ) continue;
      for (const r of snap.torrents) blocked.add(r.infoHash.toLowerCase());
      for (const r of snap.seeds) blocked.add(r.id.toLowerCase());
      const candidate = pin
        ? pin.candidate
        : alternate(ranked, blocked, Date.now(), opts.policy.candidateMaxAgeHours);
      if (
        !candidate || !covers(old.name) || !covers(candidate.name) ||
        blocked.has(candidate.infoHash) ||
        candidate.infoHash === old.infoHash || !await safeSpace(candidate.sizeBytes)
      ) continue;
      const partial = await partialIdentity(opts.stagingRoot, old.name);
      if (!partial && health.sample.bytes > 0) continue;
      if (
        pin &&
        (!pin.partial || pin.partial.name !== old.name ||
          pin.partial.session !== health.sample.session ||
          pin.partial.bytes !== health.sample.bytes || pin.partial.dev !== partial?.dev ||
          pin.partial.ino !== partial?.ino)
      ) continue;
      const now = new Date().toISOString();
      journal = ReleaseSwitch.parse({
        key,
        attemptId: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        owner,
        phase: "planned",
        oldHash: row.infoHash,
        oldName: old.name,
        bytes: health.sample.bytes,
        total: old.totalBytes,
        session: snap.telemetrySession,
        partial,
        candidate,
        choiceKey: pin?.key,
      });
      await save(journal);
    }
    if (claims.has(journal.oldHash) || claims.has(journal.candidate.infoHash)) continue;
    if (
      !pin && withinLimit &&
      needsCandidateRefresh(journal, Date.now(), opts.policy.candidateMaxAgeHours)
    ) {
      const live = await sample();
      const liveHashes = new Set([
        ...live.torrents.map((r) => r.infoHash),
        ...live.seeds.map((r) => r.id),
      ]);
      if (!liveHashes.has(journal.oldHash) && !liveHashes.has(journal.candidate.infoHash)) {
        const excluded = new Set([...blocked, ...liveHashes, journal.oldHash]);
        const refreshed = refreshedCandidate(
          journal,
          ranked,
          excluded,
          Date.now(),
          opts.policy.candidateMaxAgeHours,
        );
        if (refreshed) {
          journal = { ...journal, candidate: refreshed, updatedAt: new Date().toISOString() };
          await save(journal);
        }
      }
    }
    const j = journal, candidate = j.candidate;
    if (row.infoHash === candidate.infoHash && row.lastSwitch === j.attemptId) {
      await save({ ...j, phase: "committed", updatedAt: new Date().toISOString() });
      return;
    }
    if (row.infoHash !== j.oldHash) throw new Error("Release switch lost catalog ownership");
    if (row.status !== "downloading" || row.transferredAt) {
      await save({ ...j, phase: "cancelled", updatedAt: new Date().toISOString() });
      return;
    }
    if (!covers(candidate.name) || pin && pin.candidate?.infoHash !== candidate.infoHash) continue;
    await advanceSwitch(j, {
      save,
      read: async () => {
        const snap = await sample();
        const before = snap.torrents.filter((r) => r.infoHash.toLowerCase() === j.oldHash);
        const after = snap.torrents.filter((r) => r.infoHash.toLowerCase() === candidate.infoHash);
        const seeds = snap.seeds.filter((r) => r.id.toLowerCase() === candidate.infoHash);
        if (
          before.length > 1 || after.length + seeds.length > 1 ||
          seeds.length && phase === "adding" ||
          after.length && phase === "adding" &&
            (after[0].name !== candidate.name || snap.telemetrySession !== j.session ||
              pin && (!after[0].metadataReady || after[0].totalBytes !== candidate.sizeBytes))
        ) throw Error("Ambiguous switch observation");
        if (pin && ["retained", "adding"].includes(phase ?? "")) {
          await retainPartial(opts.stagingRoot, j);
          const file = await Deno.lstat(opts.stagingRoot + "/.hoardarr-retained/" + j.attemptId);
          if (!file.isFile || file.nlink !== 1 || file.size !== j.bytes) {
            throw Error("Retained file changed");
          }
        }
        const old = before[0];
        const same = old?.status === "downloading" && old.name === j.oldName && old.metadataReady &&
          old.downloadedBytes === j.bytes && snap.telemetrySession === j.session &&
          !!old.totalBytes && old.totalBytes > j.bytes &&
          (j.total === undefined || j.total === old.totalBytes) &&
          !snap.seeds.some((r) => r.id.toLowerCase() === j.oldHash);
        const conflict = snap.torrents.some((r) =>
          r.infoHash !== j.oldHash && r.infoHash !== candidate.infoHash && r.name === j.oldName
        ) || snap.seeds.some((r) =>
          r.id !== j.oldHash && r.id !== candidate.infoHash && r.name === j.oldName
        );
        if (conflict) {
          throw new Error("Staging payload is also referenced by another torrent");
        }
        return {
          old: same
            ? "active"
            : old || snap.seeds.some((r) =>
                r.id.toLowerCase() === j.oldHash
              )
            ? "changed"
            : "absent",
          alternate: after.length + seeds.length === 1,
          eligible: withinLimit && permits() && !excluded(row, candidate.infoHash) &&
            snap.telemetrySession === j.session && Date.parse(candidate.selectedAt) <= Date.now() &&
            (Date.now() - Date.parse(candidate.selectedAt)) <=
              opts.policy.candidateMaxAgeHours * 3600000 &&
            await safeSpace(candidate.sizeBytes),
        };
      },
      detach: async () => {
        if (opts.fixture) {
          await invoke(ctx, "requests", "reserveMedia", {
            owner,
            operation: "check",
            items: [{ target: key, hash: candidate.infoHash }],
          });
          if (await partialIdentity(opts.stagingRoot, candidate.name)) return false;
        }
        const current = await partialIdentity(opts.stagingRoot, j.oldName);
        if (current?.ino !== j.partial?.ino || current?.dev !== j.partial?.dev) return false;
        if (pin) {
          const stat = await Deno.lstat(opts.stagingRoot + "/" + j.oldName);
          if (!stat.isFile || stat.nlink !== 1 || stat.size !== j.bytes) return false;
        }
        await recordExternalIntent(ctx.repoDir, owner, "torlink.detachStalled");
        const r = await invoke(ctx, opts.fixture ? "fixture" : "torlink", "detachStalled", {
          id: j.oldHash,
          name: j.oldName,
          session: j.session,
          downloadedBytes: j.bytes,
          interface: opts.expectedInterface,
        });
        return r.find((r) => r.name === "detach-current")?.attributes.detached === true;
      },
      retain: async () => {
        await assertLease(ctx.repoDir, owner);
        await retainPartial(opts.stagingRoot, j);
      },
      add: async () => {
        const r = await invoke(ctx, "download-provider", "invoke", {
          owner,
          operation: "add",
          inputs: {
            inputs: [{
              key,
              input: candidate.magnet ?? candidate.infoHash,
              seedTime: opts.seedTime,
            }],
          },
          tolerateFailure: false,
        });
        if (r.find((r) => r.name === "result-current")?.attributes.ok !== true) {
          throw new Error("Alternate add requires reconciliation");
        }
      },
      commit: async () => {
        await invoke(ctx, catalog, "commitAlternate", {
          id,
          oldHash: j.oldHash,
          newHash: candidate.infoHash,
          candidate,
          attemptId: j.attemptId,
          nextEligibleAt: new Date(Date.now() + opts.policy.cooldownHours * 3600000).toISOString(),
        });
      },
    });
    // Read catalog ownership again on the next run before considering another title.
    return;
  }
}
