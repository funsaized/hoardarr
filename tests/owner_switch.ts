/** Real switch journal, episode commit and publisher. The in-process provider never opens a socket. */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import { model as coordinator } from "../extensions/models/coordinator.ts";
import { model as episodes } from "../extensions/models/episode_catalog.ts";
import { fileHash, model as destination } from "../extensions/models/local_destination.ts";
import { ReceiptSchema } from "../extensions/models/_lib/contracts.ts";
import { durableJson } from "../extensions/models/_lib/durable.ts";
import { assertLease, type Runtime } from "../extensions/models/_lib/runtime.ts";
import { switchReleases } from "../extensions/models/_lib/switch_pipeline.ts";
import { ReleaseSwitch, type Switch } from "../extensions/models/_lib/switch_release.ts";
import { observeTransfer } from "../extensions/models/_lib/transfer_observation.ts";
import { fixtureRules } from "./owner_fixture.ts";

const oldHash = "3".repeat(40), newHash = "f".repeat(40);
const name = "North.Quay.S01E03.1080p.WEB-DL";
const bytes = 450000, total = 1000000;
const key = "e-103";
const now = () => new Date().toISOString();

function samples(hash: string, amount: number, session: string, at: number) {
  const sample = {
    session,
    hash,
    active: true,
    networkReady: true,
    metadataReady: true,
    total,
    observedAt: at - 2100000,
    bytes: amount - 100,
  };
  const policy = { maxGapMs: 120000, stallMs: fixtureRules.stallMinutes * 60000 };
  let reading = observeTransfer(sample, undefined, policy);
  for (let i = 1; i <= 35; i++) {
    reading = observeTransfer(
      { ...sample, bytes: amount, observedAt: sample.observedAt + i * 60000 },
      reading,
      policy,
    );
  }
  assert.equal(reading.decision, "stall");
  return reading;
}

type Drill = {
  owner: string;
  session: string;
  at: number;
  journal?: Switch;
  detached: number;
  submitted: number;
  committed: number;
  episode: Record<string, unknown>;
};

function initial(): Drill {
  return {
    owner: crypto.randomUUID(),
    session: crypto.randomUUID(),
    at: Date.now(),
    detached: 0,
    submitted: 0,
    committed: 0,
    episode: {
      tmdbEpisodeId: 103,
      showTmdbId: 1,
      showName: "North Quay",
      seasonNumber: 1,
      episodeNumber: 3,
      episodeTitle: "The fog",
      category: "tv",
      airDate: "2025-04-25",
      status: "downloading",
      infoHash: oldHash,
      releaseName: name,
      attempts: 1,
      localPath: null,
      remotePath: null,
      bytes: total,
      sha256: null,
      error: null,
      discoveredAt: now(),
      noMatchReason: null,
      transferredAt: null,
      completedAt: null,
      localCleanedAt: null,
      rankedReleases: [{
        infoHash: newHash,
        name: name + ".Alternate",
        sizeBytes: total,
        seeders: 12,
        rank: 2,
        ranking: "legacy",
        selectedAt: now(),
      }],
    },
  };
}

async function step(root: string, interrupt: boolean) {
  const store = join(root, "fixture.json"),
    state: Drill = JSON.parse(await Deno.readTextFile(store));
  const save = () => durableJson(store, state);
  const stagingRoot = join(root, "staging");
  const { owner, session } = state;
  const signal = new AbortController().signal;
  const settings = {
    policy: fixtureRules.installed,
    expectedInterface: "fixture0",
    stagingRoot,
    minFreeBytes: fixtureRules.minimumBytes,
    maxGapMs: 120000,
    seedTime: fixtureRules.seedTime,
    movies: "movie-catalog",
    episodes: "episode-catalog",
    movieLimit: fixtureRules.movieLimit,
    episodeLimit: fixtureRules.episodeLimit,
  };
  let otherClaim: string | undefined, showAccepted = true;
  const ctx: Runtime = {
    repoDir: root,
    signal,
    async readModelData(_, spec) {
      if (spec === "movie" && otherClaim) {
        return [{
          name: "movie-15",
          attributes: { tmdbId: 15, infoHash: otherClaim, status: "downloading" },
        }];
      }
      if (spec === "episode") return [{ name: "episode-103", attributes: state.episode }];
      if (spec === "releaseSwitch" && state.journal) {
        return [{ name: "switch-" + key, attributes: state.journal }];
      }
      if (spec === "transferObservation") {
        return [{
          name: "transfer-health-episode-103",
          attributes: samples(oldHash, bytes, session, state.at),
        }];
      }
      return [];
    },
    async writeResource(spec, name, value) {
      if (spec === "releaseSwitch") {
        state.journal = ReleaseSwitch.parse(value);
        await save();
      }
      return { name };
    },
    async runModel({ definition, method, arguments: args }) {
      await assertLease(root, owner);
      const record = (name: string, attributes: Record<string, unknown>) => ({
        ok: true as const,
        resources: [{ name, attributes }],
      });
      switch (definition + "." + method) {
        case "staging-disk.check":
          return record("space", {
            path: stagingRoot,
            availableBytes: settings.minFreeBytes + 2 * total,
          });
        case "torlink.sampleTransfers":
          return record("telemetry-current", {
            capturedAt: now(),
            ...(!showAccepted ? { recoveryBlock: "storage" } : {}),
            telemetrySession: session,
            network: { online: true, address: "192.0.2.1", interface: "fixture0" },
            torrents: [
              ...(!state.detached
                ? [{
                  infoHash: oldHash,
                  name,
                  status: "downloading",
                  metadataReady: true,
                  downloadedBytes: bytes,
                  totalBytes: total,
                }]
                : []),
              ...(state.submitted && showAccepted
                ? [{
                  infoHash: newHash,
                  name: name + ".Alternate",
                  status: "downloading",
                  metadataReady: true,
                  downloadedBytes: 10000,
                  totalBytes: total,
                }]
                : []),
            ],
            seeds: [],
          });
        case "torlink.detachStalled":
          assert.equal(state.journal?.phase, "detaching");
          assert.deepEqual(args, {
            id: oldHash,
            name,
            session,
            downloadedBytes: bytes,
            interface: "fixture0",
          });
          assert.equal(++state.detached, 1);
          await save();
          return record("detach-current", { detached: true });
        case "download-provider.invoke":
          assert.equal(state.journal?.phase, "adding");
          assert.equal(args?.operation, "add");
          assert.deepEqual(args?.inputs, {
            inputs: [{ key, input: newHash, seedTime: settings.seedTime }],
          });
          assert.equal(++state.submitted, 1);
          await save();
          if (interrupt) Deno.exit(83); // The remote accepted the hash. No caller saw its reply.
          return record("result-current", { ok: true });
        case "episode-catalog.commitAlternate": {
          assert.equal(state.submitted, 1);
          const method = episodes.methods.commitAlternate;
          await method.execute(method.arguments.parse(args), {
            signal,
            modelId: "episodes",
            modelType: episodes.type,
            globalArgs: { shows: [] },
            readResource: async () => state.episode,
            writeResource: async (_, name, value) => {
              assert.equal(++state.committed, 1);
              state.episode = value;
              await save();
              return { name };
            },
            dataRepository: { findAllForModel: async () => [], getContent: async () => null },
            logger: { info() {}, warning() {} },
          });
          return record("episode-103", state.episode);
        }
        default:
          throw Error("Unplanned provider method " + method);
      }
    },
  };
  const disabled = { ...settings, policy: { ...settings.policy, enabled: false, titles: [] } };
  if (interrupt) {
    await coordinator.methods.acquire.execute({ owner }, ctx);
    const checkpoint = structuredClone(state);
    await switchReleases(ctx, owner, disabled);
    assert.deepEqual(state, checkpoint);
  } else {
    // On restart another title could have claimed the release while the
    // provider accepted it. Neither side can move until the conflict clears.
    const checkpoint = structuredClone(state);
    for (otherClaim of [newHash.toUpperCase(), oldHash]) {
      await switchReleases(ctx, owner, settings);
      assert.deepEqual(state, checkpoint);
    }
    otherClaim = undefined;
    // An empty snapshot during storage recovery cannot authorize a second
    // submission. Disabling new switches still lets the saved attempt finish.
    showAccepted = false;
    await assert.rejects(() => switchReleases(ctx, owner, disabled), /fresh downloader/);
    assert.deepEqual(state, checkpoint);
    showAccepted = true;
    await switchReleases(ctx, owner, disabled);
    assert.equal(state.committed, 1);
  }
  await switchReleases(ctx, owner, settings);
  await switchReleases(ctx, owner, settings);
  await coordinator.methods.release.execute({ owner }, ctx);
}

async function fourth(root: string) {
  const stagingRoot = join(root, "staging"),
    libraryRoot = join(root, "library"),
    key = "e-104",
    stagingDir = join(stagingRoot, key);
  const relativePath = "North Quay - S01E04.mkv";
  await Deno.mkdir(stagingDir);
  await Deno.mkdir(libraryRoot);
  await Deno.writeFile(join(stagingDir, relativePath), new Uint8Array(total).fill(4));
  const sha256 = await fileHash(join(stagingDir, relativePath));
  const aggregateSha256 = createHash("sha256").update(sha256 + "  " + relativePath + "\n").digest(
    "hex",
  );
  const receipts: string[] = [];
  await destination.methods.deliver.execute({
    key,
    mediaKind: "episode",
    stagingDir,
    totalBytes: total,
    aggregateSha256,
    entries: [{ relativePath, sha256, bytes: total }],
  }, {
    signal: new AbortController().signal,
    globalArgs: { stagingRoot, libraryRoot },
    async writeResource(spec, name, record) {
      assert.equal(spec, "receipt");
      const receipt = ReceiptSchema.parse(record);
      assert.equal(receipt.key, key);
      assert.equal(receipt.totalBytes, total);
      assert.equal(receipt.manifestSha256, aggregateSha256);
      assert.equal(await fileHash(join(receipt.destination, relativePath)), sha256);
      receipts.push(receipt.verifiedAt);
      return { name };
    },
  });
  assert.equal(receipts.length, 1);
  return { at: receipts[0], key, bytes: total, sha256 };
}

function projected(j: Switch) {
  return {
    phase: j.phase,
    attemptId: j.attemptId,
    oldHash: j.oldHash,
    newHash: j.candidate.infoHash,
    rank: j.candidate.rank,
    bytes: j.bytes,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  };
}

export async function rehearsal() {
  const root = await Deno.makeTempDir({ prefix: "owner-switch-" });
  try {
    const folder = join(root, "staging");
    await Deno.mkdir(folder);
    const partial = join(folder, name);
    await Deno.writeFile(partial, new Uint8Array(bytes).fill(3));
    const sha = await fileHash(partial), inode = (await Deno.stat(partial)).ino;
    const protectedPath = join(folder, "North.Quay.S01E02");
    await Deno.writeFile(protectedPath, new Uint8Array(70000).fill(2));
    const protectedSha = await fileHash(protectedPath);
    const store = join(root, "fixture.json"), start = initial();
    await durableJson(store, start);
    const read = async (): Promise<Drill> => JSON.parse(await Deno.readTextFile(store));
    const run = async (mode: string, code: number) => {
      const child = await new Deno.Command(Deno.execPath(), {
        cwd: root,
        args: ["run", "--cached-only", "-A", import.meta.url, mode, start.owner],
      }).output();
      assert.equal(child.code, code, new TextDecoder().decode(child.stderr));
    };
    await run("interrupt", 83);
    const dropped = await read(), pending = ReleaseSwitch.parse(dropped.journal);
    assert.equal(pending.phase, "adding");
    assert.deepEqual([dropped.detached, dropped.submitted, dropped.committed], [1, 1, 0]);
    assert.equal(dropped.episode.infoHash, oldHash);
    await run("reconcile", 0);
    const finished = await read(), final = ReleaseSwitch.parse(finished.journal);
    assert.equal(final.phase, "committed");
    assert.equal(final.attemptId, pending.attemptId);
    assert.equal(finished.episode.infoHash, newHash);
    assert.equal(finished.episode.attempts, 2);
    assert.ok(
      Date.parse((finished.episode.stalledReleases as Record<string, string>)[oldHash]) >
        Date.now(),
    );
    const counts = [finished.detached, finished.submitted, finished.committed];
    assert.deepEqual(counts, [1, 1, 1]);
    const retained = join(folder, ".hoardarr-retained", final.attemptId);
    assert.equal((await Deno.stat(retained)).ino, inode);
    assert.equal(await fileHash(retained), sha);
    assert.equal(await fileHash(protectedPath), protectedSha);
    const receipt = await fourth(root);
    const observations = [75, 7, 45].map((pct, i) => {
      const { decision, sample, events, idleMs, lastProgressAt } = samples(
        String(i + 1).repeat(40),
        pct * 10000,
        start.session,
        start.at,
      );
      return {
        decision,
        events,
        idleMs,
        lastProgressAt,
        observedAt: sample.observedAt,
        bytes: sample.bytes,
        active: sample.active,
        networkReady: sample.networkReady,
        alternateSearch: i === 2,
      };
    });
    return {
      counts,
      observations,
      partialSha256: sha,
      protectedSha256: protectedSha,
      receipt,
      pending: projected(pending),
      final: projected(final),
    };
  } finally {
    await Deno.remove(root, { recursive: true });
  }
}

if (import.meta.main) {
  if (!Deno.args.length) console.log(JSON.stringify(await rehearsal()));
  else {
    const root = Deno.cwd();
    assert.match(root, /\/owner-switch-[a-zA-Z0-9]+$/);
    assert.equal(JSON.parse(await Deno.readTextFile("fixture.json")).owner, Deno.args[1]);
    await step(root, Deno.args[0] === "interrupt");
  }
}
