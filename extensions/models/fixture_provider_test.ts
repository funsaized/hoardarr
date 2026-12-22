import { model } from "./fixture_provider.ts";
import { assert, rejects, temporary } from "../../tests/helpers.ts";
Deno.test("fixture provider covers movie and episode discovery and idempotent acquisition", () =>
  temporary(async (root) => {
    const data = new Map<string, Record<string, unknown>>();
    const ctx = {
      signal: new AbortController().signal,
      globalArgs: { stagingRoot: root },
      readResource: async (name: string) => data.get(name) ?? null,
      writeResource: async (_spec: string, name: string, value: Record<string, unknown>) => {
        data.set(name, value);
        return { name };
      },
    };
    await model.methods.movies.execute({}, ctx);
    await model.methods.episodes.execute({}, ctx);
    assert(
      data.get("digital-release-movie-1")?.tmdbId === 1 &&
        data.get("aired-episode-2")?.tmdbEpisodeId === 2,
    );
    await rejects(() =>
      model.methods.add.execute({ inputs: [{ key: "m-1", input: "missing" }] }, ctx)
    );
    await model.methods.search.execute({
      queries: [{ key: "m-1", query: "Fixture 2026", category: "movies" }],
    }, ctx);
    const hash =
      (data.get("search-current")!.queries as { results: { infoHash: string }[] }[])[0].results[0]
        .infoHash;
    const input = { inputs: [{ key: "m-1", input: hash }] };
    const [release] = (data.get("search-current")!.queries as {
      results: { sizeBytes?: number }[];
    }[])[0].results;
    for (const size of [62, undefined]) {
      release.sizeBytes = size;
      await expect.rejects(() => model.methods.add.execute(input, ctx), /Hold/);
      expect.equal(data.has("fixture-state"), false);
      expect.equal(data.has("operation-add"), false);
      expect.deepEqual(await Array.fromAsync(Deno.readDir(root)), []);
    }
    release.sizeBytes = 63;
    await model.methods.add.execute(input, ctx);
    await model.methods.add.execute(input, ctx);
    assert(
      (data.get("operation-add")!.results as { outcome: string }[])[0].outcome === "duplicate",
    );
    await model.methods.sync.execute({}, ctx);
    assert(
      (data.get("fixture-state")!.torrents as { status: string }[])[0].status === "seed-stopped",
    );
    await model.methods.control.execute({ ids: [hash] }, ctx);
    assert((data.get("fixture-state")!.torrents as unknown[]).length === 0);
  }));

import { capacity, payloadHold, volume } from "./_lib/reservations.ts";
import { strict as expect } from "node:assert";
Deno.test("4 GiB metadata gate precedes payload and fails closed across restart", () =>
  temporary(async (root) => {
    const reservation = 4 * 1024 ** 3;
    for (const files of [[reservation + 1], [reservation, 1], [reservation], [63]]) {
      const ctx = {
        globalArgs: { stagingRoot: root },
        signal: new AbortController().signal,
        readResource: async () => null,
        async writeResource(_: string, name: string, data: Record<string, unknown>) {
          expect.equal(data.allowed, false);
          expect.match(
            String(data.hold),
            files.reduce((a, b) => a + b) > reservation ? /exceeds/ : /quota/,
          );
          await Deno.writeTextFile(root + "/reservation.json", JSON.stringify(data));
          return { name };
        },
      };
      await model.methods.inspectPayload.execute({ reservation, files }, ctx);
      const { reservation: amount, files: observed, hold } = JSON.parse(
        await Deno.readTextFile(root + "/reservation.json"),
      );
      expect.equal(payloadHold({ reservation: amount, files: observed }, true), hold);
      expect.deepEqual(Array.from(await Array.fromAsync(Deno.readDir(root)), (f) => f.name), [
        "reservation.json",
      ]);
    }
    expect.match(payloadHold({ reservation, files: [1.5] }, false)!, /missing/);
    const disk = await volume(root, 0);
    const before = capacity(disk, disk, 64, 64, 1);
    expect.equal(before.length, 1);
    expect.equal(before[0].shortfall, 0);
    expect.equal(capacity(disk, { ...disk, free: 128 }, 64, 64, 1)[0].shortfall, 1);
    expect.equal(capacity(disk, { ...disk, device: "other", free: 64 }, 64, 64, 1)[1].shortfall, 1);
    const gb = 1e9;
    const shared = { ...disk, free: 38 * gb, floor: 20 * gb, committed: 4 * gb };
    expect.equal(capacity(shared, shared, 14 * gb, 14 * gb, gb)[0].shortfall, 15 * gb);
  }));
