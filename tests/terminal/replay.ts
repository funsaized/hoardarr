// One disposable, offline Swamp fixture. Inputs are fixture step names on private stdin.
import { strict as assert } from "node:assert";
import { batch, extension, records, session, transferId } from "../owner_perf/seed.ts";
import { storageFixture } from "./storage_fixture.ts";
import {
  observeTransfer,
  TransferObservation,
} from "../../extensions/models/_lib/transfer_observation.ts";
import { fixtureBinding } from "../../extensions/models/_lib/terminal_command.ts";
import { serve } from "../../src/owner/service.ts";
import { jsonCommand } from "../../src/swamp.ts";
import { createInterface } from "node:readline";
import process from "node:process";
const { root, repo } = await storageFixture();
const guard = crypto.randomUUID();
const epoch = Date.parse("2026-12-19T00:17:00Z");
const types = {
  "movie-catalog": "hoardarr/movie-catalog",
  requests: "@funsaized/hoardarr/requests",
  pipeline: "@funsaized/hoardarr/pipeline",
};
const empty = await jsonCommand<{ results: unknown[] }>([
  "data",
  "query",
  "true",
  "--select",
  "id",
  "--limit",
  "1",
], repo);
assert.equal(empty.results.length, 0);
for (const [name, type] of Object.entries(types)) {
  await Deno.writeTextFile(
    repo + "/extensions/models/replay_" + name.replace("-", "_") + ".ts",
    extension(type, repo, guard),
    { createNew: true },
  );
}
const movie = (i: number) => Array.from(records("movie-catalog", 500, epoch, ""))[i - 1][2];
const receipt = (i: number) =>
  Array.from(records("pipeline", 500, epoch, "")).find((r) =>
    r[1].startsWith("delivery-m-" + i + "-")
  )!;
const request = Array.from(records("requests", 500, epoch, ""))[2];
await batch(repo, "requests", guard, [
  JSON.parse(JSON.stringify(request).replaceAll("Archive 3", "Radio Salt")),
]);
const hash = transferId(3);
function row(i: number, title: string, status: string, other = {}) {
  const delivered = status === "transferred";
  return ["movie", "catalog-movie-" + i, {
    ...movie(i),
    title,
    status,
    infoHash: transferId(i),
    ...(delivered ? {} : {
      transferredAt: null,
      localCleanedAt: null,
      completedAt: null,
      remotePath: null,
      sha256: null,
      bytes: null,
    }),
    ...other,
  }];
}
const old = receipt(3), oldTime = "2026-11-10T08:00:00Z";
const oldValue = JSON.parse(JSON.stringify(old));
oldValue[2].receipt.verifiedAt = oldTime;
const radio = (status: string, extra = {}) =>
  row(3, "Radio Salt", status, {
    year: 1986,
    previousDeliveries: [{
      ...movie(3),
      transferredAt: oldTime,
      archivedAt: "2026-11-15T05:00:00Z",
    }],
    ...extra,
  });
await batch(repo, "pipeline", guard, [oldValue]);
await batch(repo, "movie-catalog", guard, [radio("wanted", { infoHash: null })]);
const server = await serve(root, {
  repo,
  path: root + "/checkpoint",
  reader: "session",
  sessionExecutable: Deno.args[0],
  binding: { ...await fixtureBinding(repo), uid: Deno.uid()! },
});
const names = [
  "North Quay E05",
  "Last Ferry",
  "The Clock",
  "Glass Antenna",
  "Paper Machines",
  "Amber",
];
const previous = new Map<number, ReturnType<typeof observeTransfer>>();
const policy = { maxGapMs: 15000, stallMs: 60000 };
async function recovery(boot: boolean) {
  if (boot) {
    await batch(
      repo,
      "movie-catalog",
      guard,
      names.map((name, i) => row(i + 4, name, "downloading")),
    );
  }
  const changes = names.map((_, i) => {
    let prior = previous.get(i);
    for (const sec of boot ? [0] : [120, 124]) {
      const running = sec > 0 && i < 3;
      const m = (sec === 124 ? [244, 400, 120] : [220, 384, 120])[i] ?? 12;
      prior = observeTransfer(
        {
          session,
          hash: transferId(i + 4),
          bytes: m * 1048576,
          total: 1024 ** 3,
          observedAt: Date.parse("2026-12-19T02:06:00Z") + sec * 1000,
          active: running,
          networkReady: !boot && (running || i === 4),
          metadataReady: true,
          native: {
            status: running ? "downloading" : "paused",
            recovery: !running && i < 4 ? "pending" : i === 5 ? "isolated" : undefined,
            block: boot ? "vpn" : undefined,
            ownerPause: i === 4 ? "2026-12-18T01:01:00Z" : undefined,
          },
        },
        prior,
        policy,
      );
    }
    previous.set(i, prior!);
    return [
      "transferObservation",
      "transfer-health-movie-" + (i + 4),
      TransferObservation.parse(prior),
    ];
  });
  await batch(repo, "pipeline", guard, changes);
}
console.log("Ready");
for await (const step of createInterface({ input: process.stdin })) {
  const sample = { hash, bytes: 100, total: 100, observedAt: new Date().toISOString() };
  switch (step) {
    case "99":
      {
        const reading = {
          session,
          hash,
          active: true,
          networkReady: true,
          metadataReady: true,
          native: { status: "downloading" as const },
          total: 800 * 1048576,
          bytes: 784 * 1048576,
          observedAt: epoch - 2000,
        };
        const health = observeTransfer(
          { ...reading, observedAt: epoch, bytes: 792 * 1048576 },
          observeTransfer(reading, undefined, policy),
          policy,
        );
        await batch(repo, "pipeline", guard, [[
          "transferObservation",
          "transfer-health-movie-3",
          health,
        ]]);
        server.observe([{
          ...sample,
          observedAt: new Date().toISOString(),
          bytes: 792 * 1048576,
          total: 800 * 1048576,
        }]);
      }
      break;
    case "lost":
      server.observe([]);
      break;
    case "alternate":
      server.observe([{ ...sample, hash: transferId(2) }]);
      break;
    case "paused":
      server.observe([{ ...sample, status: "paused", seed: true }]);
      break;
    case "100":
      server.observe([{ ...sample, status: "seeding", seed: true }]);
      break;
    case "conflict":
      await batch(repo, "movie-catalog", guard, [
        radio("transfer-ready", { error: "destination conflict" }),
        row(10, "Safe Harbour", "transferred"),
      ]);
      break;
    case "safe":
      await batch(repo, "pipeline", guard, [receipt(10)]);
      break;
    case "published":
      await batch(repo, "movie-catalog", guard, [radio("transfer-ready")]);
      await batch(repo, "pipeline", guard, [[old[0], old[1].replace("-3-1-", "-3-2-"), old[2]]]);
      break;
    case "cleanup":
      await batch(repo, "movie-catalog", guard, [radio("transferred", { localCleanedAt: null })]);
      break;
    case "boot":
    case "settled":
      await recovery(step === "boot");
      break;
    default:
      assert(
        ["selected", "downloading", "seeding", "seed-stopped", "transfer-ready", "transferred"]
          .includes(step),
      );
      await batch(repo, "movie-catalog", guard, [radio(step)]);
  }
  console.log("OK " + step);
}
