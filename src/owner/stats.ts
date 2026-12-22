import { dirname } from "node:path";
import { syncDirectory } from "../../extensions/models/_lib/durable.ts";
import { possessionOf } from "./view.ts";
// Keep only aggregate readings in persistent storage. Individual torrent counters stay in memory.
const minute = 60_000;
const week = 7 * 24 * 60 * minute;
const maxGap = 45_000;
const ranges = { "1h": [60 * minute, 24], "24h": [24 * 60 * minute, 48], "7d": [week, 28] };
export type StatsRange = keyof typeof ranges;
export type StatsMetric = "bytes" | "transfers" | "activeMs" | "coverage" | "summary";
export const validRange = (value: string | null): value is StatsRange =>
  !!value && Object.hasOwn(ranges, value);
export const byteCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

// Times are epoch milliseconds. measuredMs counts time with at least one usable counter, or a
// confirmed idle queue. completeMs excludes intervals with an unknown or reset active counter.
type SampleSlot = [
  from: number,
  to: number,
  bytes: number,
  activeMs: number,
  measuredMs: number,
  completeMs: number,
];
export type Counter = {
  id: string;
  status: string;
  downloadedBytes?: number;
  totalBytes?: number;
  metadataReady?: boolean;
};
type Baseline = { at: number; session: string; rows: Map<string, Counter> };
function share(value: number, from: number, to: number, a: number, b: number) {
  return Math.round(value * ((b - from) / (to - from))) -
    Math.round(value * ((a - from) / (to - from)));
}
export class TransferMeter {
  private prior?: Baseline;
  private slots: SampleSlot[] = [];
  private changed = false;
  private priorText?: string;
  get dirty() {
    return this.changed;
  }
  constructor(private file?: string) {}
  private async existing() {
    if (!this.file) return;
    try {
      const info = await Deno.lstat(this.file);
      if (
        !info.isFile || info.nlink !== 1 || info.size > 4 * 1024 * 1024 ||
        await Deno.realPath(this.file) !== this.file
      ) throw Error("Untrusted transfer history");
      return await Deno.readTextFile(this.file);
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }
  async restore(now = Date.now()) {
    const saved = await this.existing();
    if (saved === undefined) return;
    const data = JSON.parse(saved);
    if (
      data.version !== 1 || !Array.isArray(data.slots) ||
      !data.slots.every((v: number[], i: number) =>
        Array.isArray(v) && v.length === 6 && v.every(byteCount) && v[0] < v[1] && v[1] <= now &&
        (!i || data.slots[i - 1][1] <= v[0]) &&
        v[1] - v[0] <= minute && v[3] <= v[4] && v[5] <= v[4] && v[4] <= v[1] - v[0]
      )
    ) throw Error("Invalid transfer history");
    this.slots = data.slots.filter((s: SampleSlot) => s[1] > now - week && s[1] <= now);
    this.priorText = saved;
  }
  async save() {
    if (!this.file || !this.changed) return;
    const value = JSON.stringify({ version: 1, slots: this.slots });
    this.changed = false;
    try {
      if (await Deno.realPath(dirname(this.file)) !== dirname(this.file)) {
        throw Error("Untrusted transfer directory");
      }
      if (await this.existing() !== this.priorText) {
        throw Error("Transfer history changed since restore");
      }
      const next = this.file + ".new";
      // Never overwrite a stranded partial checkpoint left by an interrupted save.
      const output = await Deno.open(next, { createNew: true, write: true, mode: 0o600 });
      try {
        const data = new TextEncoder().encode(value);
        for (let offset = 0; offset < data.length;) {
          offset += await output.write(data.subarray(offset));
        }
        await output.sync();
      } finally {
        output.close();
      }
      await Deno.rename(next, this.file);
      this.priorText = value;
      await syncDirectory(dirname(this.file));
    } catch (error) {
      this.changed = true;
      throw error;
    }
  }
  observe(at: number, session: unknown, downloads: Counter[], seeds: { id: string }[] = []) {
    if (typeof session !== "string" || !session) {
      this.prior = undefined;
      return;
    }
    const before = this.prior;
    if (before && before.at >= at) return;
    const rows = new Map(downloads.map((row) => [row.id, row]));
    this.prior = { at, session, rows };
    if (!before || session !== before.session || at - before.at > maxGap) return;
    const completed = new Set(seeds.map((row) => row.id));
    const ids = new Set([...before.rows.keys(), ...rows.keys()]);
    let bytes = 0, compared = 0, missing = false;
    for (const id of ids) {
      const old = before.rows.get(id), next = rows.get(id);
      if (old?.status !== "downloading" && next?.status !== "downloading") continue;
      const start = old?.downloadedBytes;
      const end = next?.downloadedBytes ??
        (completed.has(id) || next?.status === "completed" ? old?.totalBytes : undefined);
      if (
        !byteCount(start) || !byteCount(end) || end < start ||
        (old?.metadataReady === false && next?.metadataReady === true && end > 0)
      ) {
        missing = true;
        continue;
      }
      bytes += end - start;
      compared++;
    }
    if (missing && !compared) return;
    const last = this.slots.at(-1);
    if (last && before.at < last[1]) return;
    for (let a = before.at; a < at;) {
      const b = Math.min(at, (Math.floor(a / minute) + 1) * minute);
      let slot = this.slots.at(-1);
      if (!slot || Math.floor(slot[0] / minute) !== Math.floor(a / minute)) {
        slot = [a, a, 0, 0, 0, 0];
        this.slots.push(slot);
      }
      slot[1] = b;
      slot[2] += share(bytes, before.at, at, a, b);
      if (bytes > 0) slot[3] += b - a;
      slot[4] += b - a;
      if (!missing) slot[5] += b - a;
      a = b;
    }
    while (this.slots.length && this.slots[0][1] <= at - week) this.slots.shift();
    this.changed = true;
  }
  readings(start: number, end: number, count: number) {
    const width = (end - start) / count;
    const buckets = Array.from(
      { length: count },
      (_, i) => ({
        start: start + i * width,
        end: start + (i + 1) * width,
        bytes: 0,
        activeMs: 0,
        measuredMs: 0,
        completeMs: 0,
      }),
    );
    for (const [from, to, bytes, activeMs, measuredMs, completeMs] of this.slots) {
      if (to <= start || from >= end) continue;
      for (
        let i = Math.max(0, Math.floor((from - start) / width));
        i < count && buckets[i].start < to;
        i++
      ) {
        const bucket = buckets[i], a = Math.max(from, bucket.start), b = Math.min(to, bucket.end);
        bucket.bytes += share(bytes, from, to, a, b);
        bucket.activeMs += share(activeMs, from, to, a, b);
        bucket.measuredMs += share(measuredMs, from, to, a, b);
        bucket.completeMs += share(completeMs, from, to, a, b);
      }
    }
    return {
      buckets,
      observedSince: this.slots.at(0)?.[0] ?? null,
      lastObserved: this.slots.at(-1)?.[1] ?? null,
    };
  }
}

type Delivery = { id: string; verified?: boolean; at: string; bytes?: number | null };
type Item = {
  id: unknown;
  key?: unknown;
  title?: unknown;
  episodeTitle?: unknown;
  delivered?: unknown;
  verified?: boolean;
  state?: unknown;
  archived?: boolean;
  copyCheck?: { state: string; verifiedAt: string };
  hash?: unknown;
  deliveries?: Delivery[];
};
type Live = {
  id: string;
  title: string;
  seed?: boolean;
  state: string;
  progress?: number;
  bytes?: number;
  total?: number;
};
export function measured(range: StatsRange, meter: TransferMeter, end: number) {
  const [width, count] = ranges[range];
  return meter.readings(end - width, end, count);
}
export function libraryStats(
  range: StatsRange,
  meter: Pick<TransferMeter, "readings">,
  catalog: Item[] | null,
  live: Live[],
  catalogStale: boolean,
  liveStale: boolean,
  end = Date.now(),
  options: {
    receipts?: string[];
    volumeUnavailable?: boolean;
    index?: ReturnType<typeof indexStats>;
  } = {},
) {
  const [width, count] = ranges[range], start = end - width;
  const { buckets: samples, observedSince, lastObserved } = meter.readings(start, end, count);
  const buckets = samples.map((b) => ({
    start: b.start,
    end: b.end,
    bytes: b.measuredMs ? b.bytes : null,
    activeMs: b.measuredMs ? b.activeMs : null,
    transfers: catalog ? 0 : null,
  }));
  const { totalCopies, localCopies, localBytes, missingLocalBytes, byHash, deliveries } =
    options.index ?? indexStats(catalog, options.receipts);
  const recent = [];
  for (const receipt of deliveries) {
    if (receipt.at < start) break;
    if (receipt.at > end) continue;
    const bucket = buckets[Math.min(count - 1, Math.floor((receipt.at - start) / (width / count)))];
    bucket.transfers = (bucket.transfers ?? 0) + 1;
    recent.push(receipt);
  }
  const active = live.filter((r) => !r.seed && r.state === "downloading").map((r) => {
    const item = byHash.get(r.id.toLowerCase());
    return {
      id: String(item?.id ?? r.id),
      key: typeof item?.key === "string" ? item.key : null,
      title: String(item?.title ?? r.title),
      episodeTitle: typeof item?.episodeTitle === "string" ? item.episodeTitle : null,
      phase: r.state,
      bytes: byteCount(r.bytes) ? r.bytes : null,
      totalBytes: byteCount(r.total) ? r.total : null,
      percent: typeof r.progress === "number" && Number.isFinite(r.progress) ? r.progress : null,
    };
  });
  const sum = (key: "bytes" | "activeMs" | "measuredMs" | "completeMs") =>
    samples.reduce((a, b) => a + b[key], 0);
  const sampledMs = sum("measuredMs");
  // The span since the last normal poll is still open. Historical gaps remain visibly partial.
  const closed = lastObserved === null ? end : Math.max(start, Math.min(end, lastObserved));
  return {
    range,
    start,
    end,
    bytes: sampledMs ? sum("bytes") : null,
    activeMs: sampledMs ? sum("activeMs") : null,
    transfers: catalog ? recent.length : null,
    coveragePct: totalCopies && !options.volumeUnavailable
      ? Math.round(100 * localCopies / totalCopies)
      : null,
    localCopies: catalog && !options.volumeUnavailable ? localCopies : null,
    totalCopies: catalog ? totalCopies : null,
    localBytes: catalog && !options.volumeUnavailable && !missingLocalBytes ? localBytes : null,
    verifiedBytes: catalog && recent.every((r) => r.bytes !== null)
      ? recent.reduce((sum, r) => sum + (r.bytes ?? 0), 0)
      : null,
    buckets,
    active,
    recent,
    observedSince,
    sampledMs,
    partialHistory: !sampledMs || closed - start > sum("completeMs") + 2 || end - closed > maxGap,
    catalogStale,
    liveStale,
  };
}
export type LibraryStats = ReturnType<typeof libraryStats>;

export function indexStats(catalog: Item[] | null, receipts?: string[]) {
  const known = new Set(receipts);
  const recent = [];
  let totalCopies = 0, localCopies = 0, localBytes = 0, missingLocalBytes = false;
  const byHash = new Map<string, Item>();
  for (const item of catalog ?? []) {
    // Attention/review rows are separate from the catalog's movie and episode resources.
    if (typeof item.key !== "string" || !Array.isArray(item.deliveries)) continue;
    totalCopies++;
    if (typeof item.hash === "string") byHash.set(item.hash.toLowerCase(), item);
    const onDisk = possessionOf(item) === "verified";
    if (onDisk) {
      localCopies++;
      const receipt = item.deliveries.find((r) =>
        Date.parse(r.at) === Date.parse(item.delivered as string)
      );
      if (byteCount(receipt?.bytes)) localBytes += receipt.bytes;
      else missingLocalBytes = true;
    }
    for (const receipt of item.deliveries) {
      if (
        !known.has(receipt.id) && !receipt.verified &&
        !(item.verified && receipt.at === item.delivered)
      ) continue;
      const at = Date.parse(receipt.at);
      if (!Number.isFinite(at)) continue;
      recent.push({
        id: String(item.id),
        key: item.key,
        title: String(item.title ?? item.key),
        episodeTitle: typeof item.episodeTitle === "string" ? item.episodeTitle : null,
        at,
        bytes: byteCount(receipt.bytes) ? receipt.bytes : null,
        activeMs: null,
      });
    }
  }
  return {
    totalCopies,
    localCopies,
    localBytes,
    missingLocalBytes,
    byHash,
    deliveries: recent.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)),
  };
}
