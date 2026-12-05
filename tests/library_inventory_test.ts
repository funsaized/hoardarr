import {
  compareRecords,
  createLibraryExport,
  libraryIndex,
  type SourceRecord,
  validateExport,
} from "../extensions/models/_lib/library_inventory.ts";
import { assert, rejects } from "./helpers.ts";

Deno.test("library comparison identifies lost requests, archived copies, partial transfers and unknown history", async () => {
  const records: SourceRecord[] = [
    {
      group: "swamp",
      key: "request",
      value: {
        modelName: "requests",
        specName: "request",
        isLatest: true,
        content: { id: "r-original" },
      },
    },
    {
      group: "swamp",
      key: "movie",
      value: {
        modelName: "movie-catalog",
        specName: "movie",
        isLatest: true,
        content: {
          catalogId: 1,
          title: "Film",
          previousDeliveries: [{
            remotePath: "/archive/film",
            sha256: "a".repeat(64),
            transferredAt: "2026-01-01",
            archivedAt: "2026-02-01",
          }],
        },
      },
    },
    { group: "downloader", key: "partial", value: { received: 19 } },
    { group: "unknown", key: "preserve", value: [1, "original"] },
  ];
  const bundle = createLibraryExport("fixture", records);
  assert(
    validateExport(bundle).digest === createLibraryExport("fixture", records.toReversed()).digest,
  );
  const index = libraryIndex(bundle);
  assert(
    index.requests.length === 1 && index.deliveries[0].archivedAt === "2026-02-01" &&
      index.crosswalk.length === 4,
  );
  for (const absent of records) {
    const diff = compareRecords(records, records.filter((r) => r !== absent));
    assert(!diff.passed && diff.missing.length === 1 && diff.missing[0].includes(absent.key));
  }
  await rejects(() => validateExport({ ...bundle, records: [] }));
  await rejects(() => createLibraryExport("fixture", [...records, records[0]]));
});
