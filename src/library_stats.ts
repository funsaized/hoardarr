import { get } from "node:http";
import type { LibraryStats, StatsMetric, StatsRange } from "../deploy/board/stats.ts";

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
export function readLibraryStats(
  range: StatsRange,
  socketPath = "/run/hoardarr-board/http.sock",
): Promise<Reading> {
  return new Promise((resolve, reject) => {
    const req = get({
      socketPath,
      headers: { Host: "127.0.0.1:9184" },
      path: "/api/stats?summary=1&range=" + range,
      signal: AbortSignal.timeout(8000),
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(Error("Library stats unavailable"));
        return;
      }
      let text = "";
      res.setEncoding("utf8");
      res.on("error", reject);
      res.on("data", (part) => {
        text += part;
        if (text.length > 16000) req.destroy(Error("Stats response exceeded limit"));
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(text));
        } catch {
          reject(Error("Invalid stats response"));
        }
      });
    });
    req.on("error", reject);
  });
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
