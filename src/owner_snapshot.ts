/** The command socket uses Swamp's last telemetry, with its original time. Never poll a provider. */
import { span } from "./owner_trace.ts";
import { z } from "npm:zod@4.5.1";
import { transfers } from "../deploy/board/service.ts";
import {
  TransferObservation,
  TransferSample,
} from "../extensions/models/_lib/transfer_observation.ts";
import { jsonCommand, queryData } from "./swamp.ts";

const entry = z.object({
  status: z.string(),
  name: z.string().optional(),
  metadataReady: z.boolean().optional(),
  downloadedBytes: z.number().int().nonnegative().optional(),
  totalBytes: z.number().int().nonnegative().optional(),
  recovery: z.enum(["pending", "starting", "isolated"]).optional(),
});
const hash = z.string().regex(/^[a-f0-9]{40}$/i);
const snapshot = z.object({
  capturedAt: z.iso.datetime(),
  telemetrySession: z.uuid().optional(),
  torrents: z.array(entry.extend({ infoHash: hash })),
  seeds: z.array(entry.extend({ id: hash })).default([]),
  recoveryBlock: z.enum(["vpn", "storage", "admissions"]).optional(),
});
export function savedTransfers(value: unknown, maxAge: number, now = Date.now()) {
  const data = snapshot.safeParse(value).data;
  const observed = data ? Date.parse(data.capturedAt) : null;
  const reading = {
    observed,
    changed: null,
    revision: null,
    refreshing: false,
    source: "saved" as const,
    stale: observed === null || observed > now || now - observed > maxAge,
  };
  return {
    reading,
    rows: data
      ? transfers(
        data.torrents.map(({ infoHash: id, name, ...e }) => ({
          id,
          name: name || "Unnamed transfer",
          ...e,
          progress: e.downloadedBytes != null && e.totalBytes
            ? Math.min(100, 100 * e.downloadedBytes / e.totalBytes)
            : undefined,
        })),
        data.seeds.map((s) => ({ ...s, name: s.name || "Unnamed seed" })),
        [],
        data.recoveryBlock,
        data.telemetrySession,
      )
      : [],
  };
}
export async function commandTransfers(repo: string, native: boolean, gapMinutes: number) {
  const done = span("agent");
  const rows = native
    ? await queryData(repo, 'specName == "telemetry" && name == "telemetry-current"', "attributes")
    : [];
  done?.({ rows: rows.length });
  return savedTransfers(rows.length === 1 ? rows[0] : null, gapMinutes * 60000);
}

// A sequence number shows which samples share a downloader session without publishing its token.
export const SampleQuery = z.strictObject({ subject: z.string().regex(/^[me]-[1-9][0-9]{0,15}$/) });
export const SampleHistory = z.strictObject({
  version: z.literal(1),
  subject: SampleQuery.shape.subject,
  checkedAt: z.iso.datetime(),
  rows: z.array(
    TransferObservation.omit({ sample: true, events: true }).extend({
      sample: TransferSample.omit({ session: true }).strict().extend({
        sequence: z.number().int().positive(),
      }),
    }).strict(),
  ).max(30),
});
export function sampleHistory(subject: string, values: unknown[]) {
  const sessions = new Map<string, number>();
  const rows = values.slice(0, 30).map((value) => {
    const { sample, events: _, ...reading } = TransferObservation.parse(value);
    const { session, ...data } = sample;
    if (!sessions.has(session)) sessions.set(session, sessions.size + 1);
    return { ...reading, sample: { ...data, sequence: sessions.get(session) } };
  });
  return SampleHistory.parse({ version: 1, subject, checkedAt: new Date().toISOString(), rows });
}
export async function readSamples(repo: string, raw: unknown) {
  const { subject } = SampleQuery.parse(raw);
  const name = "transfer-health-" + (subject.startsWith("m-") ? "movie-" : "episode-") +
    subject.slice(2);
  const { results } = await jsonCommand<{ results: unknown[] }>([
    "data",
    "query",
    'version >= 0 && modelName == "pipeline" && specName == "transferObservation" && name == ' +
    JSON.stringify(name),
    "--select",
    "attributes",
    "--sort",
    "createdAt:desc",
    "--limit",
    "30",
  ], repo);
  return sampleHistory(subject, results);
}
