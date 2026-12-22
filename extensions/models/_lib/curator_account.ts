// Reconcile prior commitments under the requests writer. Existing automation owns
// its admissions and the regional counter. Never rerun discovery or refund a scan.
import { z } from "npm:zod@4.5.1";
import { libraryItemId, movieCatalogId } from "./catalog_identity.ts";
import { ReleaseEvidence, weekStart } from "./release_feed.ts";
import { type Account, type Demand, reserveDemand } from "./media_reservation.ts";
import { RequestSchema } from "./requests.ts";
import type { Runtime } from "./runtime.ts";

type Row = Record<string, unknown>;
export async function accountLegacy(
  ctx: Runtime,
  book: Account,
  installation: string,
  discovery: string,
  movies: Row[],
  requests: z.infer<typeof RequestSchema>[],
  now: Date,
  film: number,
) {
  const week = weekStart(now);
  const events: Array<z.infer<typeof Demand> & { at: string; requestId?: string }> = [];
  let ambiguous = false;
  const add = (
    row: Row,
    source: "brief" | "digital" | "feed",
    at: string,
    ref: string,
    region?: string,
    requestId?: string,
  ) => {
    if (weekStart(new Date(at)) !== week || Date.parse(at) > +now) return;
    const rows = movies.filter((m) =>
      row.tmdbId && row.tmdbId === m.tmdbId || row.imdbId && row.imdbId === m.imdbId ||
      row.localId && row.localId === m.localId || row.catalogId && row.catalogId === m.catalogId
    );
    if (
      rows.length !== 1 ||
      ["tmdbId", "imdbId", "year"].some((k) => row[k] && rows[0][k] && row[k] !== rows[0][k])
    ) {
      ambiguous = true;
      return;
    }
    const target = "m-" + movieCatalogId(rows[0]);
    events.push({
      source,
      target,
      at,
      attempt: libraryItemId(installation, JSON.stringify([source, ref, at])),
      region,
      estimate: film,
      requestId,
    });
  };
  for (const { attributes: r, name } of await ctx.readModelData(discovery, "digitalReleaseMovie")) {
    add(
      r,
      "digital",
      z.iso.datetime().parse(r.discoveredAt),
      name,
      z.string().length(2).parse(r.region),
    );
  }
  for (const m of movies) {
    if (m.releaseEvidence) {
      const e = ReleaseEvidence.parse(m.releaseEvidence);
      add(m, "feed", e.observedAt, e.feed + "/" + movieCatalogId(m), e.region);
    }
  }
  for (const r of requests) {
    if (r.discovery?.automatic && !book.charges.some((c) => c.requestId === r.id)) {
      add(r.intent.media, "brief", r.acceptedAt, r.id, undefined, r.id);
    }
  }
  const before = book.decisions.length;
  for (
    const { at, requestId, ...d } of events.sort((a, b) =>
      a.at.localeCompare(b.at) || a.attempt.localeCompare(b.attempt)
    )
  ) {
    if (book.decisions.some((x) => x.attempt === d.attempt)) continue;
    // These are earlier admissions, even when today's proposed limits would deny them.
    if (book.charges.some((x) => x.uncertain)) {
      ambiguous = true;
      break;
    }
    const result = reserveDemand(book, d, {
      count: Number.MAX_SAFE_INTEGER,
      regional: Number.MAX_SAFE_INTEGER,
      weekly: Number.MAX_SAFE_INTEGER,
      film,
    }, new Date(at));
    if (result === "reserved") book.charges.at(-1)!.requestId = requestId;
    else if (result !== "shared") ambiguous = true;
  }
  return { ambiguous, changed: before !== book.decisions.length };
}
