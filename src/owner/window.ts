import { possessionOf, prepareOwnerView } from "./view.ts";
import type { Query, Row, Window } from "./protocol.ts";

type Index = ReturnType<typeof prepareOwnerView>;
type Entry = Index["library"][number];
type Card = Entry["card"];
const text = (value: string, n: number) =>
  value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  ).slice(0, n);
const windows = new WeakMap<Index, ReturnType<typeof build>>();
function build(index: Index) {
  const cache = new Map<string, Entry[]>();
  const byId = new Map(index.library.map((e) => [e.card.id, e]));
  const asEntry = (c: Card): Entry =>
    byId.get(c.id) ?? { card: c, membership: [], terms: c.title.normalize("NFKC").toLowerCase() };
  const active = new Set(index.active);
  for (const rows of index.byHash.values()) for (const row of rows) active.add(row);
  const recent = index.orders.delivery.filter((e) => completed(e.row));
  for (const e of index.library) {
    if (
      e.row &&
      (["selected", "seed-stopped", "transfer-ready"].includes(e.row.state ?? "") ||
        e.row.state === "wanted" && index.intents.has(e.row.key!))
    ) active.add(e.row);
  }
  const queue = [...active].filter((r) => !completed(r)).map((r) => {
    const entry = asEntry(index.cards.get(r)!);
    if (r.state === "wanted" && index.intents.has(r.key!)) {
      return { ...entry, card: { ...entry.card, label: "Accepted" } };
    }
    return entry;
  });
  const combined = [...queue, ...recent];
  const review = index.decisions.map(asEntry);
  const tonight: Entry[] = [];
  const sections = new Map<string, Row["section"]>();
  function addSection(section: Row["section"], entries: Entry[]) {
    for (const entry of entries) {
      if (sections.has(entry.card.id)) continue;
      sections.set(entry.card.id, section);
      tonight.push(entry);
    }
  }
  addSection("arrived", index.arrivals.slice(0, 8).map((e) => asEntry(e.card)));
  addSection("flight", queue.slice(0, 6));
  addSection("decision", review.slice(0, 3));
  if (!tonight.length) addSection("library", index.orders.delivery.slice(0, 8));
  function matches(query: Query) {
    if (query.view === "explore" && query.collection) {
      const selected = new Map(query.collection.map((id, i) => [id, i]));
      return index.library.filter((e) => e.card.key && selected.has(e.card.key))
        .sort((a, b) => selected.get(a.card.key!)! - selected.get(b.card.key!)!);
    }
    if (query.view === "tonight") return tonight;
    if (query.view === "queue") return query.activeOnly ? queue : combined;
    if (query.view === "review") return review;
    if (query.view === "library" && query.shelf) {
      const [series, season] = query.shelf.split(":");
      if (series === "shows") {
        return index.orders[query.sort].filter((e) => e.card.phase === "series");
      }
      const summary = index.episodes.get(series);
      const show = index.library.find((e) => e.card.key === series && e.card.phase === "series");
      if (!summary || !show) return [];
      if (season === undefined) {
        return summary.numbers.map((n) => {
          const { held, missing, unaired } = summary.part.get(n)!;
          return {
            membership: [],
            terms: "",
            card: {
              ...show.card,
              phase: "season",
              id: "season:" + series + ":" + n,
              title: "Season " + n,
              subtitle: show.card.title,
              label: held + " present, " + missing + " missing, " + unaired + " yet to air",
            },
          };
        });
      }
      return (summary.part.get(Number(season))?.rows ?? []).map((row) => {
        const card = index.cards.get(row) ?? index.library.find((e) => e.card.id === row.id)?.card;
        if (!card) throw Error("Missing episode in projection");
        return {
          row,
          membership: [],
          terms: "",
          card: {
            ...card,
            episode: null,
            show: null,
            title: "E" + String(row.episode).padStart(2, "0") + " · " +
              (row.episodeTitle || "Resolve identity"),
            subtitle: [row.airDate, show.card.title].filter(Boolean).join(" · "),
          },
        };
      });
    }
    const q = query.q.normalize("NFKC").toLowerCase().trim();
    const all = index.orders[query.sort];
    if (!q) return all;
    const key = query.sort + "/" + q;
    let result = cache.get(key);
    if (!result) {
      let base = all;
      for (let i = q.length - 1; i > 0; i--) {
        const prior = cache.get(query.sort + "/" + q.slice(0, i));
        if (prior) {
          base = prior;
          break;
        }
      }
      result = base.filter((e) => e.terms.includes(q));
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(key, result);
    }
    return result;
  }
  const lead = queue.find((e) => e.row?.hash && e.card.phase === "unknown") ??
    queue.find((e) => e.row?.hash);
  const recovering = queue.flatMap((e) =>
    e.row?.state === "downloading" && e.row.health?.recovery && e.row.health.session ? [e.row] : []
  );
  // Never add counts from different boots, polls or competing claims.
  let recovery;
  const h = recovering[0]?.health;
  if (
    h &&
    recovering.every((r) =>
      r.health?.session === h.session && r.health?.observedAt === h.observedAt
    ) &&
    new Set(recovering.map((r) => r.hash)).size === recovering.length
  ) {
    const count = (state: string) =>
      recovering.filter((r) => r.health?.recovery?.state === state).length;
    const admitted = count("admitted"), waiting = count("pending");
    const gaining = recovering.filter((r) =>
      r.health?.recovery?.state === "admitted" && r.health.decision === "progress" &&
      r.health.recovery.elapsed
    ).length;
    const vpn = recovering.filter((r) =>
      r.health?.recovery?.state === "pending" && r.health.recovery.block === "vpn"
    ).length;
    const summary = [
      admitted && admitted + " admitted",
      gaining + " gaining bytes",
      waiting && waiting + (waiting === vpn ? " waiting on VPN" : " pending"),
      count("owner") && count("owner") + " owner pause",
      count("isolated") && count("isolated") + " isolated",
    ];
    if (admitted || waiting || count("owner") || count("isolated")) {
      recovery = summary.filter(Boolean).join(" · ") + " · " +
        new Date(h.observedAt).toISOString().slice(11, 19) + "Z";
    }
  }
  return { matches, byId, queue, lead, recovery, sections };
}
function completed(row: Entry["row"]) {
  return !!row && row.handoff === "matched" && possessionOf(row) === "verified";
}
export function stage(row: Entry["row"]) {
  if (!row) return;
  if (row.reported && !row.archived) {
    return ["Reported", "Still on disk · replacement waiting for verified removal"];
  }
  const copy = possessionOf(row);
  if (copy === "archived") return ["Archived", "Removed locally · receipt kept"];
  if (copy === "missing") {
    return ["Missing", "Absent at last check · review before requesting a copy"];
  }
  if (row.delivered) {
    if (row.copyCheck?.verifiedAt === row.delivered && row.copyCheck.state === "offline") {
      return ["Storage offline", "Restore the enrolled volume · no proof of absence"];
    }
    if (!completed(row)) return ["Check evidence", "Delivery or possession unconfirmed"];
    return [
      "Verified " + row.delivered.slice(11, 16),
      (row.cleaned ? "Staging cleared" : "Cleanup pending") + " · v Receipt",
    ];
  }
  if (row.handoff === "published" && !row.reason?.startsWith("Recorded error")) {
    return ["Published · checking", "Receipt pending catalog transition"];
  }
  const h = row.health, r = h?.recovery;
  if (row.state === "downloading" && h && r) {
    const at = " · Seen " + new Date(h.observedAt).toISOString().slice(11, 19) + "Z";
    const block = r.block === "vpn" ? "VPN" : r.block;
    switch (r.state) {
      case "owner":
        return ["Owner pause", r.ownerPause + " · Review resume"];
      case "paused":
        return ["Paused", "Origin unknown · inspect before resume" + at];
      case "isolated":
        return ["Isolated", "Interrupted probe · operator inspection" + at];
      case "pending":
        return ["Pending", (block ? "Waiting on " + block : "Waiting for slot") + at];
      case "unknown":
        if (
          h.decision === "progress" && r.from != null && h.bytes != null && r.elapsed &&
          h.bytes > r.from
        ) {
          const change = Number(((h.bytes - r.from) / 1048576).toFixed(2));
          return [
            "Downloading",
            "+" + change + " MiB / " + r.elapsed / 1000 + "s · No copy yet" + at,
          ];
        }
        break;
      case "starting":
        return ["Probing", "Waiting for admission" + at];
      case "admitted": {
        const mib = (v: number) => Number((v / 1048576).toFixed(2));
        const observed = r.from != null && h.bytes != null && r.elapsed
          ? mib(r.from) + " → " + mib(h.bytes) + " MiB / " + r.elapsed / 1000 + "s · "
          : "";
        return h.decision === "progress" && observed
          ? ["Resumed", observed + "Last growth" + at]
          : ["Admitted", observed + "No growth yet · Recheck" + at];
      }
    }
  }
  switch (row.state) {
    case "wanted":
      return;
    case "selected":
      return ["Selected", "Submission pending · no copy yet"];
    case "downloading":
      return ["Downloading", "Awaiting verification"];
    case "seeding":
      return ["Seeding", "Awaiting verification"];
    case "seed-stopped":
      return ["Seed stopped", "Awaiting detach confirmation"];
    case "transfer-ready":
      return row.reason?.startsWith("Recorded error")
        ? ["Copy failed", "Staging kept · inspect destination"]
        : ["Ready to copy", "Detach confirmed · awaiting verification"];
  }
}
function project({ card: c, row }: Entry): Row {
  const step = stage(row);
  const code = c.episode == null
    ? ""
    : " · S" + String(c.season).padStart(2, "0") + "E" + String(c.episode).padStart(2, "0");
  return {
    id: c.id,
    key: c.key,
    title: text((c.show || c.title) + code, 512),
    year: c.year,
    subtitle: c.subtitle ? text(c.subtitle, 512) : undefined,
    label: text(
      completed(row)
        ? "Verified on disk"
        : step?.[0] ?? (c.kind === "message" ? "Question" : c.label),
      120,
    ),
    recent: completed(row) || undefined,
    evidence: row?.choice ?? (c.label === "Accepted" ? "Search queued · no copy yet" : step?.[1]),
    phase: c.phase,
    delivered: row?.delivered ?? undefined,
    hash: row?.hash?.toLowerCase(),
  };
}
export function windowFor(
  source: object,
  query: Query,
  reading: { observed: number; revision: string },
  freshness: Window["freshness"],
): Window {
  const index = prepareOwnerView(source, null);
  let cached = windows.get(index);
  if (!cached) windows.set(index, cached = build(index));
  const list = cached.matches(query), size = query.limit;
  const at = query.anchor ? list.findIndex((e) => e.card.id === query.anchor) : -1;
  const offset =
    Math.floor(Math.min(at < 0 ? query.offset : at, Math.max(0, list.length - 1)) / size) * size;
  const pin = query.anchor && at < 0 ? cached.byId.get(query.anchor) : undefined;
  const card = (entry: Entry) => ({
    ...project(entry),
    section: query.view === "tonight" ? cached.sections.get(entry.card.id) : undefined,
  });
  return {
    revision: reading.revision,
    observedAt: new Date(reading.observed).toISOString(),
    freshness,
    offset,
    total: list.length,
    items: list.slice(offset, offset + size).map(card),
    previous: list.slice(Math.max(0, offset - size), offset).map(card),
    next: list.slice(offset + size, offset + 2 * size).map(card),
    pin: pin ? project(pin) : undefined,
    lead: cached.lead ? project(cached.lead) : undefined,
    titles: index.titles,
    unread: index.arrivals.length,
    decisions: index.decisions.length,
    transfers: cached.queue.length,
    recovery: query.view === "queue" ? cached.recovery : undefined,
  };
}
