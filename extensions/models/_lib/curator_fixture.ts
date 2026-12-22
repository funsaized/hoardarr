// Closed offline edition. IDs are disjoint from the request overlay in the 5,000-title seed.
import { Sighting } from "./briefs.ts";
import type { Arrival, PickEvent } from "./curator.ts";
export const fridayNow = new Date("2026-12-19T02:30:00Z");
export const zone = "America/New_York";
function film(tmdbId: number, title: string, year: number, genres: string[], minutes?: number) {
  return Sighting.parse({
    tmdbId,
    title,
    year,
    genres,
    minutes,
    release: { region: "US", date: "2026-11-08" },
    evidence: [{
      url: "https://example.test/store/" + tmdbId,
      retrievedAt: "2026-12-18T19:00:00Z",
      claims: ["identity", "genre", "home-release", ...minutes ? ["runtime"] : []],
    }],
  });
}
export const samples = [
  film(4001, "The Snow Line", 2019, ["Mystery"], 88),
  film(4002, "Radio Salt", 1986, ["Mystery", "Fantasy"], 81),
  film(4003, "The Visitor", 1978, ["Mystery"], 78),
  film(4004, "The Visitor", 2003, ["Mystery"], 81),
  film(4005, "Amber", 1988, ["Mystery", "Horror"], 81),
  film(4006, "Midnight", 1998, ["Horror"]),
];
export const alternatives = Array.from(
  { length: 40 },
  (_, i) =>
    film(
      4101 + i,
      "Night Train " + (i + 1),
      1980 + i,
      ["Mystery", i % 2 ? "Fantasy" : "Horror"],
      70 + i % 20,
    ),
);
export function december() {
  const picks: PickEvent[] = [], arrivals: Arrival[] = [];
  for (let i = 1; i <= 20; i++) {
    const target = "m-" + (4200 + i);
    picks.push({ target, at: "2026-12-14T01:00:00Z", source: i <= 16 ? "digital" : "feed" });
    if (i <= 15) arrivals.push({ target, at: "2026-12-17T10:00:00Z", current: true });
  }
  for (let i = 1; i <= 4; i++) {
    const target = "m-" + (4300 + i);
    picks.push({ target, at: "2026-12-13T18:00:00Z", source: "digital" });
    arrivals.push({ target, at: "2026-12-15T08:00:00Z", current: true });
  }
  picks.push({ target: "m-4201", source: "friday", at: "2026-12-18T15:00:00Z" });
  for (const target of ["m-4401", "m-4402"]) {
    picks.push({ target, source: "named", at: "2026-12-17T08:00:00Z" });
  }
  return { picks, arrivals };
}
