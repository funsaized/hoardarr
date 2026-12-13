// Fictional catalog used for both the archived board and its successor.
export function fixture(count = 118, now = Date.now(), agesInHours?: number[]) {
  const series = "North Quay";
  const movie = Array.from({ length: count }, (_, i) => {
    const key = "m-" + (i + 1),
      delivered = new Date(now - (agesInHours?.[i] ?? i) * 3600000).toISOString(),
      archived = i >= 25;
    return {
      key,
      id: key,
      year: 2019 + i % 7,
      title: i === 0 ? "白夜 · A Quiet Winter" : (archived ? "Archive" : "Evening") + " " + (i + 1),
      state: "transferred",
      verified: true,
      delivered,
      cleaned: delivered,
      archived,
      removedAt: archived ? delivered : null,
      deliveries: [{
        id: key + "@" + delivered,
        at: delivered,
        bytes: 123456789,
        removedAt: archived ? delivered : null,
      }],
    };
  });
  const episodes = [75, 7, 45, 100].map((progress, i) => {
    const key = "e-" + (101 + i), hash = String(i + 1).repeat(40);
    return {
      key,
      id: key,
      hash,
      show: series,
      showId: 1,
      seriesKey: "s-1",
      season: 1,
      episode: i + 1,
      title: series + " · S01E0" + (i + 1),
      episodeTitle: ["Harbour", "A letter", "The fog", "A light"][i],
      state: i === 3 ? "transfer-ready" : "downloading",
      attempts: 1,
      health: {
        networkReady: true,
        session: "fixture",
        active: true,
        alternateSearch: i === 2,
        decision: i === 3 ? "progress" : "stall",
        observedAt: now - 10000,
        lastProgressAt: now - 7200000,
        bytes: progress * 10000000,
        idleMs: 7150000,
        events: [{
          at: now - 3600000,
          until: now - 10000,
          count: 12,
          decision: i === 3 ? "progress" : "stall",
        }],
      },
      progress,
    };
  });
  const review = {
    id: "review-tracked-" + "a".repeat(32) + "-episodes",
    title: "The Glass Orchard",
    review: true,
    reviewKind: "identity",
    reason: "Two titles share one episode number.",
    state: "blocked",
    candidates: [{
      id: 87,
      name: "The Crossing",
      kind: "episode",
      provider: "TVmaze",
      date: "2026-10-12",
      number: "S02E03",
      revision: "abc",
      match: {
        id: 1001,
        title: "Ferry at dusk",
        number: "S02E03",
        date: "2026-10-12",
        revision: "def",
      },
    }],
  };
  return {
    live: {
      rows: episodes.map((r) => ({
        id: r.hash,
        session: "fixture",
        title: r.title,
        state: r.progress === 100 ? "seeding" : "downloading",
        seed: r.progress === 100,
        progress: r.progress,
        bytes: r.progress * 10000000,
        total: 1e9,
        speed: 0,
        peers: 0,
      })),
      observed: now,
      revision: "L",
      stale: false,
    },
    catalog: {
      rows: count ? [...movie, ...episodes, review] : [],
      shows: [],
      decisions: [],
      incidents: [],
      observed: now - 2000,
      revision: "C",
      stale: false,
    },
    operation: { status: "Idle" },
    history: [],
    capabilities: { operate: true },
  };
}
export const fixtureRules = {
  profile: "devvm-nordvpn-local",
  agent: "pi",
  enabled: false,
  cron: "0 2,8,14,22 * * *",
  admission: "open" as const,
  owner: null,
  region: "US",
  movies: true,
  limit: 20,
  searches: 20,
  downloads: 8,
  batch: 100,
  concurrency: 4,
  retryHours: 24,
  minimumBytes: 21474836480,
  seedTime: "5m",
  stallMinutes: 30,
  episodeLimit: 3,
  movieLimit: 3,
  configured: { enabled: true, titles: ["e-103"], candidateMaxAgeHours: 48, cooldownHours: 48 },
  installed: { enabled: true, titles: ["e-103"], candidateMaxAgeHours: 48, cooldownHours: 48 },
  nativeReady: true,
  local: true,
  remaining: 7,
};
export function synthetic(count = 118, agesInHours?: number[]) {
  const { catalog, live } = fixture(count, Date.now(), agesInHours);
  return {
    source: {
      ...catalog,
      receipts: catalog.rows.flatMap((r) => "deliveries" in r ? r.deliveries.map((e) => e.id) : []),
      remaining: 7,
    },
    downloads: count ? live.rows : [],
  };
}
