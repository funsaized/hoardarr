import { copyRequest } from "../extensions/models/_lib/collection.ts";
import { deepStrictEqual as assertEquals } from "node:assert";

Deno.test("requesting existing series copies accepts imprecise air dates and preserves the original catalog", () => {
  const now = "2026-12-09T18:00:00Z";
  const dates = ["2026", "2026-12", "2026-12-09", null];
  const rows = dates.map((airDate, i) => ({
    showName: "Signal House",
    showTmdbId: 20,
    tmdbEpisodeId: 51 + i,
    seasonNumber: 1,
    episodeNumber: i + 1,
    episodeTitle: null,
    category: "tv",
    airDate,
  }));
  const request = copyRequest(
    { subject: "s-20" },
    rows,
    "r-" + "a".repeat(64),
    crypto.randomUUID(),
    now,
  );
  assertEquals(request.targets?.map((row) => row.mediaKind === "episode" && row.airDate), [
    null,
    null,
    dates[2],
    null,
  ]);
  assertEquals(rows.map((row) => row.airDate), dates);
});
