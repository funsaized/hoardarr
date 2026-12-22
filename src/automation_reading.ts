import { z } from "npm:zod@4.5.1";
import {
  assertAdmission,
  ownershipDirectory,
  readLease,
} from "../extensions/models/_lib/runtime.ts";
import { resolveProviders } from "./providers.ts";
import { Automation } from "./owner_view.ts";
import { effectiveConfiguration } from "./install.ts";
import { assertStorage } from "../extensions/models/_lib/storage.ts";
import { Policy, type RegionalRow, weeklyReading } from "./owner_policy.ts";
import { jsonCommand, queryData } from "./swamp.ts";
import type { Config } from "./config.ts";

// Read effective activation and the installed definition independently. Never serialize configuration.
export async function automationReading(repo: string, config: Config) {
  return (await installationPolicy(repo, config, false)).rules;
}
export async function installationPolicy(repo: string, config: Config, indexed: boolean) {
  const c = await effectiveConfiguration(config);
  const { discovery } = await resolveProviders(c);
  const { globalArguments: g } = await jsonCommand<{ globalArguments: Record<string, unknown> }>([
    "behavior",
    "get",
    "pipeline",
  ], repo);
  const lease = await readLease((await ownershipDirectory(repo)) + "/lease.json");
  let admission = "open";
  try {
    await assertAdmission(repo, !!c.guest);
  } catch (error) {
    admission = error instanceof Error && error.message.startsWith("Admissions inhibited:")
      ? "paused"
      : "unknown";
  }
  const { region, language, limit } = c.interests;
  const now = new Date();
  const storage = c.guest
    ? await assertStorage(c.guest.storage).then(() => "confirmed", () => "unconfirmed")
    : "not-enrolled";
  let weekly, source;
  if (
    c.interests.movies && (g.discoveryModel === "movie-discovery" || c.movieReleaseFeeds?.length)
  ) {
    if (indexed) source = { model: g.discoveryModel, language };
    else {
      const records = await queryData<RegionalRow>(
        repo,
        "(modelName == " + JSON.stringify(g.discoveryModel) +
          ' && specName in ["digitalReleaseMovie","digitalReleaseRun"]) || ' +
          '(modelName == "movie-catalog" && specName == "movie" && "releaseEvidence" in attributes && attributes.releaseEvidence != null)',
        '{"spec":specName,"data":specName == "movie" ? attributes.releaseEvidence : specName == "digitalReleaseRun" ? {"completedAt":attributes.completedAt,"region":attributes.region,"language":attributes.language} : {"region":attributes.region,"discoveredAt":attributes.discoveredAt}}',
      );
      weekly = weeklyReading(records, region, limit, language, now);
    }
  }
  const rules = Automation.parse({
    profile: c.profile,
    scoped: !!(discovery.methods.resolveTitle && discovery.methods.requestTargets),
    storage,
    weekly,
    checkedAt: now.toISOString(),
    downloader: g.downloadProvider,
    agent: c.guest?.inboxAgent ?? (c.guest ? "pi" : "external"),
    enabled: c.schedule.enabled,
    cron: c.schedule.cron,
    admission,
    owner: lease ? (lease.kind ?? "media") + " · " + lease.acquiredAt : null,
    region: c.interests.region,
    movies: g.movieEnabled ?? c.interests.movies,
    limit: c.interests.limit,
    searches: g.episodeSearchLimit,
    downloads: g.episodeDownloadLimit,
    batch: g.batchLimit ?? 100,
    concurrency: c.download.concurrency,
    retryHours: g.episodeRetryHours,
    minimumBytes: c.download.minFreeBytes,
    seedTime: g.seedTime,
    stallMinutes: g.stallMinutes,
    gapMinutes: g.transferSampleMaxGapMinutes,
    graceMinutes: g.metadataGraceMinutes,
    episodeLimit: g.maxEpisodeAttempts,
    movieLimit: g.maxMovieAttempts,
    configured: c.switching,
    installed: g.switchPolicy ?? null,
    nativeReady: !!c.guest && g.downloadProvider === "torlink" &&
      g.expectedInterface === c.guest.vpnInterface && g.stagingRoot === c.paths.staging &&
      g.minFreeBytes === c.download.minFreeBytes,
    local: c.providers.destination === "local",
    remaining: null,
  });
  return Policy.parse({ rules, weekly: source, storage: indexed ? c.guest?.storage : undefined });
}

// History is read only in Automation. Exclude arguments, logs, provider text and service identity.
const workflows = {
  "media": "Media",
  "hoardarr-observation": "Reconciliation",
  "hoardarr-discovery": "Discovery",
  "hoardarr-acquisition": "Acquisition",
  "hoardarr-delivery": "Delivery",
  "hoardarr-recovery": "Recovery",
  "hoardarr-briefs": "Briefs",
  "hoardarr-artwork": "Artwork",
  "hoardarr-transfer-sampling": "Transfer readings",
} as const;
const Attempt = z.object({
  workflowName: z.string(),
  runId: z.uuid(),
  status: z.string().regex(/^[a-z-]{1,32}$/),
  startedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullish(),
});
const ActiveWorkflow = z.object({
  id: z.uuid(),
  runKind: z.literal("workflow"),
  workflowName: z.string(),
  status: z.literal("running"),
  stale: z.boolean(),
  heartbeatAt: z.iso.datetime(),
});
export const AutomationHistory = z.strictObject({
  version: z.literal(1),
  checkedAt: z.iso.datetime(),
  components: z.array(z.strictObject({
    name: z.string(),
    workflow: z.string(),
    run: z.uuid(),
    startedAt: z.iso.datetime(),
    status: z.string(),
    tracking: z.enum(["tracked", "stale", "unconfirmed"]).optional(),
    heartbeatAt: z.iso.datetime().optional(),
    completedAt: z.iso.datetime().nullish(),
    lastSuccess: z.iso.datetime().optional(),
  })).max(Object.keys(workflows).length),
});
export function automationHistory(input: unknown, activity?: unknown) {
  const runs = z.object({ results: z.array(Attempt) }).parse(input).results;
  // An interrupted parent can leave a child marked running in workflow history.
  // A different run of the same workflow cannot confirm this one.
  const tracked = new Map<string, z.infer<typeof ActiveWorkflow>>();
  for (const row of z.object({ runs: z.array(z.unknown()) }).safeParse(activity).data?.runs ?? []) {
    const attempt = ActiveWorkflow.safeParse(row);
    if (attempt.success) tracked.set(attempt.data.id, attempt.data);
  }
  const components = Object.entries(workflows).flatMap(([workflow, name]) => {
    const events = runs.filter((r) => r.workflowName === workflow).sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt)
    );
    if (!events.length) return [];
    const { runId: run, status, startedAt, completedAt } = events[0];
    const lastSuccess = events.flatMap((r) =>
      r.status === "succeeded" && r.completedAt ? [r.completedAt] : []
    ).sort().at(-1);
    const active = tracked.get(run);
    const sameRun = status === "running" && active?.workflowName === workflow &&
      Date.parse(active.heartbeatAt) >= Date.parse(startedAt) &&
      Date.parse(active.heartbeatAt) <= Date.now();
    return [{
      name,
      workflow,
      run,
      status,
      startedAt,
      completedAt,
      lastSuccess,
      tracking: status !== "running"
        ? undefined
        : !sameRun
        ? "unconfirmed"
        : active.stale
        ? "stale"
        : "tracked",
      heartbeatAt: sameRun ? active.heartbeatAt : undefined,
    }];
  });
  return AutomationHistory.parse({ version: 1, checkedAt: new Date().toISOString(), components });
}

export async function recentRuns(repo: string) {
  const history = await jsonCommand(["workflow", "history", "search"], repo);
  const result = automationHistory(history);
  if (!result.components.some((c) => c.status === "running")) return result;
  const activity = await jsonCommand(["run", "history", "--active"], repo).catch(() => null);
  return activity ? automationHistory(history, activity) : result;
}
