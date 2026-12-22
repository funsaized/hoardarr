import { z } from "npm:zod@4.5.1";

const Native = z.object({
  status: z.enum(["downloading", "queued", "paused", "unknown"]),
  recovery: z.enum(["pending", "starting", "isolated"]).optional(),
  block: z.enum(["vpn", "storage", "admissions", "unknown"]).optional(),
  ownerPause: z.iso.datetime().optional(),
});
export const Recovery = z.object({
  state: z.enum(["pending", "starting", "isolated", "admitted", "owner", "paused", "unknown"]),
  block: Native.shape.block,
  ownerPause: Native.shape.ownerPause,
  from: z.number().int().nonnegative().optional(),
  elapsed: z.number().positive().optional(),
});
export const TransferSample = z.object({
  native: Native.optional(),
  hash: z.string().regex(/^[a-f0-9]{40}$/i),
  observedAt: z.number().int().positive(),
  session: z.string().min(1),
  active: z.boolean(),
  networkReady: z.boolean(),
  metadataReady: z.boolean(),
  bytes: z.number().int().nonnegative().optional(),
  total: z.number().int().nonnegative().optional(),
});
const Decision = z.enum([
  "inactive",
  "metadata",
  "metadata-timeout",
  "uncertain",
  "baseline",
  "progress",
  "idle",
  "stall",
]);
export const TransferObservation = z.object({
  sample: TransferSample,
  recovery: Recovery.optional(),
  transitions: z.array(Recovery.extend({ at: z.number(), session: z.string() })).max(16).optional(),
  alternateSearch: z.boolean().optional(),
  decision: Decision,
  lastProgressAt: z.number().optional(),
  metadataMs: z.number().nonnegative().optional(),
  idleMs: z.number().nonnegative(),
  byteRate: z.number().positive().optional(),
  etaSeconds: z.number().nonnegative().optional(),
  events: z.array(
    z.object({
      at: z.number(),
      until: z.number().optional(),
      count: z.number().int().positive().optional(),
      decision: Decision,
    }),
  ).max(8),
});
type Observation = z.infer<typeof TransferObservation>;

export function observeTransfer(
  sample: z.infer<typeof TransferSample>,
  previous: Observation | undefined,
  policy: { stallMs: number; maxGapMs: number; metadataGraceMs?: number },
): Observation {
  const prior = previous?.sample.hash === sample.hash ? previous : undefined;
  if (prior && prior.sample.observedAt >= sample.observedAt) return prior;
  const observation: Observation = {
    sample,
    decision: "baseline",
    idleMs: 0,
    lastProgressAt: prior?.lastProgressAt,
    events: prior?.events ?? [],
  };
  const before = prior?.sample;
  if (
    !sample.active || !sample.networkReady || sample.native?.block || sample.native?.recovery ||
    sample.native && sample.native.status !== "downloading"
  ) observation.decision = "inactive";
  else if (!sample.metadataReady) {
    const elapsed = before ? sample.observedAt - before.observedAt : 0;
    observation.metadataMs =
      before && !before.metadataReady && before.active && before.networkReady &&
        before.session === sample.session && elapsed <= policy.maxGapMs
        ? (prior?.metadataMs ?? 0) + elapsed
        : 0;
    observation.decision = observation.metadataMs >= (policy.metadataGraceMs ?? 30 * 60000)
      ? "metadata-timeout"
      : "metadata";
  } else if (
    sample.bytes === undefined || sample.total !== undefined && sample.bytes > sample.total
  ) observation.decision = "uncertain";
  else if (
    prior && before?.session === sample.session && before.active && before.networkReady &&
    before.metadataReady && prior.decision !== "inactive" && !!before.native === !!sample.native &&
    before.total === sample.total && before.bytes !== undefined && prior.decision !== "uncertain" &&
    sample.observedAt - before.observedAt <= policy.maxGapMs
  ) {
    const elapsed = sample.observedAt - before.observedAt;
    if (sample.bytes < before.bytes) observation.decision = "uncertain";
    else if (sample.bytes === before.bytes) {
      observation.idleMs = prior.idleMs + elapsed;
      observation.decision = observation.idleMs >= policy.stallMs ? "stall" : "idle";
    } else {
      observation.decision = "progress";
      observation.lastProgressAt = sample.observedAt;
      observation.byteRate = 1000 * (sample.bytes - before.bytes) / elapsed;
      if (sample.total !== undefined && sample.total >= sample.bytes) {
        observation.etaSeconds = (sample.total - sample.bytes) / observation.byteRate;
      }
    }
  }
  const n = sample.native;
  if (n) {
    const same = before?.session === sample.session;
    const paused = n.status === "paused";
    const continuing = same &&
      ["pending", "starting", "admitted"].includes(prior?.recovery?.state ?? "");
    const state = n.recovery ??
      (paused ? n.ownerPause ? "owner" : "paused" : continuing && sample.networkReady && !n.block &&
          ["queued", "downloading"].includes(n.status)
        ? "admitted"
        : "unknown");
    const recovery: z.infer<typeof Recovery> = {
      state,
      block: n.block,
      ownerPause: paused ? n.ownerPause : undefined,
    };
    if (same && ["progress", "idle", "stall"].includes(observation.decision)) {
      recovery.from = before.bytes;
      recovery.elapsed = sample.observedAt - before.observedAt;
    }
    observation.recovery = recovery;
    const history = prior?.transitions ?? [], last = history.at(-1);
    observation.transitions = last && same && last.state === state && last.block === n.block &&
        last.ownerPause === recovery.ownerPause
      ? history
      : [
        ...history.slice(-15),
        {
          state,
          block: n.block,
          ownerPause: recovery.ownerPause,
          session: sample.session,
          at: sample.observedAt,
        },
      ];
  }
  const last = observation.events.at(-1);
  if (
    !last || last.decision !== observation.decision || before?.session !== sample.session ||
    sample.observedAt - before.observedAt > policy.maxGapMs
  ) {
    observation.events = [
      ...observation.events.slice(-7),
      { at: sample.observedAt, until: sample.observedAt, count: 1, decision: observation.decision },
    ];
  } else {
    observation.events = [...observation.events.slice(0, -1), {
      ...last,
      until: sample.observedAt,
      count: (last.count ?? 1) + 1,
    }];
  }
  return observation;
}
