import { createHash } from "node:crypto";
import { z } from "npm:zod@4.5.1";
import type { LibraryStats, StatsMetric, StatsRange } from "./owner/stats.ts";

type Reading = Pick<
  LibraryStats,
  | "range"
  | "start"
  | "end"
  | "bytes"
  | "transfers"
  | "activeMs"
  | "localBytes"
  | "localCopies"
  | "totalCopies"
  | "coveragePct"
  | "verifiedBytes"
  | "sampledMs"
  | "observedSince"
  | "partialHistory"
  | "catalogStale"
  | "liveStale"
>;
const quantity = z.int().nonnegative();
const field = quantity.nullable();
const Reading = z.strictObject({
  range: z.enum(["1h", "24h", "7d"]),
  start: quantity,
  end: quantity,
  bytes: field,
  transfers: field,
  activeMs: field,
  localBytes: field,
  localCopies: field,
  totalCopies: field,
  coveragePct: field,
  verifiedBytes: field,
  sampledMs: quantity,
  observedSince: field,
  partialHistory: z.boolean(),
  catalogStale: z.boolean(),
  liveStale: z.boolean(),
});

export async function terminalStats(range: StatsRange, directory: string): Promise<Reading> {
  const meta = await Deno.lstat(directory);
  if (
    !meta.isDirectory || meta.uid !== Deno.uid() || meta.mode! & 0o077 ||
    await Deno.realPath(directory) !== directory
  ) throw Error("Untrusted stats directory");
  const path = directory + "/command.sock";
  const socket = await Deno.lstat(path);
  if (!socket.isSocket || socket.uid !== meta.uid || socket.mode! & 0o077) {
    throw Error("Untrusted stats socket");
  }
  const conn = await Deno.connect({ transport: "unix", path });
  const timeout = setTimeout(() => {
    try {
      conn.close();
    } catch { /* already closed */ }
  }, 8000);
  try {
    const packet = new TextEncoder().encode(
      JSON.stringify({
        v: 2,
        op: "library.stats",
        input: { range, summary: true },
      }) + "\n",
    );
    for (let p = 0; p < packet.length;) p += await conn.write(packet.subarray(p));
    const buf = new Uint8Array(16000);
    let n = 0;
    while (n < buf.length) {
      const len = await conn.read(buf.subarray(n));
      if (len === null) break;
      n += len;
      if (buf[n - 1] === 10) {
        const value = Reading.parse(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, n))),
        );
        if (value.range !== range || value.end <= value.start) throw Error("Invalid stats period");
        return value;
      }
    }
    throw Error("Incomplete stats response");
  } finally {
    clearTimeout(timeout);
    try {
      conn.close();
    } catch { /* timeout */ }
  }
}
export async function readLibraryStats(
  range: StatsRange,
  localRepo?: string,
): Promise<Reading> {
  if (localRepo) {
    const suffix = createHash("sha256").update(await Deno.realPath(localRepo)).digest("hex").slice(
      0,
      12,
    );
    return await terminalStats(range, "/tmp/hoardarr-" + Deno.uid() + "-" + suffix);
  }
  return await terminalStats(range, "/run/hoardarr-terminal");
}

export function statsAnswer(reading: Reading, metric: StatsMetric) {
  const labels = { "1h": "past hour", "24h": "past 24 hours", "7d": "past seven days" };
  const parts: string[] = [];
  const number = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
  const bytes = (n: number) => {
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) {
      n /= 1024;
      i++;
    }
    return number.format(n) + " " + units[i];
  };
  if (metric === "summary" || metric === "transfers") {
    parts.push(
      reading.transfers !== null
        ? "The catalog recorded " + reading.transfers + " verified " +
          (reading.transfers === 1 ? "delivery" : "deliveries") + " in the " +
          labels[reading.range] + "."
        : "Delivery history is loading.",
    );
  }
  if (metric === "summary" || metric === "bytes") {
    parts.push(
      reading.bytes !== null
        ? "The downloader received " + bytes(reading.bytes) + " during observed intervals in the " +
          labels[reading.range] + "."
        : "Received-byte observations are unavailable for the " + labels[reading.range] + ".",
    );
  }
  if (metric === "summary" || metric === "activeMs") {
    parts.push(
      reading.activeMs !== null
        ? "Transfers made progress during " + (reading.activeMs > 0 && reading.activeMs < 60000
          ? number.format(reading.activeMs / 1000) + " seconds"
          : number.format(reading.activeMs / 60000) + " minutes") +
          " of sampled intervals in the " + labels[reading.range] + "."
        : "Active-time observations are unavailable for the " + labels[reading.range] + ".",
    );
  }
  if (metric === "summary" || metric === "coverage") {
    parts.push(
      reading.totalCopies === null
        ? "Library coverage is loading."
        : reading.localCopies === null
        ? "Storage is unconfirmed. Current library coverage is unknown."
        : reading.totalCopies === 0
        ? "The catalog has no movie or episode records."
        : "The catalog lists " + reading.localCopies + " of " + reading.totalCopies +
          " movie and episode copies on disk (" + reading.coveragePct + "%)" +
          (reading.localBytes === null ? "" : ", totaling " + bytes(reading.localBytes)) + ".",
    );
  }
  if (
    reading.partialHistory && reading.sampledMs && ["summary", "bytes", "activeMs"].includes(metric)
  ) parts.push("Downloader samples cover part of this period.");
  if (reading.liveStale && ["summary", "bytes", "activeMs"].includes(metric)) {
    parts.push("The latest downloader reading is unavailable.");
  }
  if (
    reading.catalogStale && reading.transfers !== null &&
    ["summary", "coverage", "transfers"].includes(metric)
  ) parts.push("This uses the last available catalog reading.");
  return parts.join(" ");
}
