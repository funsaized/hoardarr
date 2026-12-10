import { deepStrictEqual, equal } from "node:assert/strict";
import { BriefSettings, friday, rank, Sighting } from "./_lib/briefs.ts";

Deno.test("Friday occurrences use the owner's time zone across daylight time", () => {
  const settings = BriefSettings.parse({
    text: "Friday",
    cadence: "friday",
    timezone: "America/New_York",
  });
  equal(friday(settings, new Date("2026-12-11T14:59:00Z")), undefined);
  equal(friday(settings, new Date("2026-12-11T15:00:00Z")), "2026-12-11");
  equal(friday(settings, new Date("2026-06-12T14:00:00Z")), "2026-06-12");
  equal(friday(settings, new Date("2026-06-13T04:00:00Z")), undefined);
});

Deno.test("Regional listing, runtime, language and remake identity must each have evidence", () => {
  const settings = BriefSettings.parse({ text: "Friday", maxMinutes: 120, language: "Korean" });
  const result = (year: number, claim = "identity", region = "US") =>
    Sighting.parse({
      title: "A Signal",
      year,
      language: "Korean",
      minutes: 104,
      release: { region, date: "2026-01-01" },
      evidence: [{
        url: "https://example.test/films/" + year,
        retrievedAt: "2026-11-01T00:00:00Z",
        claims: [claim, "language", "runtime"],
      }],
    });
  const holdings = [{ catalogId: 789, title: "A Signal", year: 1999, transferredAt: "2026-01-01" }];
  const picks = rank([result(1999), result(2025)], holdings, settings, "2026-12-01");
  deepStrictEqual(picks.map((p) => [p.year, p.local, p.eligible]), [[1999, true, true], [
    2025,
    false,
    false,
  ]]);
  const withRelease = result(2025, "home-release");
  withRelease.evidence[0].claims.push("identity");
  equal(rank([withRelease], [], settings, "2026-12-01")[0].eligible, true);
  equal(rank([withRelease], [], { ...settings, region: "GB" }, "2026-12-01")[0].eligible, false);
  equal(rank([withRelease], [], settings, "2025-12-31")[0].eligible, false);
});
