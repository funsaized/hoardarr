import { deepStrictEqual, equal } from "node:assert/strict";
import { BriefSettings, friday, publicCitation, rank, Sighting } from "./_lib/briefs.ts";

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
  const legacy = { catalogId: 789, title: "A Signal", year: 1999, transferredAt: "2026-01-01" };
  const unconfirmed = rank([result(1999)], [legacy], settings, "2026-12-01")[0];
  equal(unconfirmed.local, false);
  equal(unconfirmed.eligible, false);
  const holdings = [{
    ...legacy,
    remotePath: "/library/test",
    sha256: "a".repeat(64),
    status: "transferred",
  }];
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

import { storefrontPage } from "./brief_research.ts";
import { ArtworkEdit } from "./_lib/artwork.ts";

Deno.test("research pages stay with the selected storefront and citations omit private parameters", () => {
  const page = "https://itunes.apple.com/us/movie/title/id123";
  equal(storefrontPage(page + "?token=secret#signed", "US"), page);
  equal(storefrontPage(page, "CA"), undefined);
  equal(
    publicCitation("https://example.test/record?key=secret#token"),
    "https://example.test/record",
  );
  for (
    const url of [
      "https://ite:secret@itunes.apple.com/us/movie/title/id123",
      "https://tv.apple.com:8000/us/movie/title/123",
      "https://localhost/private",
      "https://appliance.home.arpa/guest",
      "https://[::1]/private",
      "https://127.1/secret",
      "http://example.test/private",
      "data:application/javascript,run()",
    ]
  ) {
    equal(publicCitation(url), undefined);
    equal(storefrontPage(url, "US"), undefined);
  }
  for (
    const url of [
      "https://tv.apple.com.example.org/us/movie/title",
      "https://itunes.apple.com/us/open/link",
      "https://tv.apple.com/us/movie/../other/page",
    ]
  ) {
    equal(storefrontPage(url, "US"), undefined);
  }
  const choice = {
    subject: "m-5",
    source: "https://image.tmdb.org/t/p/w500/cover.jpg",
    attribution: "Artist",
  };
  equal(ArtworkEdit.safeParse(choice).success, true);
  equal(
    ArtworkEdit.safeParse({ ...choice, source: choice.source + "?token=secret" }).success,
    false,
  );
});
