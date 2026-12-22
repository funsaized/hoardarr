import { type Saved, transfers } from "./projection.ts";
import type { TransferMeter } from "./stats.ts";
export async function live(meter: TransferMeter) {
  const response = await fetch("http://127.0.0.1:9161/downloads", {
    signal: AbortSignal.timeout(4000),
    redirect: "error",
  });
  if (!response.ok) throw new Error("Torlink unavailable");
  const { downloads, seeds, recoveryBlock, telemetrySession } = await response.json();
  meter.observe(Date.now(), telemetrySession, downloads, seeds);
  let saved: Saved[] = [];
  if (downloads.length) {
    try {
      saved = JSON.parse(
        await Deno.readTextFile(Deno.env.get("TORLINK_STATE_DIR") + "/data/queue.json"),
      );
    } catch { /* Live progress remains useful while optional byte counters are unavailable. */ }
  }
  return transfers(downloads, seeds, saved, recoveryBlock, telemetrySession);
}
