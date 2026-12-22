import { strict as assert } from "node:assert";
import { compareHunt, Search } from "../extensions/models/_lib/hunt.ts";
import { fixtureHunt } from "../extensions/models/_lib/fixture_hunt.ts";
import {
  acquisitionId,
  allowed,
  Choice,
  policyRevision,
} from "../extensions/models/_lib/release_choice.ts";
import { moviePolicy } from "../extensions/models/_lib/policy.ts";
import {
  Account,
  Demand,
  reserveDemand,
  settle,
} from "../extensions/models/_lib/media_reservation.ts";

const movie = {
  tmdbId: 3,
  title: "Radio Salt",
  year: 1986,
  infoHash: null,
  releaseName: null,
  localPath: null,
  remotePath: null,
  bytes: null,
  sha256: null,
  status: "wanted",
  attempts: 0,
  noMatchReason: null,
  discoveredAt: "2026-08-14T09:00:00.000Z",
  completedAt: null,
  transferredAt: null,
  localCleanedAt: null,
  error: null,
};
const id = () => crypto.randomUUID();
const fresh = async () =>
  Search.parse(await fixtureHunt({ target: "m-3", query: id() }, new AbortController().signal));

Deno.test("compare the full edition, retain source variants, reject conflicts and preserve all evaluator failures", async () => {
  const search = await fresh();
  const [north, south] = search.results;
  const compare = () => compareHunt(search, movie, moviePolicy, new Set());
  assert.equal(compare().rows.length, 4);
  assert.equal(compare().rows[0].variants.length, 2);
  assert.equal(compare().recommendation, north.infoHash);
  assert(!search.sources.Coast);
  search.results.push({
    ...north,
    sizeBytes: 32,
    infoHash: north.infoHash.toUpperCase().toLowerCase(),
  });
  assert(compare().rows.some((x) => x.reasons.includes("conflicting-metadata")));
  assert.equal(compare().recommendation, south.infoHash);
  assert.equal(
    compareHunt(search, movie, moviePolicy, new Set([south.infoHash])).recommendation,
    undefined,
  );
  search.results = [{ ...north, name: "Wrong.1980.cam.2160p.exe", seeders: 0, sizeBytes: 2 ** 35 }];
  assert.deepEqual(
    new Set(compare().rows[0].reasons),
    new Set([
      "title-mismatch",
      "year-mismatch",
      "cam-ts-tc",
      "not-1080p-web",
      "executable-archive",
      "low-seeders",
      "too-large",
    ]),
  );
  search.results = Array.from(
    { length: 205 },
    (_, i) => ({ ...north, infoHash: i.toString(16).padStart(40, "0"), seeders: i + 6 }),
  );
  assert.equal(compare().rows.length, 200);
  assert(compare().truncated);
  assert.equal(compare().rows[0].seeders, 210);
  assert(!Search.safeParse({ ...search, results: [{ ...north, name: "magnet:private" }] }).success);
  const mixed = Search.parse({
    ...search,
    results: [north, { ...north, infoHash: north.infoHash.toUpperCase() }],
  });
  assert.equal(compareHunt(mixed, movie, moviePolicy, new Set()).rows.length, 1);
});
Deno.test("an unranked fourth eligible choice expires without freeing the pin", async () => {
  const s = await fresh();
  const [best] = s.results;
  s.results = Array.from(
    { length: 4 },
    (_, i) => ({ ...best, infoHash: String(i).repeat(40), seeders: 40 - i }),
  );
  const r = compareHunt(s, movie, moviePolicy, new Set()).rows[3];
  const now = Date.parse(s.observedAt);
  const c = Choice.parse({
    target: s.target,
    actor: "terminal",
    attempts: 0,
    mode: "choose",
    key: id(),
    policy: policyRevision(moviePolicy),
    evidence: "b".repeat(64),
    acquisition: acquisitionId(s.target, movie),
    installation: id(),
    generation: id(),
    edition: s.edition,
    expires: new Date(now + 300000).toISOString(),
    candidate: {
      selectedAt: s.observedAt,
      name: r.name,
      infoHash: r.infoHash,
      seeders: r.seeders,
      sizeBytes: r.sizeBytes,
      source: r.source,
    },
  });
  assert(allowed(c, movie, moviePolicy, now));
  assert(!allowed(c, movie, moviePolicy, now + 300000));
  assert(!allowed(c, { ...movie, year: 1987 }, moviePolicy, now));
  assert(!allowed(c, { ...movie, attempts: 1 }, moviePolicy, now));
  assert(!allowed(c, movie, { ...moviePolicy, minSeeders: 6 }, now));
  assert(!allowed(c, { ...movie, rejectedReleases: [{ infoHash: r.infoHash }] }, moviePolicy, now));
  assert.equal(c.candidate?.infoHash, r.infoHash);
});
Deno.test("shared week, retries and regional admission conserve live holds through rollover", () => {
  const book = Account.parse({ charges: [], decisions: [] });
  const limits = { count: 3, weekly: 450, regional: 1, film: 200 };
  const add = (n: number, source: string, region?: string, retry?: string) =>
    Demand.parse({
      target: "m-" + n,
      attempt: id(),
      source,
      estimate: 90,
      region,
      retry,
    });
  const reserve = (d: ReturnType<typeof add>, day = 20) =>
    reserveDemand(book, d, limits, new Date(Date.UTC(2026, 11, day)));
  const a = add(1, "digital", "US");
  assert.equal(reserve(a), "reserved");
  assert.equal(reserve(a), "reserved");
  assert.equal(reserve({ ...a, estimate: 100 }), "conflict");
  assert.equal(reserve(add(1, "brief")), "shared");
  assert.equal(reserve(add(2, "feed", "US")), "regional");
  const b = add(2, "brief");
  assert.equal(reserve(b), "reserved");
  assert.equal(reserve(add(3, "brief")), "bytes");
  assert.equal(reserve(add(3, "direct")), "reserved");
  settle(book, a.attempt, 50);
  assert.equal(reserve(add(1, "digital", "US", a.attempt)), "reserved");
  assert.equal(reserve(add(4, "feed", "US"), 21), "regional");
  assert.equal(reserve(add(4, "brief"), 21), "bytes");
  settle(book, b.attempt, undefined);
  assert.equal(reserve(add(5, "direct"), 28), "unknown");
  settle(book, b.attempt, 100);
  assert.equal(reserve(add(6, "brief"), 28), "reserved");
  assert.equal(
    book.charges.filter((x) => x.target === "m-1").reduce(
      (sum, c) => sum + (c.actual ?? c.reserved),
      0,
    ),
    250,
  );
});

import { testing as movies } from "../extensions/models/movie_catalog.ts";
import { testing as episodes } from "../extensions/models/episode_catalog.ts";
import { episodePolicy } from "../extensions/models/_lib/policy.ts";
Deno.test("both selectors keep a fourth eligible pin through search, competing selection, refresh and stale evidence", async () => {
  for (const tv of [false, true]) {
    const target = tv ? "e-105" : "m-3";
    const policy = tv ? episodePolicy : moviePolicy;
    const name = tv ? "North.Quay.S01E05.1080p.WEB-DL" : "Radio.Salt.1986.1080p.WEB-DL";
    let row: Record<string, unknown> = tv
      ? {
        ...movie,
        tmdbEpisodeId: 105,
        showName: "North Quay",
        showTmdbId: 1,
        category: "tv",
        airDate: "2026-01-01",
        episodeTitle: "Tide Tables",
        seasonNumber: 1,
        episodeNumber: 5,
      }
      : { ...movie };
    const now = new Date().toISOString();
    const releases = Array.from(
      { length: 4 },
      (_, i) => ({
        infoHash: String(i + 1).repeat(40),
        source: "Pier",
        sizeBytes: 2048,
        name: name + "-" + i + ".mkv",
        seeders: 40 - i,
      }),
    );
    const pin = Choice.parse({
      target,
      actor: "terminal",
      attempts: 0,
      mode: "choose",
      key: id(),
      policy: policyRevision(policy),
      evidence: "b".repeat(64),
      acquisition: acquisitionId(target, row),
      installation: id(),
      generation: id(),
      edition: id(),
      expires: new Date(Date.now() + 300000).toISOString(),
      candidate: { ...releases[3], selectedAt: now },
    });
    const ctx = {
      signal: new AbortController().signal,
      globalArgs: { downloadProvider: "fixture", policy, shows: [] },
      readModelData: () => Promise.resolve([{ name: "release-choice-" + target, attributes: pin }]),
      readResource: () => Promise.resolve(row),
      logger: { info() {}, warning() {} },
      writeResource: (_: string, name: string, data: Record<string, unknown>) => {
        row = data;
        return Promise.resolve({ name });
      },
    };
    const select = (rs: typeof releases, refreshAlternates = false) =>
      tv
        ? episodes.executeSelect({
          items: [{ tmdbEpisodeId: 105, releases: rs, refreshAlternates }],
        }, ctx as unknown as Parameters<typeof episodes.executeSelect>[1])
        : movies.executeSelect(
          { items: [{ tmdbId: 3, releases: rs, refreshAlternates }] },
          ctx as unknown as Parameters<typeof movies.executeSelect>[1],
        );
    await select(releases.slice(0, 3));
    assert.equal(row.infoHash, null);
    await select([...releases.slice(0, 3), { ...releases[3], sizeBytes: 2049 }]);
    assert.equal(row.infoHash, null);
    await select(releases);
    assert.equal(row.infoHash, releases[3].infoHash);
    assert(!row.rankedReleases);
    row = { ...row, status: "downloading" };
    await select(releases.slice(0, 3), true);
    assert.equal(row.infoHash, releases[3].infoHash);
    pin.expires = now;
    row = { ...row, status: "failed", attempts: 1 };
    await select(releases);
    assert.equal(row.status, "failed");
    assert.equal(row.infoHash, releases[3].infoHash);
  }
});
