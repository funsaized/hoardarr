import { type FeedEntry, logText } from "./feed.ts";

export function journalEntry(raw: string): FeedEntry | null {
  let row;
  try {
    row = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    row._SYSTEMD_UNIT !== "hoardarr-swamp.service" || typeof row.MESSAGE !== "string" ||
    typeof row.__CURSOR !== "string"
  ) return null;
  const msg = row.MESSAGE.replace(/\x1b\[[\d;]*m/g, "").replace(/^\s*system\s*│\s*/, "");
  const ref = msg.match(/\(run: "([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})"\)/i);
  const label = logText(ref ? msg.replace(ref[0], "").trim() : msg);
  const ms = Number(row.__REALTIME_TIMESTAMP) / 1000;
  if (!label || !Number.isFinite(ms) || ms <= 0 || ms > 8640000000000000) return null;
  return {
    id: "journal-" + row.__CURSOR,
    at: new Date(ms).toISOString(),
    source: "Log",
    label,
    detail: Number(row.PRIORITY) <= 3
      ? "Swamp service · error"
      : Number(row.PRIORITY) === 4
      ? "Swamp service · warning"
      : "Swamp service",
    ...(ref ? { run: ref[1], kind: "workflow" as const } : {}),
  };
}
