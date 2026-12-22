import { Choice } from "./_lib/release_choice.ts";
import { fixtureHunt, HuntInput } from "./_lib/fixture_hunt.ts";
/** Offline demonstration provider. Writes harmless text fixtures, never network traffic. */
import { z } from "npm:zod@4.5.1";
import { createHash } from "node:crypto";
import { fixtureResolve, fixtureTargets } from "./_lib/fixture_request_metadata.ts";
import { ResolutionSchema, ResolveArgs, TargetsArgs, TargetsResult } from "./_lib/requests.ts";
import { Ledger, outstanding } from "./_lib/media_reservation.ts";
import type { Runtime } from "./_lib/runtime.ts";
import { guardedCapacity, Manifest, payloadHold } from "./_lib/reservations.ts";
const Global = z.object({ stagingRoot: z.string() });
const payload = new TextEncoder().encode(
  "Hoardarr fixture: harmless text, not an actual media download.\n",
);
type Context = Partial<Pick<Runtime, "repoDir" | "readModelData">> & {
  signal: AbortSignal;
  globalArgs: z.infer<typeof Global>;
  readResource(name: string): Promise<Record<string, unknown> | null>;
  writeResource(
    spec: string,
    name: string,
    data: Record<string, unknown>,
  ): Promise<{ name: string }>;
};
// Re-read durable space at the point of the fixture write. The provider
// cannot turn a forecast or an interrupted request link into permission.
async function checkStaging(ctx: Context, key: string, hash: string, estimate?: number) {
  if (!ctx.repoDir || !/^\/tmp\/terminal-qa-[\w-]+\/control$/.test(ctx.repoDir)) return;
  if (!ctx.readModelData) throw Error("Hold · storage unavailable");
  const rows = await ctx.readModelData("requests", "reservation");
  if (!rows.length) return;
  if (rows.length !== 1) throw Error("Hold · ambiguous storage");
  const state = Ledger.parse(rows[0].attributes);
  const charge = state.account.charges.find((c) =>
    c.rule && c.target === key && c.actual === undefined
  );
  if (!charge) return;
  const entry = state.space.find((s) =>
    s.target === key && s.phase === "adding" && s.hash === hash
  );
  if (
    !entry || !charge.guard || !charge.requestId || charge.uncertain ||
    ctx.globalArgs.stagingRoot !== ctx.repoDir + "/payload/downloads" ||
    !estimate || estimate !== entry.stage || estimate > charge.reserved ||
    payload.byteLength > estimate
  ) {
    throw Error("Hold · automatic storage reservation changed");
  }
  const hold = await guardedCapacity(
    ctx.globalArgs.stagingRoot,
    ctx.repoDir + "/payload/library",
    charge.guard,
    outstanding(state),
    0,
  );
  if (hold) throw Error(hold);
}
const generic = z.record(z.string(), z.unknown());
async function emit(ctx: Context, name: string, data: Record<string, unknown>) {
  return { dataHandles: [await ctx.writeResource("evidence", name, data)] };
}
type Torrent = {
  infoHash: string;
  name: string;
  kind: string;
  status: string;
  progress: number;
  metadataReady?: boolean;
  downloadedBytes?: number;
  totalBytes?: number;
};
async function torrents(ctx: Context): Promise<Torrent[]> {
  return (await ctx.readResource("fixture-state"))?.torrents as Torrent[] ?? [];
}
const save = (ctx: Context, items: Torrent[]) =>
  ctx.writeResource("evidence", "fixture-state", { torrents: items });
/** Swamp behavior implementing fixture provider operations. */
export const model = {
  type: "@funsaized/hoardarr/fixture",
  version: "2026.12.22.1",
  upgrades: [{
    toVersion: "2026.11.11.4",
    description: "Preserve existing arguments; new native settings are optional or defaulted",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.12.1",
    description: "Add isolated request metadata without changing fixture acquisition state",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.22.1",
    description: "Keep fixture transfers and support release inspection and switching",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }],
  globalArguments: Global,
  resources: {
    requestResolution: {
      schema: ResolutionSchema,
      description: "Offline title candidates",
      lifetime: "30d",
      garbageCollection: 20,
    },
    requestTargets: {
      schema: TargetsResult,
      description: "Offline scoped targets",
      lifetime: "infinite",
      garbageCollection: 20,
    },
    evidence: {
      description: "Offline fixture evidence",
      schema: generic,
      lifetime: "infinite",
      garbageCollection: 50,
    },
  },
  methods: {
    resolveTitle: {
      description: "Resolve fixture movie or series identities",
      arguments: ResolveArgs,
      execute: (args: z.infer<typeof ResolveArgs>, ctx: Context) =>
        fixtureResolve(args, { ...ctx, globalArgs: {} }),
    },
    requestTargets: {
      description: "Expand fixture requests without creating discoveries",
      arguments: TargetsArgs,
      execute: (args: z.infer<typeof TargetsArgs>, ctx: Context) =>
        fixtureTargets(args, { ...ctx, globalArgs: {} }),
    },
    movies: {
      description: "Discover a synthetic demonstration movie.",
      arguments: generic,
      execute: (_args: Record<string, unknown>, ctx: Context) =>
        emit(ctx, "digital-release-movie-1", {
          tmdbId: 1,
          title: "Hoardarr Demo",
          year: 2026,
          releaseDate: "2026-01-01",
          overview: "Synthetic fixture",
          discoveredAt: new Date().toISOString(),
        }),
    },
    episodes: {
      description: "Discover one synthetic demonstration episode.",
      arguments: generic,
      execute: (_args: Record<string, unknown>, ctx: Context) =>
        emit(ctx, "aired-episode-2", {
          tmdbEpisodeId: 2,
          showTmdbId: 1,
          showName: "Hoardarr Fixture Series",
          seasonNumber: 1,
          episodeNumber: 1,
          episodeTitle: "Fixture",
          airDate: "2026-01-01",
          discoveredAt: new Date().toISOString(),
          category: "tv",
        }),
    },
    inspect: {
      kind: "read",
      description: "Report the offline demo environment.",
      arguments: z.object({}),
      execute: (_args: Record<string, never>, ctx: Context) =>
        emit(ctx, "network-current", { ready: true }),
    },
    health: {
      kind: "read",
      description: "Report fixture capabilities.",
      arguments: generic,
      execute: (_args: Record<string, unknown>, ctx: Context) =>
        emit(ctx, "instance-current", {
          ok: true,
          capabilities: ["torrent", "seed-time", "local-payload"],
          serverVersion: "1.10.0",
        }),
    },
    search: {
      description: "Return one deterministic synthetic release for each query.",
      arguments: z.object({
        queries: z.array(z.object({ key: z.string(), query: z.string(), category: z.string() })),
      }),
      execute: (
        args: { queries: { key: string; query: string; category: string }[] },
        ctx: Context,
      ) =>
        emit(ctx, "search-current", {
          queries: args.queries.map((q) => ({
            ...q,
            ok: true,
            results: [{
              infoHash: createHash("sha1").update(q.key).digest("hex"),
              name: `${q.query}.1080p.WEB-DL.mkv`,
              sizeBytes: 64,
              seeders: 10,
              source: "fixture",
            }],
          })),
        }),
    },
    hunt: {
      description:
        "Observe a bounded offline edition without updating acquisition search evidence.",
      arguments: HuntInput,
      execute: async (args: z.infer<typeof HuntInput>, ctx: Context) => {
        const evidence = await fixtureHunt(args, ctx.signal);
        return emit(
          ctx,
          args.title ? "comparison-" + evidence.edition : "hunt-" + args.target,
          evidence,
        );
      },
    },
    inspectPayload: {
      description: "Check offline metadata before any automatic payload write.",
      arguments: Manifest.strip(),
      execute: (args: z.infer<typeof Manifest>, ctx: Context) =>
        emit(ctx, "payload-check", { ...args, hold: payloadHold(args, true), allowed: false }),
    },
    sampleTransfers: {
      description: "Observe a disconnected synthetic stall.",
      arguments: z.object({}),
      execute: async (_: unknown, ctx: Context) =>
        emit(ctx, "telemetry-current", {
          capturedAt: new Date().toISOString(),
          telemetrySession: (await ctx.readResource("fixture-session"))?.session,
          network: { online: true, interface: "fixture0", address: "192.0.2.1" },
          torrents: await torrents(ctx),
          seeds: [],
        }),
    },
    detachStalled: {
      description: "Detach only the exact incomplete synthetic transfer. Preserve its file.",
      arguments: z.object({
        session: z.uuid(),
        id: z.string(),
        name: z.string(),
        downloadedBytes: z.int().nonnegative(),
        interface: z.literal("fixture0"),
      }),
      execute: async (
        a: { session: string; id: string; name: string; downloadedBytes: number },
        ctx: Context,
      ) => {
        const items = await torrents(ctx),
          matches = items.filter((t) => t.infoHash.toLowerCase() === a.id);
        const t = matches[0];
        const detached = matches.length === 1 && t.status === "downloading" &&
          t.metadataReady === true && t.name === a.name &&
          t.downloadedBytes === a.downloadedBytes && a.downloadedBytes < (t.totalBytes ?? 0) &&
          a.session === (await ctx.readResource("fixture-session"))?.session;
        if (detached) await save(ctx, items.filter((x) => x !== t));
        return emit(ctx, "detach-current", { detached });
      },
    },
    add: {
      description: "Create harmless text payloads for the synthetic download identities.",
      arguments: z.object({
        inputs: z.array(
          z.object({ key: z.string(), input: z.string(), seedTime: z.string().optional() }),
        ),
      }),
      execute: async (args: { inputs: { key: string; input: string }[] }, ctx: Context) => {
        const items = await torrents(ctx);
        await Deno.mkdir(ctx.globalArgs.stagingRoot, { recursive: true });
        const queries = (await ctx.readResource("search-current"))?.queries as {
          key: string;
          results: { name: string; infoHash: string; sizeBytes: number }[];
        }[] ?? [];
        const results = [];
        for (const input of args.inputs) {
          const exists = items.find((t) => t.infoHash === input.input);
          let name = exists?.name;
          if (!exists) {
            const pin = ctx.readModelData
              ? (await ctx.readModelData("requests", "releaseChoice")).find((r) =>
                r.name === "release-choice-" + input.key
              )
              : undefined;
            const choice = pin ? Choice.parse(pin.attributes) : undefined;
            const edition = await ctx.readResource(
              choice?.actor === "terminal-owner" && choice.candidate?.infoHash === input.input
                ? "comparison-" + choice.edition
                : "hunt-" + input.key,
            );
            const matches = (edition?.results as
              | { infoHash: string; name: string; sizeBytes: number }[]
              | undefined)?.filter((r) => r.infoHash === input.input);
            const release = matches?.[0] ??
              queries.find((q) => q.key === input.key)?.results.find((r) =>
                r.infoHash === input.input
              );
            name = release?.name;
            if (!name || name.includes("/") || name.includes("\\")) {
              throw new Error(
                "Missing fixture search identity",
              );
            }
            await checkStaging(ctx, input.key, input.input, release?.sizeBytes);
            if (matches?.length && await ctx.readResource("fixture-session")) {
              items.push({
                infoHash: input.input,
                name,
                kind: "torrent",
                status: "downloading",
                progress: 0,
                downloadedBytes: 0,
                totalBytes: matches[0].sizeBytes,
                metadataReady: true,
              });
            } else {
              // Check the exact bytes we are about to write, even on a retried
              // owner Get. Search evidence is an upper bound, never a grant.
              const hold = payloadHold({
                reservation: release?.sizeBytes,
                files: [payload.byteLength],
              }, false);
              if (hold) throw Error(hold);
              await Deno.writeFile(
                `${ctx.globalArgs.stagingRoot}/${name}`,
                payload,
                { createNew: true },
              );
              items.push({
                infoHash: input.input,
                name,
                kind: "seed",
                status: "seed-stopped",
                progress: 100,
              });
            }
          }
          results.push({
            key: input.key,
            id: input.input,
            ok: true,
            outcome: exists ? "duplicate" : "added",
            error: null,
          });
        }
        await save(ctx, items);
        return emit(ctx, "operation-add", { results });
      },
    },
    sync: {
      description: "Observe synthetic download state.",
      arguments: z.object({}),
      execute: async (_args: Record<string, never>, ctx: Context) =>
        emit(ctx, "snapshot-current", { torrents: await torrents(ctx) }),
    },
    control: {
      description: "Detach synthetic torrent metadata without deleting payloads.",
      arguments: z.object({ ids: z.array(z.string()), action: z.literal("remove") }),
      execute: async (args: { ids: string[] }, ctx: Context) => {
        await save(ctx, (await torrents(ctx)).filter((t) => !args.ids.includes(t.infoHash)));
        return emit(ctx, "operation-control", {
          results: args.ids.map((id) => ({ id, ok: true, outcome: "removed" })),
        });
      },
    },
  },
};
