import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import {
  createLibraryExport,
  type SourceRecord,
} from "../extensions/models/_lib/library_inventory.ts";
import { libraryMapping, verifyMapping } from "../extensions/models/_lib/library_mapping.ts";
const observedAt = "2026-12-11T17:15:00.000Z", sha256 = "a".repeat(64);
const context = { generation: "g1", runtime: "b".repeat(64), observedAt };
const identity = { device: "9", inode: "67", bytes: 1, modified: 17, changed: 18 };
const aggregate = createHash("sha256").update(sha256 + "  a.mkv\n").digest("hex");
const catalog = {
  catalogId: 1,
  title: "Film",
  bytes: 1,
  sha256: aggregate,
  transferredAt: observedAt,
  remotePath: "/movies/film",
  infoHash: "d".repeat(40),
};
const receipt = {
  contractVersion: 1,
  provider: "local",
  key: "1",
  destination: catalog.remotePath,
  manifestSha256: aggregate,
  totalBytes: 1,
  verifiedAt: observedAt,
  files: [{ relativePath: "a.mkv", identity }],
};
const manifest = {
  key: "1",
  mediaKind: "movie",
  stagingDir: "/staging/1",
  libraryRelativeDir: "film",
  totalBytes: 1,
  aggregateSha256: aggregate,
  entries: [{ bytes: 1, relativePath: "a.mkv", sha256 }],
};
function fixture(delivery = receipt, movie = catalog): SourceRecord[] {
  return [
    {
      group: "installation",
      key: "configuration",
      value: { schemaVersion: 2, paths: { library: "/movies" } },
    },
    {
      group: "swamp",
      key: "movie",
      value: { isLatest: true, modelName: "movie-catalog", specName: "movie", content: movie },
    },
    {
      group: "swamp",
      key: "delivery",
      value: {
        modelName: "pipeline",
        isLatest: true,
        specName: "deliveryReceipt",
        name: "delivery-m-1-1-" + aggregate,
        content: { item: "m-1", receipt: delivery, manifest },
      },
    },
    { group: "library-file", key: "film/a.mkv", value: { identity, bytes: 1, sha256 } },
    {
      group: "staging-file",
      key: "partial",
      value: { identity: { ...identity, inode: "42" }, bytes: 1, sha256 },
    },
    {
      group: "downloader",
      key: "state",
      value: {
        queue: [],
        seeds: [catalog.infoHash],
        config: {},
        history: [{
          id: catalog.infoHash,
          magnet: "magnet:?xt=urn:btih:" + catalog.infoHash,
          dir: "/staging/1",
          name: "Private",
          sizeBytes: 1,
          completedAt: 19,
          unknown: true,
        }],
      },
    },
    { group: "future", key: "version", value: { marker: "kept" } },
  ];
}
const map = (rows: SourceRecord[], id = "one") =>
  libraryMapping(createLibraryExport(id, rows), context);
Deno.test("mapping preserves typed keys in both directions and stays installation specific", () => {
  const rows = fixture(), bundle = createLibraryExport("one", rows), m = map(rows);
  assert.deepEqual(m.unresolved, []);
  assert.equal(m.matchedDeliveries, 1);
  assert.equal(m.handles.length, rows.length);
  for (const row of m.handles) assert.equal(m.inverse[row.handle], row.source);
  assert.deepEqual(verifyMapping(bundle, m, context), map(rows.toReversed()));
  assert(!JSON.stringify(m).includes("magnet:"));
  assert.deepEqual(m.downloader.map((t) => t.owners), [["m-1"], ["m-1"]]);
  assert.notEqual(m.handles[0].handle, map(rows, "two").handles[0].handle);
  assert.throws(() =>
    verifyMapping(bundle, { ...m, context: { ...context, generation: "g2" } }, context)
  );
  assert.throws(() => verifyMapping(bundle, { ...m, inverse: {} }, context));
  assert.throws(() => verifyMapping(bundle, { ...m, handles: m.handles.slice(1) }, context));
});
Deno.test("an unexplained file, missing evidence, stale inode or unknown owner stops migration", () => {
  for (
    const rows of [
      fixture().filter((r) => r.group !== "library-file"),
      fixture().filter((r) => r.key !== "delivery"),
      fixture().filter((r) => r.key !== "movie"),
      [...fixture(), {
        group: "library-file",
        key: "other",
        value: { identity, bytes: 1, sha256 },
      }],
      fixture({
        ...receipt,
        files: [{ relativePath: "a.mkv", identity: { ...identity, inode: "66" } }],
      }),
      fixture({ ...receipt, manifestSha256: sha256 }),
      fixture({ ...receipt, provider: "ssh" }),
      fixture(receipt, { ...catalog, infoHash: "c".repeat(40) }),
    ]
  ) assert(map(rows).unresolved.length);
});
