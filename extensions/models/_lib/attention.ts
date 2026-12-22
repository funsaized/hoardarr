import { digest } from "./briefs.ts";
import { z } from "npm:zod@4.5.1";
import { catalogEpisodeRevision, comparisonRevision, episodeRevision } from "./episode_revision.ts";
export { episodeRevision };
import { type ShowConfig, TrackedEpisodeList, trackedKey } from "./tracked_tv.ts";
import {
  CatalogIdentity,
  episodeCatalogId,
  identityIndex,
  movieCatalogId,
  seriesCatalogId,
} from "./catalog_identity.ts";
import { invoke, type Runtime } from "./runtime.ts";
import { canResumeTransfer, releaseHold, supersedesSearch } from "./policy.ts";

export const Resolution = z.object({
  action: z.enum(["exclude", "link", "retry", "pause", "resume", "reseed", "recheck"]),
  target: z.string().regex(/^(?:review-tracked-[a-f0-9]{32}-episodes|[me]-[1-9]\d{0,15})$/),
  revision: z.string().min(1).max(80),
  session: z.uuid().optional(),
  control: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  candidate: z.number().int().positive().optional(),
  match: z.number().int().positive().optional(),
});
type Input = z.infer<typeof Resolution>;
type Row = Record<string, unknown>;
type Context = Runtime & {
  globalArgs: {
    trackedShows?: ShowConfig[];
    episodes: string;
    movies: string;
    downloadProvider: string;
    expectedInterface?: string;
    maxMovieAttempts?: number;
    maxEpisodeAttempts?: number;
  };
};
export const OperatorDecision = z.object({
  action: Resolution.shape.action,
  actor: z.literal("owner").optional(),
  session: z.uuid().optional(),
  control: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  target: z.string(),
  revision: z.string(),
  candidate: z.number().optional(),
  match: z.number().optional(),
  at: z.iso.datetime(),
});
export function decisionName(review: string, id: number) {
  return "decision-" + review + "-" + id;
}
/** Read both sets of claims while the coordinator excludes other media writers. */
async function currentItem(ctx: Context, target: string, kind: "movie" | "episode") {
  const catalog = (k: "movie" | "episode") =>
    ctx.readModelData(k === "movie" ? ctx.globalArgs.movies : ctx.globalArgs.episodes, k);
  const rows = await catalog(kind);
  const id = Number(target.slice(2));
  const matches = rows.filter(({ attributes: r }) =>
    (kind === "movie" ? movieCatalogId(r) : episodeCatalogId(r)) === id
  );
  const rec = matches[0]?.attributes;
  if (matches.length !== 1 || !rec || rec.archivedAt) throw Error("Catalog item changed");
  if (rec.wrongDeliveryHash || releaseHold(kind, rec.infoHash, rec.error)) {
    throw Error("Release rejection is pending");
  }
  const hash = typeof rec.infoHash === "string" ? rec.infoHash.toLowerCase() : "";
  const claimed = (value: unknown) =>
    !!hash && typeof value === "string" && value.toLowerCase() === hash;
  if (hash) {
    const other = await catalog(kind === "movie" ? "episode" : "movie");
    if (
      [...rows, ...other].some(({ attributes: r }) =>
        r !== rec && !r.archivedAt && claimed(r.infoHash)
      )
    ) throw Error("Another catalog item claims this release");
  }
  for (const { attributes: attempt } of await ctx.readModelData("pipeline", "releaseSwitch")) {
    if (attempt.phase === "committed" || attempt.phase === "cancelled") continue;
    if (
      attempt.key === target || claimed(attempt.oldHash) ||
      claimed((attempt.candidate as Row)?.infoHash)
    ) {
      throw Error("A release switch is still pending");
    }
  }
  return rec;
}

async function sampleTransfer(ctx: Context, hash: string, seed: boolean) {
  const sample = (await invoke(ctx, "torlink", "sampleTransfers")).find((r) =>
    r.name === "telemetry-current"
  )?.attributes;
  const net = sample?.network as Row | undefined;
  const at = Date.parse(String(sample?.capturedAt)), age = Date.now() - at;
  const transfers = sample?.[seed ? "seeds" : "torrents"] as Row[] | undefined;
  const matches = transfers?.filter((r) => String(r.infoHash ?? r.id).toLowerCase() === hash);
  if (
    !sample || sample.recoveryBlock || !z.uuid().safeParse(sample.telemetrySession).success ||
    net?.online !== true || !net.address || net.interface !== ctx.globalArgs.expectedInterface ||
    !Number.isFinite(age) || age < 0 ||
    age > 15000 ||
    matches?.length !== 1 || matches[0].recovery
  ) throw Error("Transfer or protected connection changed");
  return { at, session: sample.telemetrySession, status: matches[0].status };
}
export async function resolveAttention(
  input: Input,
  ctx: Context,
  recheck: (key: string) => Promise<unknown>,
) {
  const command = Resolution.parse(input);
  const { action, target, revision, candidate, match } = command;
  const reviewing = action === "exclude" || action === "link";
  if (
    reviewing !== target.startsWith("review-tracked-") || reviewing !== (candidate != null) ||
    (action === "link") !== (match != null)
  ) {
    throw Error("Resolution arguments do not match the requested action");
  }
  const owner = crypto.randomUUID();
  await invoke(ctx, "coordinator", "acquire", { owner, operation: "Resolve owner attention" });
  let external = false;
  try {
    const name = decisionName(target, candidate ?? 0);
    const old = (await ctx.readModelData("pipeline", "operatorDecision")).find((r) =>
      r.name === name
    )?.attributes;
    if (
      (action === "exclude" || action === "link") && old?.action === action &&
      old.revision === revision && old.match === match
    ) return { dataHandles: [] };
    if (action === "exclude" || action === "link") {
      const listKey = target.replace(/^review-/, "");
      if (
        !candidate ||
        !ctx.globalArgs.trackedShows?.some((s) => trackedKey(s) + "-episodes" === listKey)
      ) throw Error("Tracked configuration changed");
      const raw = (await ctx.readModelData("tracked-tv", "episodeList")).find((l) =>
        l.name === listKey
      );
      const list = TrackedEpisodeList.parse(raw?.attributes);
      const ep = list.episodes.find((e) => e.id === candidate);
      const review = (await ctx.readModelData("pipeline", "episodeReview")).find((r) =>
        r.name === target
      )?.attributes;
      if (
        !ep || !review || review.resolved || review.provider !== "tvmaze" ||
        review.entityType === "series" || !Array.isArray(review.ids) ||
        !review.ids.includes(candidate) ||
        (action === "exclude" && episodeRevision(list.show.id, ep) !== revision)
      ) throw Error("Episode evidence changed. Refresh the review.");
      // Another tab or the curator may have resolved this candidate after the
      // review was rendered. An old exclusion cannot undo a confirmed link,
      // and linking a still-excluded revision requires new evidence.
      const episodes = (await ctx.readModelData(ctx.globalArgs.episodes, "episode")).map((r) =>
        r.attributes
      );
      if (
        episodes.some((r) => r.tvmazeEpisodeId === candidate) ||
        action === "link" && old?.action === "exclude" &&
          old.revision === episodeRevision(list.show.id, ep)
      ) {
        throw Error("Episode decision changed. Refresh the review.");
      }
      if (action === "link") {
        const sameSeries = (r: Row) =>
          r.tvmazeSeriesId === list.show.id ||
          Boolean(
            list.tracked.tmdbId &&
              (r.showTmdbId === list.tracked.tmdbId ||
                seriesCatalogId(r) === list.tracked.tmdbId) &&
              !r.tvmazeSeriesId,
          );
        const hits = episodes.filter((r) =>
          sameSeries(r) && r.seasonNumber === ep.season && r.episodeNumber === ep.number
        );
        if (!ep.season || !ep.number || hits.length !== 1 || episodeCatalogId(hits[0]) !== match) {
          throw Error("Catalog numbering changed. Refresh the review.");
        }
        const catalogRevision = catalogEpisodeRevision(hits[0]);
        if (revision !== comparisonRevision(list.show, list.tracked.tmdbId, ep, catalogRevision)) {
          throw Error("Episode evidence changed. Refresh the review.");
        }
        const identities = identityIndex(
          (await ctx.readModelData("pipeline", "catalogIdentity")).map((r) =>
            CatalogIdentity.parse(r.attributes)
          ),
        );
        if (hits[0].localId) identities.reserve("episode", "e-" + match, String(hits[0].localId));
        identities.confirm("series", "s-" + seriesCatalogId(hits[0]), {
          provider: "tvmaze",
          value: String(list.show.id),
        });
        identities.confirm("episode", "e-" + match, {
          provider: "tvmaze",
          value: String(candidate),
        });
        await invoke(ctx, ctx.globalArgs.episodes, "linkReviewedTvmaze", {
          catalogRevision,
          id: match,
          series: list.show.id,
          candidate,
          season: ep.season,
          episode: ep.number,
        });
      }
    } else {
      const kind = target.startsWith("m-") ? "movie" : "episode", id = Number(target.slice(2));
      const rec = await currentItem(ctx, target, kind);
      if (action === "retry") {
        const saved = (await ctx.readModelData("pipeline", "searchState")).find((r) =>
          r.name === "searchState-current"
        )?.attributes;
        const key = kind === "movie" ? target : String(id),
          attempts = saved?.attempts as Record<string, Row>;
        const a = attempts?.[key];
        const limit = kind === "movie"
          ? ctx.globalArgs.maxMovieAttempts
          : ctx.globalArgs.maxEpisodeAttempts;
        if (
          !saved || !a || !["wanted", "failed"].includes(String(rec.status)) ||
          supersedesSearch(kind, rec, revision) ||
          rec.status === "failed" &&
            !(limit && typeof rec.attempts === "number" && rec.attempts < limit) ||
          a.searchedAt !== revision ||
          !["provider-error", "authentication-error", "no-match", "no-releases"].includes(
            String(a.outcome),
          )
        ) throw Error("Search evidence changed");
        if (old?.revision === revision && old.action === action) return { dataHandles: [] };
        await ctx.writeResource("searchState", "searchState-current", {
          ...saved,
          attempts: { ...attempts, [key]: { ...a, nextSearchAt: new Date().toISOString() } },
        });
      } else if (action === "recheck") {
        if (
          !ctx.globalArgs.expectedInterface || ctx.globalArgs.downloadProvider !== "torlink" ||
          rec.status !== "downloading" ||
          String(rec.infoHash).toLowerCase() !== revision
        ) throw Error("Transfer identity changed");
        await recheck(target);
      } else {
        if (
          !ctx.globalArgs.expectedInterface || ctx.globalArgs.downloadProvider !== "torlink" ||
          !/^([a-f0-9]{40})$/.test(revision) || String(rec.infoHash).toLowerCase() !== revision
        ) throw Error("Downloader identity changed");
        const seed = action === "reseed";
        if (!canResumeTransfer(rec.status, seed)) throw Error("Transfer phase changed");
        const before = await sampleTransfer(ctx, revision, seed);
        if (
          (command.control && command.control !== digest(["transfer-session", before.session])) ||
          (command.session && command.session !== before.session) ||
          (action === "pause"
            ? (!command.session && !command.control) || before.status !== "downloading"
            : before.status !== "paused")
        ) throw Error("Transfer state changed");
        external = true;
        await invoke(ctx, "download-provider", "invoke", {
          owner,
          operation: "control",
          inputs: { ids: [revision], action: action === "reseed" ? "start-seed" : action },
        });
        // Session-bound terminal actions retain the lease on an uncertain response.
        external = !!command.session || !!command.control;
        const after = await sampleTransfer(ctx, revision, seed);
        if (
          after.at < before.at || after.session !== before.session ||
          (action === "pause"
            ? after.status !== "paused"
            : !["seeding", "queued", "downloading", "completed"].includes(String(after.status)))
        ) throw Error("Downloader did not confirm control");
        external = false;
      }
    }
    return {
      dataHandles: [
        await ctx.writeResource("operatorDecision", name, {
          ...command,
          ...(action === "pause" ? { actor: "owner" } : {}),
          at: new Date().toISOString(),
        }),
      ],
    };
  } finally {
    if (!external) await invoke(ctx, "coordinator", "release", { owner });
  }
}
