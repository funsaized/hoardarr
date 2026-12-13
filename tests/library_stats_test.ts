import { libraryStats, TransferMeter, validRange } from "../deploy/board/stats.ts";
import { deliveryEvents, transfers } from "../deploy/board/service.ts";
import { readLibraryStats, statsAnswer } from "../src/library_stats.ts";
import { Reply } from "../extensions/models/_lib/inbox.ts";
import { libraryCall } from "../src/library_api.ts";
import { nativeConfig } from "./native_config.ts";

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw Error("Expected " + JSON.stringify(expected) + "; got " + JSON.stringify(actual));
  }
}
const epoch = Date.UTC(2026, 11, 1, 12), sec = 1000;
const sample = (id: string, downloadedBytes: number) => ({
  id,
  status: "downloading",
  downloadedBytes,
  totalBytes: 1000,
  metadataReady: true,
});
Deno.test("parallel counter deltas and downloader completion retain bytes, give overlaps one interval and preserve history on restart", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const file = dir + "/meter";
    let meter = new TransferMeter(file);
    const start = epoch - 5 * sec;
    meter.observe(start, "one", [sample("a", 200), sample("b", 40)]);
    meter.observe(start + 10 * sec, "one", [sample("a", 600), sample("b", 50)]);
    meter.observe(start + 20 * sec, "one", [sample("b", 50)], [{ id: "a" }]);
    meter.observe(start + 30 * sec, "one", [sample("b", 50)]);
    let stats = libraryStats("1h", meter, [], [], false, false, start + 30 * sec);
    equal([stats.bytes, stats.activeMs, stats.sampledMs, stats.partialHistory], [
      810,
      20000,
      30000,
      true,
    ]);
    equal(stats.buckets.reduce((a, b) => a + (b.bytes ?? 0), 0), 810);
    await meter.save();
    meter = new TransferMeter(file);
    await meter.restore(start + 30 * sec);
    meter.observe(start + 40 * sec, "one", [sample("b", 750)]);
    meter.observe(start + 45 * sec, "two", [sample("b", 980)]);
    meter.observe(start + 50 * sec, "two", [sample("b", 400)]);
    meter.observe(start + 55 * sec, "two", [sample("b", 410)]);
    stats = libraryStats("1h", meter, [], [], false, false, start + 55 * sec);
    equal([stats.bytes, stats.activeMs, stats.sampledMs], [820, 25000, 35000]);
    // A long interruption must not imply continuous reception.
    meter.observe(start + 150 * sec, "two", [sample("b", 888)]);
    equal(libraryStats("1h", meter, [], [], false, false, start + 150 * sec).bytes, 820);
    await meter.save();
    const expired = new TransferMeter(file);
    await expired.restore(start + 8 * 86400000);
    equal(libraryStats("7d", expired, [], [], false, false, start + 8 * 86400000).bytes, null);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
Deno.test("stats distinguish coverage, verified deliveries, and an unmeasured period from an idle period", () => {
  const meter = new TransferMeter();
  const iso = (d: number) => new Date(epoch + d).toISOString();
  const old = iso(-4 * 86400000), recent = iso(-1000);
  const catalog = [{
    id: "local-movie",
    key: "m-42",
    title: "Movie",
    delivered: recent,
    verified: true,
    state: "transferred",
    hash: "a",
    archived: false,
    deliveries: deliveryEvents("m-42", {
      transferredAt: recent,
      bytes: 1000,
      previousDeliveries: [{
        at: old,
        status: "transferred",
        sha256: "a".repeat(64),
        remotePath: "Movie",
        bytes: 800,
      }],
    }),
  }, {
    id: "local-tv",
    key: "e-33",
    title: "Series · S01E03",
    episodeTitle: "Title",
    delivered: recent,
    verified: true,
    state: "transferred",
    archived: true,
    deliveries: deliveryEvents("e-33", { transferredAt: recent, bytes: 2000 }),
  }, { id: "pending-review" }];
  const active = transfers(
    [{
      id: "a",
      name: "Release",
      status: "downloading",
      downloadedBytes: 700,
      totalBytes: 1024,
      progress: 68,
    }],
    [],
    [],
  );
  const stats = libraryStats("24h", meter, catalog, active, false, false, epoch);
  equal([
    stats.localCopies,
    stats.totalCopies,
    stats.coveragePct,
    stats.localBytes,
    stats.transfers,
    stats.verifiedBytes,
    stats.bytes,
    stats.activeMs,
  ], [1, 2, 50, 1000, 2, 3000, null, null]);
  const incomplete = libraryStats(
    "1h",
    meter,
    [{ ...catalog[0], verified: false }],
    [],
    false,
    false,
    epoch,
  );
  equal([incomplete.localCopies, incomplete.transfers], [0, 0]);
  const offline = libraryStats("1h", meter, catalog, [], false, false, epoch, {
    volumeUnavailable: true,
  });
  equal([offline.localCopies, offline.coveragePct, offline.localBytes, offline.transfers], [
    null,
    null,
    null,
    2,
  ]);
  equal(stats.recent.map((r) => r.id), ["local-movie", "local-tv"]);
  equal(stats.active[0], {
    id: "local-movie",
    key: "m-42",
    title: "Movie",
    episodeTitle: null,
    phase: "downloading",
    bytes: 700,
    totalBytes: 1024,
    percent: 68,
  });
  equal(libraryStats("7d", meter, catalog, [], false, false, epoch).transfers, 3);
  equal(stats.buckets.every((b) => b.bytes === null && b.activeMs === null), true);
  const cold = libraryStats("1h", meter, null, [], true, true, epoch);
  equal([cold.transfers, cold.totalCopies, cold.localBytes, cold.verifiedBytes], [
    null,
    null,
    null,
    null,
  ]);
  meter.observe(epoch, "one", []);
  meter.observe(epoch + 5 * sec, "one", []);
  const quiet = libraryStats("1h", meter, [], [], false, false, epoch + 5 * sec);
  equal([quiet.activeMs, quiet.bytes, quiet.transfers, quiet.coveragePct], [0, 0, 0, null]);
  equal([validRange("1h"), validRange("7d"), validRange("8d"), validRange("__proto__")], [
    true,
    true,
    false,
    false,
  ]);
});
Deno.test("agent reads aggregate stats through the board socket and stores a typed chart destination", async () => {
  const dir = await Deno.makeTempDir();
  const socket = dir + "/stats.sock";
  const meter = new TransferMeter();
  const value = libraryStats("1h", meter, [], [], false, false, epoch);
  const server = Deno.serve({ path: socket, onListen: () => {} }, (req) => {
    equal(new URL(req.url).pathname + new URL(req.url).search, "/api/stats?summary=1&range=1h");
    return Response.json(value);
  });
  try {
    const snapshot = await readLibraryStats("1h", socket);
    equal(snapshot.range, "1h");
    equal(
      statsAnswer(snapshot, "transfers"),
      "The catalog recorded 0 verified deliveries in the past hour.",
    );
    equal(
      statsAnswer(snapshot, "activeMs"),
      "Active-time observations are unavailable for the past hour.",
    );
    const reply = {
      kind: "answer",
      text: statsAnswer(snapshot, "coverage"),
      stats: { range: "1h", metric: "coverage" },
    };
    equal(Reply.parse(reply), reply);
    const capabilities = await libraryCall(dir, nativeConfig(dir), {
      version: 1,
      op: "capabilities",
    }, "board") as { operations: string[] };
    equal(capabilities.operations.includes("library.stats"), true);
  } finally {
    await server.shutdown();
    await Deno.remove(dir, { recursive: true });
  }
});
