import { z } from "npm:zod@4.5.1";
import { assertLease, invoke, recordExternalIntent, type Runtime } from "./runtime.ts";
import { partialIdentity, payloadName } from "./switch_release.ts";

export const MetadataRetry = z.object({
  kind: z.enum(["movie", "episode"]),
  id: z.number().int().positive(),
  hash: z.string().regex(/^[a-f0-9]{40}$/),
  until: z.iso.datetime(),
  pending: z.boolean(),
});
type Retry = z.infer<typeof MetadataRetry>;
type Options = {
  expectedInterface?: string;
  movies: string;
  episodes: string;
  stagingRoot?: string;
};

export function cooledHashes(value: unknown, now = Date.now()) {
  const times = z.record(z.string(), z.iso.datetime()).parse(value ?? {});
  return Object.keys(times).filter((hash) => Date.parse(times[hash]) > now);
}

async function reading(ctx: Runtime, opts: Options) {
  const records = await invoke(ctx, "torlink", "sampleTransfers");
  const snapshot = z.object({
    capturedAt: z.iso.datetime(),
    telemetrySession: z.uuid(),
    network: z.object({
      interface: z.string().nullable(),
      address: z.string().nullable(),
      online: z.boolean(),
    }),
    torrents: z.array(
      z.object({
        infoHash: z.string(),
        name: z.string().optional(),
        status: z.string(),
        metadataReady: z.boolean().optional(),
        downloadedBytes: z.number().optional(),
      }),
    ),
    seeds: z.array(z.object({ id: z.string() })),
  }).parse(records.find((r) => r.name === "telemetry-current")?.attributes);
  const age = Date.now() - Date.parse(snapshot.capturedAt);
  if (
    !opts.expectedInterface || age < 0 || age > 15000 || !snapshot.network.online ||
    !snapshot.network.address ||
    snapshot.network.interface !== opts.expectedInterface
  ) throw Error("Metadata retry requires a fresh VPN-bound queue reading");
  return snapshot;
}

// A journal survives a lost downloader acknowledgement. Only confirmed absence releases the catalog claim.
export async function finishMetadataRetry(
  ctx: Runtime,
  owner: string,
  opts: Options,
  retry: Retry,
) {
  await assertLease(ctx.repoDir, owner);
  const live = await reading(ctx, opts);
  const absent = !live.torrents.some((t) => t.infoHash === retry.hash) &&
    !live.seeds.some((s) => s.id === retry.hash);
  if (absent) {
    await invoke(ctx, retry.kind === "movie" ? opts.movies : opts.episodes, "parkMetadata", {
      id: retry.id,
      hash: retry.hash,
      until: retry.until,
    });
  }
  await ctx.writeResource("metadataRetry", "metadata-retry-current", { ...retry, pending: false });
  return absent;
}

export async function detachEmptyMetadata(
  ctx: Runtime,
  owner: string,
  opts: Options,
  retry: Retry,
  session: string,
) {
  if (!opts.stagingRoot) return;
  await assertLease(ctx.repoDir, owner);
  const live = await reading(ctx, opts);
  const old = live.torrents.find((t) => t.infoHash === retry.hash);
  if (
    live.telemetrySession !== session || old?.status !== "downloading" ||
    old.metadataReady !== false ||
    old.downloadedBytes !== 0 || !old.name || !payloadName(old.name) ||
    live.seeds.some((s) => s.id === retry.hash) || await partialIdentity(opts.stagingRoot, old.name)
  ) return;
  await ctx.writeResource("metadataRetry", "metadata-retry-current", retry);
  await recordExternalIntent(ctx.repoDir, owner, "torlink.detachStalled");
  await invoke(ctx, "torlink", "detachStalled", {
    id: retry.hash,
    name: old.name,
    session,
    interface: opts.expectedInterface,
    downloadedBytes: 0,
    metadataMissing: true,
  });
  if (await finishMetadataRetry(ctx, owner, opts, retry)) {
    return new Set([...live.torrents.map((t) => t.infoHash), ...live.seeds.map((s) => s.id)]);
  }
}
