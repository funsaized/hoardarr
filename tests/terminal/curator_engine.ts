// Real extension methods, simulated resource store. No CLI, login or installed data.
import { harness } from "../request_harness.ts";
import {
  commandName,
  fixtureBinding,
  Frame,
  Journal,
} from "../../extensions/models/_lib/terminal_command.ts";
import { samples } from "../../extensions/models/_lib/curator_fixture.ts";
import { terminalOperations } from "../../src/library_contract.ts";
import { durableJson } from "../../extensions/models/_lib/durable.ts";
import { deliverLocal, fileHash } from "../../extensions/models/local_destination.ts";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
export function engine(root: string, saved?: () => Promise<void>) {
  const libraryRoot = root + "/payload/library", stagingRoot = root + "/payload/downloads";
  const huntSettings = {
    policies: { movie: {}, episode: {} },
    switching: {},
    floor: 1048576,
    staging: stagingRoot,
  };
  const curator = {
    policy: { reviews: true, perCall: 0, modelMicros: 0, weeklyBytes: 100000000000, common: 20 },
    regional: 16,
    region: "US",
    enabled: true,
    feeds: ["pier"],
  };
  const h = harness(root, libraryRoot, {
    "brief-research": { fixture: true },
    requests: { libraryRoot, curator, huntSettings },
    fixture: { stagingRoot },
    "movie-catalog": { downloadProvider: "fixture" },
    pipeline: { huntSettings, libraryRoot, downloadProvider: "fixture", requestModel: "requests" },
  }, saved);
  const read = (model: string, name: string) => h.store(model).get(name)?.attributes;
  const init = async () => {
    for (const path of [libraryRoot, stagingRoot]) await Deno.mkdir(path, { recursive: true });
    await h.run("movie-catalog", "ingest", {
      discoveries: samples.map(({ tmdbId, title, year }) => ({
        tmdbId,
        title,
        year,
        releaseDate: year + "-01-01",
        overview: null,
        discoveredAt: "2026-12-18T18:00:00Z",
      })),
    });
  };
  const send = async (raw: unknown) => {
    const command = Frame.parse(raw);
    const old = read("requests", commandName(command.key));
    if (command.op === "command.status") return Journal.parse(old);
    if (!old && command.op === "release.review" && command.fresh) {
      await h.run("fixture", "hunt", { target: command.target, query: command.key });
    }
    await h.run("requests", "terminalIntake", { command });
    return Journal.parse(read("requests", commandName(command.key)));
  };
  async function deliver(added?: () => Promise<void>) {
    const owner = h.owner, key = "m-4002", tmdbId = 4002;
    const candidate = read("requests", "release-choice-" + key)!.candidate as {
      infoHash: string;
      name: string;
    };
    assert(candidate.name.endsWith("-SOUTH.mkv"));
    const infoHash = candidate.infoHash;
    const reserve = (operation: string, total?: number) =>
      h.run("requests", "reserveMedia", {
        owner,
        operation,
        items: [{ target: key, hash: infoHash, total }],
      });
    await h.run("coordinator", "acquire", { owner });
    const request = [...h.store("requests").values()].filter((r) => r.spec === "request");
    assert.equal(request.length, 1);
    await h.expand(String(request[0].attributes.id));
    await h.run("movie-catalog", "select", { items: [{ tmdbId, releases: [candidate] }] });
    await reserve("add");
    await h.run("fixture", "add", { inputs: [{ key, input: infoHash }] });
    await added?.();
    await h.run("movie-catalog", "recordAdd", read("fixture", "operation-add"));
    await h.run("movie-catalog", "reconcile", {
      snapshots: [{ infoHash, kind: "seed", status: "seed-stopped", progress: 100 }],
    });
    await h.run("fixture", "control", { action: "remove", ids: [infoHash] });
    await h.run("movie-catalog", "transition", { transitions: [{ tmdbId, to: "transfer-ready" }] });
    const stagingDir = stagingRoot + "/4002";
    await Deno.mkdir(stagingDir);
    const relativePath = "Radio Salt (1986).mkv";
    await Deno.rename(stagingRoot + "/" + candidate.name, stagingDir + "/" + relativePath);
    const path = stagingDir + "/" + relativePath,
      sha256 = await fileHash(path),
      totalBytes = (await Deno.stat(path)).size;
    const aggregateSha256 = createHash("sha256").update(sha256 + "  " + relativePath + "\n").digest(
      "hex",
    );
    const transfer = {
      key: "4002",
      mediaKind: "movie" as const,
      stagingDir,
      libraryRelativeDir: "Movies/Radio Salt (1986)",
      totalBytes,
      aggregateSha256,
      entries: [{ relativePath, bytes: totalBytes, sha256 }],
    };
    await reserve("deliver", totalBytes);
    const receipt = await deliverLocal(transfer, { libraryRoot, stagingRoot });
    const item = {
      key,
      id: tmdbId,
      mediaKind: "movie",
      status: "transfer-ready",
      infoHash,
      releaseName: candidate.name,
      query: "Radio Salt",
      category: "movies",
      input: null,
    };
    const commit = {
      owner,
      item,
      prepared: { key, ready: true, transfer },
      records: [{ name: "receipt-4002", attributes: receipt }],
    };
    await h.run("pipeline", "commit", commit);
    await h.run("pipeline", "commit", commit);
    await h.run("coordinator", "release", { owner });
    return receipt;
  }
  return { ...h, root, send, init, read, deliver, curator };
}
if (import.meta.main) {
  const root = Deno.cwd() + "/control", binding = await fixtureBinding(root);
  const lock = await Deno.open("simulation.lock", { create: true, write: true });
  await lock.lock(true);
  try {
    const h = engine(
      root,
      async () => {
        await durableJson(
          "simulation.json",
          Object.fromEntries([...h.stores].map(([m, s]) => [m, Object.fromEntries(s)])),
        );
        if (
          h.read("requests", "media-reservations")?.desk &&
          (h.read("requests", "media-reservations")!.desk as { pending?: unknown }).pending
        ) {
          try {
            await Deno.rename("interrupt-reserve", "pending");
          } catch (e) {
            if (e instanceof Deno.errors.NotFound) return;
            throw e;
          }
          const until = performance.now() + 15000;
          while (true) {
            try {
              await Deno.stat("detached");
              break;
            } catch (e) {
              if (!(e instanceof Deno.errors.NotFound) || performance.now() > until) throw e;
            }
            await new Promise((resolve) => setTimeout(resolve, 40));
          }
        }
      },
    );
    if (Deno.args[0] === "init") await h.init();
    else {
      const data = JSON.parse(await Deno.readTextFile("simulation.json"));
      for (const [m, rows] of Object.entries(data)) {
        h.stores.set(
          m,
          new Map(
            Object.entries(
              rows as Record<string, { spec: string; attributes: Record<string, unknown> }>,
            ),
          ),
        );
      }
      if (Deno.args[0] === "deliver") {
        console.log(JSON.stringify(
          await h.deliver(async () => {
            await Deno.writeTextFile("added", "", { createNew: true });
            const gate = new Uint8Array(1);
            assert.equal(await Deno.stdin.read(gate), 1);
          }),
        ));
      } else {
        const command = Frame.parse(await new Response(Deno.stdin.readable).json());
        assert.equal(command.installation, binding.installation);
        assert.equal(command.generation, binding.generation);
        assert(
          terminalOperations("terminal-owner", Deno.args[0] === "enabled").includes(command.op),
        );
        const r = await h.send(command);
        console.log(JSON.stringify({ v: 2, key: command.key, ...r }));
      }
    }
  } finally {
    lock.close();
  }
}
