import { supplemental } from "./supplemental.ts";
import { Policy } from "../../src/board_policy.ts";
import { boardGuard } from "./guard.ts";
import { catalogClient } from "./catalog-client.ts";
import type { Start } from "./catalog-worker.ts";
import { indexedReads } from "./catalog-library.ts";
import {
  correlated,
  mark,
  sampleLoop,
  span,
  traceEnvelope,
  tracing,
} from "../../src/owner_trace.ts";
import { indexRemovals, removalPredicate, removalProjection } from "../../src/removal_reading.ts";
import { queryPages } from "../../src/swamp.ts";
import {
  currentSelection,
  endReason,
  membershipRevision,
  verifiedDelivery,
} from "../../extensions/models/_lib/requests.ts";
import { releaseHold, releaseHolds } from "../../extensions/models/_lib/policy.ts";
import { dirname } from "node:path";
import { syncDirectory } from "../../extensions/models/_lib/durable.ts";
import { CommandResponse, parseCommand, Preview } from "./commands.ts";
import {
  LibraryProblem,
  permittedOperations,
  problem,
  Request as Frame,
} from "../../src/library_contract.ts";
import {
  artworkIndex,
  Automation,
  catalogIndex,
  OwnerQuery,
  ownerView,
} from "../../src/owner_view.ts";
import { artworkRevision } from "../../extensions/models/_lib/artwork.ts";
import { artworkCache } from "./artwork-cache.ts";
import { boardTransport, librarySocket } from "./library-socket.ts";
import { briefReads, briefWriteOps, digest } from "../../extensions/models/_lib/briefs.ts";
import { boardChanges } from "./changes.ts";
import { chatSocket, ChatStreams } from "../../src/chat_stream.ts";
import { journalStream } from "./journal.ts";
import { itemFeed, overview, runFeed } from "./feed.ts";
import { episodeCoverage, type Projection, reviewRows, trackedIncidents } from "./reviews.ts";
import { byteCount, libraryStats, measured, TransferMeter, validRange } from "./stats.ts";
// The browser only sees these projections. Provider responses can include private locators.
export const catalogPredicate = removalPredicate + " || " +
  '(modelName == "request-metadata" && specName == "requestTargets" && "observed" in attributes) || (modelName == "artwork" && specName == "artwork") || (modelName == "requests" && specName in ["request","displayLabel","artworkChoice","message","brief","briefDecision","briefRun","copyReading","arrivalMark","arrivalReading"]) || (modelName == "pipeline" && specName in ["deliveryReceipt","feedBudget"]) || (modelName == "movie-catalog" && specName == "movie") || (modelName == "episode-catalog" && specName in ["episode", "showList"]) || (modelName == "pipeline" && specName in ["archive","operatorDecision","transferObservation", "catalogIdentity", "searchState", "releaseSwitch", "episodeReview", "identityReview"] && (specName in ["episodeReview","identityReview"] || !("resolved" in attributes) || !attributes.resolved)) || (modelName == "pipeline" && specName == "feedReview" && attributes.state in ["pending","deferred"]) || (modelName == "tracked-tv" && (specName in ["episodeList","seriesDecision","backoff"] || (specName == "refreshStatus" && attributes.state != "ready")))';
const catalogFields = [
  "attempts",
  "catalogId",
  "localId",
  "tmdbEpisodeId",
  "tmdbId",
  "infoHash",
  "archivedAt",
  "showTmdbId",
  "seriesCatalogId",
  "seriesLocalId",
  "tvmazeSeriesId",
  "tvmazeEpisodeId",
  "numbering",
  "identityLinks",
  "showName",
  "seasonNumber",
  "episodeNumber",
  "episodeTitle",
  "title",
  "status",
  "transferredAt",
  "remotePath",
  "sha256",
  "wrongDeliveryHash",
  "bytes",
  "year",
  "airDate",
  "localCleanedAt",
  "replacementRequestedAt",
  "yearCorrectedAt",
  "copyRequestedAt",
];
export const catalogProjection = removalPredicate + ' ? {"facet":"removal","data":' +
  removalProjection + "} : " + 'specName == "artwork" ? {"imageRecord":attributes} : ' +
  'specName == "requestTargets" ? {"facet":"coverage","data":{"at":attributes.checkedAt,"episodes":attributes.observed}} : ' +
  'specName == "displayLabel" ? {"labelKey":attributes.subject, "label":attributes.name} : ' +
  'specName in ["request","brief","artworkChoice","message","briefDecision","copyReading","arrivalMark","arrivalReading","feedBudget"] ? {"facet":specName,"data":attributes} : ' +
  'specName == "briefRun" ? {"facet":specName,"data":{"id":attributes.id,"briefId":attributes.brief.id,"createdAt":attributes.createdAt,"occurrence":attributes.occurrence,"state":attributes.state,"deadline":attributes.deadline,"picks":attributes.picks.map(p,{"id":p.id,"title":p.title,"year":p.year,"subject":"subject" in p ? p.subject : null})}} : ' +
  'specName == "deliveryReceipt" ? {"facet":specName,"data":{"key":attributes.item,"at":attributes.receipt.verifiedAt}} : ' +
  'specName in ["episodeReview","identityReview"] && "resolved" in attributes && attributes.resolved ? {"facet":"closed","data":{"id":name,"title":attributes.title,"observedAt":createdAt,"reason":attributes.reason,"details":"details" in attributes ? attributes.details : []}} : ' +
  'specName == "operatorDecision" ? {"operatorDecision": attributes} : ' +
  'specName == "seriesDecision" ? {"decisionKey": name, "revision": attributes.revision} : ' +
  'specName == "episodeList" ? {"trackedList": name, "observedAt": attributes.observedAt, "trackedTmdbId": "tmdbId" in attributes.tracked ? attributes.tracked.tmdbId : null, "sourceShow": {"id": attributes.show.id, "name": attributes.show.name, "premiered": attributes.show.premiered}, "episodes": attributes.episodes.map(e, {"id": e.id, "name": e.name, "season": e.season, "number": e.number, "type": e.type, "alternate": "alternate" in e ? e.alternate : [], "airstamp": "airstamp" in e ? e.airstamp : null, "airdate": "airdate" in e ? e.airdate : null})} : ' +
  'specName == "releaseSwitch" ? {"switchKey": attributes.key,"attemptId":attributes.attemptId, "phase": attributes.phase, "createdAt":attributes.createdAt,"bytes":attributes.bytes,"oldHash": attributes.oldHash, "newHash": attributes.candidate.infoHash, "rank": attributes.candidate.rank, "updatedAt": attributes.updatedAt} : ' +
  'specName == "archive" ? {"archiveKey": attributes.key, "removedAt": attributes.archivedAt, "files": attributes.entries.map(e, {"name":e.relativePath, "bytes":e.bytes})} : ' +
  'specName == "feedReview" ? {"reviewKey": name, "title": attributes.title, "reason": attributes.reason, "eligibleAt": "eligibleAt" in attributes ? attributes.eligibleAt : null} : ' +
  'specName == "backoff" ? {"facet":"tvmazeBackoff","data":attributes.retryAt} : ' +
  'specName == "refreshStatus" ? {"reviewKey": name, "observedAt":createdAt, "title": attributes.title, "reason": attributes.state, "retryAt": attributes.retryAt, "choices": "choices" in attributes ? attributes.choices.map(c, {"id": c.id, "name": c.name, "premiered": c.premiered}) : []} : ' +
  'specName in ["episodeReview", "identityReview"] ? {"reviewKey": name, "title": attributes.title, "reason": attributes.reason, "details": "details" in attributes ? attributes.details : [], "provider": "provider" in attributes ? attributes.provider : "tmdb", "entityType": "entityType" in attributes ? attributes.entityType : null, "localIds": "localIds" in attributes ? attributes.localIds : null, "ids": "ids" in attributes ? attributes.ids : [attributes.tmdbId]} : ' +
  'specName == "searchState" ? {"searchAttempts": attributes.attempts, "issues": "issues" in attributes ? attributes.issues : {}, "sourceSuccess": "sourceSuccess" in attributes ? attributes.sourceSuccess : {}} : ' +
  'specName == "catalogIdentity" ? {"catalogKey": attributes.catalogKey, "localId": attributes.id} : ' +
  'specName == "transferObservation" ? {' +
  '"observationKey": name, "hash": attributes.sample.hash, "session": "session" in attributes.sample ? attributes.sample.session : null, "decision": attributes.decision, "alternateSearch": "alternateSearch" in attributes && attributes.alternateSearch, "events": "events" in attributes ? attributes.events : [], ' +
  '"observedAt": attributes.sample.observedAt,"active":attributes.sample.active,"networkReady":attributes.sample.networkReady,"bytes":"bytes" in attributes.sample ? attributes.sample.bytes : null, "idleMs": attributes.idleMs, ' +
  '"lastProgressAt": "lastProgressAt" in attributes ? attributes.lastProgressAt : null, ' +
  '"etaSeconds": "etaSeconds" in attributes ? attributes.etaSeconds : null, ' +
  '"metadataMs": "metadataMs" in attributes ? attributes.metadataMs : null, "byteRate": "byteRate" in attributes ? attributes.byteRate : null} : ' +
  'specName == "showList" ? {"shows": attributes.shows.map(show, ' +
  '{"tmdbId": show.tmdbId, "name": show.name})} : {' +
  catalogFields.map((field) => `"${field}": "${field}" in attributes ? attributes.${field} : null`)
    .concat(
      '"previousDeliveries": "previousDeliveries" in attributes && attributes.previousDeliveries != null ? attributes.previousDeliveries.filter(d, "transferredAt" in d && d.transferredAt != null).map(d, {"at": d.transferredAt, "status":"status" in d ? d.status : null, "remotePath":"remotePath" in d ? d.remotePath : null, "sha256":"sha256" in d ? d.sha256 : null, "wrongDeliveryHash":"wrongDeliveryHash" in d ? d.wrongDeliveryHash : null, "missingAt":"missingAt" in d ? d.missingAt : null, "removedAt": "archivedAt" in d ? d.archivedAt : null, "bytes": "bytes" in d ? d.bytes : null}) : []',
      '"rejections": "rejectedReleases" in attributes && attributes.rejectedReleases != null ? attributes.rejectedReleases.map(d, {"at": d.rejectedAt, "hash": d.infoHash, "reason": "reason" in d ? d.reason : null}) : []',
      '"error": "error" in attributes && attributes.error != null && attributes.error != ""',
      '"hold": "error" in attributes && attributes.error in ' + JSON.stringify(releaseHolds) +
        " ? attributes.error : null",
      '"rankedCount": size("rankedReleases" in attributes ? attributes.rankedReleases : [])',
      '"noMatchReason": "noMatchReason" in attributes ? attributes.noMatchReason : null',
    ).join(", ") +
  "}";
type Transfer = {
  id: string;
  name: string;
  status: string;
  progress?: number;
  speed?: number;
  peers?: number;
  uploaded?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  recovery?: "pending" | "starting" | "isolated";
};
type Saved = {
  id: string;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  eta?: number;
  addedAt: number;
};
// Internal join key only. The owner projection strips it from all public readings.
export const sessionKey = (value: unknown) =>
  typeof value === "string" && value.length ? digest(["transfer-session", value]) : undefined;
export function transfers(
  downloads: Transfer[],
  seeds: Transfer[],
  saved: Saved[],
  recoveryBlock?: string,
  telemetrySession?: string,
) {
  const session = sessionKey(telemetrySession);
  const disk = new Map(saved.map((row) => [row.id, row]));
  const rows = new Map<
    string,
    {
      id: string;
      title: string;
      state: string;
      session?: string;
      recovery?: Transfer["recovery"];
      recoveryBlock?: string;
      progress?: number;
      speed?: number;
      peers?: number;
      rank?: number;
      uploaded?: number;
      seed?: boolean;
      bytes?: number;
      total?: number;
      eta?: number;
    }
  >();
  // getItems() is newest first. Torlink promotes the oldest waiting item first.
  const waiting = downloads.filter((d) => d.status === "queued").reverse();
  const ranks = new Map(waiting.map((row, i) => [row.id, i + 1]));
  for (const row of [...downloads, ...seeds]) {
    const snapshot = disk.get(row.id);
    const matches = snapshot && snapshot.progress === row.progress;
    rows.set(row.id, {
      id: row.id,
      session,
      title: row.name,
      state: row.recovery === "pending" ? "queued" : row.status,
      ...(row.recovery ? { recovery: row.recovery } : {}),
      ...(row.recovery === "pending" && recoveryBlock ? { recoveryBlock } : {}),
      progress: row.progress,
      speed: row.speed,
      peers: row.peers,
      rank: ranks.get(row.id),
      uploaded: row.uploaded,
      seed: seeds.includes(row),
      bytes: byteCount(row.downloadedBytes)
        ? row.downloadedBytes
        : matches
        ? snapshot.downloadedBytes
        : undefined,
      total: byteCount(row.totalBytes) ? row.totalBytes : snapshot?.totalBytes,
      eta: row.speed && snapshot?.totalBytes && matches
        ? Math.max(0, (snapshot.totalBytes - snapshot.downloadedBytes) / row.speed)
        : undefined,
    });
  }
  return [...rows.values()];
}
async function live(meter: TransferMeter) {
  const response = await fetch("http://127.0.0.1:9161/downloads", {
    signal: AbortSignal.timeout(4000),
    redirect: "error",
  });
  if (!response.ok) throw new Error("Torlink unavailable");
  const { downloads, seeds, recoveryBlock, telemetrySession } = await response.json();
  meter.observe(Date.now(), telemetrySession, downloads, seeds);
  let saved: Saved[] = [];
  if (downloads.length) {
    try {
      saved = JSON.parse(
        await Deno.readTextFile(Deno.env.get("TORLINK_STATE_DIR") + "/data/queue.json"),
      );
    } catch { /* Live progress remains useful while optional byte counters are unavailable. */ }
  }
  return transfers(downloads, seeds, saved, recoveryBlock, telemetrySession);
}
function matchingObservation(
  row: Record<string, unknown>,
  records: Map<string, Record<string, unknown>>,
) {
  const suffix = row.showName
    ? `episode-${row.catalogId ?? row.tmdbEpisodeId}`
    : `movie-${row.catalogId ?? row.tmdbId}`;
  const health = records.get("transfer-health-" + suffix);
  if (!health || health.hash !== row.infoHash) return undefined;
  const { decision, observedAt, idleMs, byteRate, metadataMs, lastProgressAt, etaSeconds, events } =
    health;
  return {
    session: health.sessionKey ?? sessionKey(health.session),
    bytes: health.bytes,
    networkReady: health.networkReady,
    active: health.active,
    alternateSearch: health.alternateSearch,
    decision,
    observedAt,
    idleMs,
    byteRate,
    metadataMs,
    lastProgressAt,
    etaSeconds,
    events,
  };
}
const rejectionCodes = new Set([
  "no-releases",
  "no-acceptable-release",
  "identity-mismatch-rejected",
  "episode-token-mismatch",
  "not-1080p-web",
  "cam-ts-tc",
  "executable-archive",
  "pack",
  "low-seeders",
  "too-large",
  "source-not-allowed",
  "title-mismatch",
  "year-mismatch",
]);
export function rejectionSummary(value: unknown) {
  if (typeof value !== "string" || !value) return null;
  const codes = value.replace(/^no-acceptable-release: /, "").split(",").filter((code) =>
    rejectionCodes.has(code)
  );
  return codes.length ? codes.join(", ") : "Waiting for an eligible release";
}
// Only a class crosses the API. A source error can contain a private locator.
export function sourceFailure(message?: string) {
  if (
    /\b(?:401|403)\b|missing (?:api.?key|token|credentials?)|unauthori[sz]ed/i.test(message ?? "")
  ) return "credentials";
  if (/\b429\b|rate[- ]?limit|too many requests/i.test(message ?? "")) return "rate-limit";
  return "unavailable";
}
export function searchDetails(attempt: Record<string, unknown> | undefined, rankedCount: unknown) {
  if (!attempt) return undefined;
  return {
    outcome: attempt.outcome,
    searchedAt: attempt.searchedAt,
    partial: attempt.partial === true,
    lastSuccessfulAt: attempt.lastSuccessfulAt,
    nextSearchAt: attempt.nextSearchAt,
    rankedCount,
  };
}
export async function catalog(repo?: string, pageSize = 5000) {
  const signal = AbortSignal.timeout(600000);
  const raw = await queryPages<ReturnType<typeof JSON.parse>>(
    catalogPredicate,
    catalogProjection,
    pageSize,
    async (args) => {
      const child = span("launch");
      const result = await new Deno.Command(
        repo ? (Deno.env.get("HOARDARR_SWAMP") ?? "swamp") : "/usr/local/bin/swamp",
        {
          cwd: repo,
          args: [...args, "--json"],
          signal,
          stderr: "null",
        },
      ).output();
      child?.({ children: 1, bytes: result.stdout.length, status: result.code });
      if (!result.success) throw new Error("Catalog unavailable");
      const decode = span("decode");
      const page = JSON.parse(new TextDecoder().decode(result.stdout));
      decode?.({ rows: page.results.length });
      return page;
    },
  );
  return joinCatalog(raw);
}

export function joinCatalog(raw: ReturnType<typeof JSON.parse>[]) {
  const joined = span("join");
  if (raw.some((row) => !row || !Object.keys(row).length)) {
    throw Error("Incomplete catalog projection");
  }
  const results = [],
    intents = [],
    receipts = [],
    messages = [],
    briefs = [],
    saved = [],
    closed = [];
  const removalBatches: unknown[] = [];
  const checks = new Map(), marks: string[] = [];
  let arrivals, remaining = null, tvmazeBackoff;
  const runs = new Map(), decisions = [];
  type Occurrence = {
    id: string;
    createdAt: string;
    occurrence: string;
    state: string;
    deadline: string;
  };
  const schedules = new Map<
    string,
    { lastFriday?: string; pending?: Occurrence; latest?: Occurrence }
  >();
  const pins: Record<string, string> = {};
  const metadata: Projection[] = [];
  for (const row of raw) {
    const d = row.data;
    switch (row.facet) {
      case "tvmazeBackoff":
        tvmazeBackoff = d;
        break;
      case "artworkChoice":
        {
          const revision = artworkRevision(d);
          if (revision) pins[d.subject] = revision;
        }
        break;
      case "closed":
        closed.push({ ...d, state: "resolved" });
        break;
      case "coverage":
        for (const e of d.episodes) metadata.push({ ...e, observedAt: d.at });
        break;
      case "deliveryReceipt":
        receipts.push(d.key + "@" + d.at);
        break;
      case "removal":
        removalBatches.push(d);
        break;
      case "copyReading":
        checks.set(d.subject, d);
        break;
      case "arrivalMark":
        marks.push(d.id);
        break;
      case "arrivalReading":
        arrivals = d;
        break;
      case "feedBudget":
        remaining = d.remaining;
        break;
      case "brief":
        briefs.push({
          id: d.id,
          text: d.settings.text.slice(0, 300),
          timezone: d.settings.timezone,
          cadence: d.settings.cadence,
          paused: d.paused,
          revision: d.revision,
        });
        break;
      case "briefRun": {
        runs.set(d.id, d.picks);
        const summary = schedules.get(d.briefId) ?? {};
        const { id, createdAt, occurrence, state, deadline } = d;
        const record = { id, createdAt, occurrence, state, deadline };
        if (!summary.latest || summary.latest.createdAt < createdAt) summary.latest = record;
        if (state === "queued" && (!summary.pending || summary.pending.createdAt > createdAt)) {
          summary.pending = record;
        }
        if (
          occurrence.startsWith("friday-") &&
          (!summary.lastFriday || summary.lastFriday < occurrence)
        ) summary.lastFriday = occurrence;
        schedules.set(d.briefId, summary);
        break;
      }
      case "briefDecision":
        if (d.decision === "save") decisions.push(d);
        break;
      case "message":
        messages.push({
          id: d.id,
          actor: d.actor,
          createdAt: d.createdAt,
          subject: d.input.subject,
          requestId: d.requestId,
          requests: d.plan?.flatMap((p: { requestId?: string }) => p.requestId ?? []) ?? [],
          dispatch: d.dispatch,
          retries: d.retries,
          retryHold: d.retryHold,
          retryAt: d.retryAt,
          workingUntil: !d.reply ? d.claim?.until : undefined,
          waiting: !d.reply,
          answeredBy: d.answeredBy,
          question: d.reply?.kind === "question"
            ? d.plan ? d.input.text.slice(0, 350) : d.reply.text.slice(0, 500)
            : null,
        });
        break;
      case "request": {
        const { media } = d.intent,
          selection = currentSelection(d),
          series = media.mediaKind === "tv" ? media.tmdbId ?? media.catalogId : null;
        const revision = membershipRevision(d);
        const targets = d.targets?.map((
          t: { catalogId?: number; tmdbEpisodeId?: number; tmdbId?: number; mediaKind: string },
        ) =>
          t.mediaKind === "movie"
            ? "m-" + (t.catalogId ?? t.tmdbId)
            : "e-" + (t.catalogId ?? t.tmdbEpisodeId)
        ) ?? null;
        intents.push({
          id: d.id,
          title: media.title,
          originalTitle: media.originalTitle,
          selection,
          revision,
          series,
          targets,
          discovery: d.discovery,
          acceptedAt: d.acceptedAt,
          endedAt: d.endedAt,
          endReason: endReason(d),
          finale: d.finale,
        });
        if (!d.endedAt && ["follow", "through-finale"].includes(selection.scope)) {
          results.push({ followId: d.id, series, revision, ...selection });
        }
        if (selection.scope === "movie" && targets?.length === 1) {
          results.push({ requestId: d.id, movieId: Number(targets[0].slice(2)) });
        }
        break;
      }
      default:
        results.push(row);
    }
  }
  for (const d of decisions) {
    const pick = runs.get(d.run)?.find((p: { id: string }) => p.id === d.pick);
    if (pick) {
      saved.push({
        title: pick.title,
        year: pick.year,
        brief: d.brief,
        pick: d.pick,
        subject: pick.subject,
      });
    }
  }
  const attemptsByKey = indexRemovals(removalBatches);
  const identities = new Map<string, string>();
  for (const row of results) {
    if (row.catalogKey) identities.set(row.catalogKey, row.localId);
  }
  const artwork = artworkIndex(results.flatMap((row) => row.imageRecord ? [row.imageRecord] : []));
  const art = (key: string) => artwork.get(key);
  const labels = new Map<string, string>();
  const followBySeries = new Map<
    number,
    { id: string; revision: string; scope: string; season?: number }[]
  >();
  for (const r of results) {
    if (r.labelKey) labels.set(r.labelKey, r.label);
    if (r.followId) {
      const list = followBySeries.get(r.series) ?? [];
      list.push({ id: r.followId, revision: r.revision, scope: r.scope, season: r.season });
      followBySeries.set(r.series, list);
    }
  }
  const configured = results.find((row: { shows?: unknown[] }) => Array.isArray(row.shows));
  const shows = (configured?.shows ?? []).map((s: { tmdbId: number; name: string }) => ({
    id: identities.get("s-" + s.tmdbId) ?? s.tmdbId,
    key: "s-" + s.tmdbId,
    name: labels.get("s-" + s.tmdbId) ?? s.name,
    providerName: s.name,
    artwork: art("s-" + s.tmdbId),
    follows: followBySeries.get(s.tmdbId) ?? [],
  }));
  const observations = new Map<string, Record<string, unknown>>();
  for (const row of results) {
    if (row.observationKey) observations.set(row.observationKey, row);
  }
  const switches = new Map(
    results.filter((r: { switchKey?: string }) => r.switchKey).map((
      r: { switchKey: string },
    ) => [r.switchKey, r]),
  );
  const requestsByMovie = new Map<number, string[]>();
  for (const r of results) {
    if (!r.requestId) continue;
    const ids = requestsByMovie.get(r.movieId) ?? [];
    ids.push(r.requestId);
    requestsByMovie.set(r.movieId, ids);
  }
  const searches = results.find((row: { searchAttempts?: unknown }) => row.searchAttempts);
  const attempts = searches?.searchAttempts ?? {};
  const removals = new Map<string, { archiveKey: string; removedAt: string; files: unknown[] }>(
    results.filter((r: { archiveKey?: string }) => r.archiveKey).map((
      r: { archiveKey: string; removedAt: string; files: unknown[] },
    ) => [r.archiveKey, r] as const),
  );
  const projection = {
    coverage: episodeCoverage(results, metadata, labels),
    intents,
    receipts,
    arrivals,
    marks,
    briefs: briefs.map((b) => ({ ...b, ...schedules.get(b.id) })),
    messages,
    saved,
    remaining,
    closed,
    pins,
    incidents: [
      ...trackedIncidents(results, tvmazeBackoff),
      ...Object.entries(searches?.issues ?? {}).map(([source, issue]) => {
        const current = issue as {
          message?: string;
          category?: ReturnType<typeof sourceFailure>;
          openedAt?: string;
          affected: string[];
          observedAt: string;
          nextProbeAt?: string;
        };
        return {
          source,
          kind: current.category ?? sourceFailure(current.message),
          openedAt: current.openedAt,
          affected: current.affected,
          observedAt: current.observedAt,
          nextProbeAt: current.nextProbeAt,
          lastSuccess: searches?.sourceSuccess?.[source],
        };
      }),
    ],
    decisions: results.filter((r: { operatorDecision?: unknown }) => r.operatorDecision).map((
      r: { operatorDecision: unknown },
    ) => r.operatorDecision),
    shows,
    rows: [
      ...reviewRows(results),
      ...results.filter((r: Record<string, unknown>) =>
        !r.imageRecord && !r.labelKey && !r.followId && !r.operatorDecision && !r.decisionKey &&
        !r.trackedList &&
        !r.switchKey && !r.reviewKey &&
        !r.requestId && !r.archiveKey && !r.searchAttempts &&
        !r.shows && !r.observationKey && !r.catalogKey
      ).map((
        r: Record<string, unknown>,
      ) => ({
        // Used by resolution to distinguish same-named candidates. Stripped by OwnerView.
        providerId: r.showName ? r.showTmdbId : r.tmdbId,
        localIdentity: r.showName ? r.seriesLocalId : r.localId,
        attempts: r.attempts,
        hold: releaseHold(r.showName ? "episode" : "movie", r.infoHash, r.hold),
        removals: attemptsByKey.get(
          (r.showName ? "e-" : "m-") + (r.catalogId ?? r.tmdbEpisodeId ?? r.tmdbId),
        ),
        copyCheck: checks.get(
          (r.showName ? "e-" : "m-") + (r.catalogId ?? r.tmdbEpisodeId ?? r.tmdbId),
        ),
        key: (r.showName ? "e-" : "m-") + (r.catalogId ?? r.tmdbEpisodeId ?? r.tmdbId),
        artwork: art((r.showName ? "e-" : "m-") + (r.catalogId ?? r.tmdbEpisodeId ?? r.tmdbId)) ??
          (r.showName ? art("s-" + (r.seriesCatalogId ?? r.showTmdbId)) : undefined),
        seriesArtwork: r.showName ? art("s-" + (r.seriesCatalogId ?? r.showTmdbId)) : undefined,
        id: r.localId ??
          identities.get(
            r.showName ? `e-${r.catalogId ?? r.tmdbEpisodeId}` : `m-${r.catalogId ?? r.tmdbId}`,
          ) ??
          (r.showName ? `e-${r.catalogId ?? r.tmdbEpisodeId}` : `m-${r.catalogId ?? r.tmdbId}`),
        health: matchingObservation(r, observations),
        releaseSwitch: switches.get(
          r.showName ? `e-${r.catalogId ?? r.tmdbEpisodeId}` : `m-${r.catalogId ?? r.tmdbId}`,
        ),
        search: searchDetails(
          attempts[
            String(r.showName ? r.catalogId ?? r.tmdbEpisodeId : "m-" + (r.catalogId ?? r.tmdbId))
          ],
          r.rankedCount,
        ),
        hash: r.infoHash,
        requestIds: r.showName ? undefined : requestsByMovie.get(Number(r.catalogId ?? r.tmdbId)),
        replacementRequest: !r.showName && !r.wrongDeliveryHash && !r.archivedAt &&
            (r.transferredAt
              ? r.status === "transferred" && r.localCleanedAt && verifiedDelivery(r)
              : ["selected", "downloading", "seeding", "seed-stopped", "failed"].includes(
                String(r.status),
              ))
          ? requestsByMovie.get(Number(r.catalogId ?? r.tmdbId))?.at(-1)
          : undefined,
        archived: !!r.archivedAt,
        removedAt: r.archivedAt,
        removal: (() => {
          if (!r.archivedAt) return undefined;
          const removal = removals.get(
            (r.showName ? "e-" : "m-") + (r.catalogId ?? r.tmdbEpisodeId ?? r.tmdbId),
          );
          return removal?.removedAt === r.archivedAt ? removal : undefined;
        })(),
        showId: r.seriesLocalId ?? identities.get("s-" + (r.seriesCatalogId ?? r.showTmdbId)) ??
          r.showTmdbId,
        ...(r.tvmazeSeriesId
          ? {
            source: "TVmaze · aired order",
            sourceUrl: "https://www.tvmaze.com/shows/" + r.tvmazeSeriesId,
          }
          : {}),
        identityLinks: Object.values(
          (r.identityLinks ?? {}) as Record<
            string,
            { provider?: string; actor?: string; reason?: string }
          >,
        )
          .map((link) => ({ provider: link.provider, actor: link.actor, reason: link.reason })),
        seriesKey: r.showName ? "s-" + (r.seriesCatalogId ?? r.showTmdbId) : undefined,
        providerName: r.showName ?? r.title,
        providerEpisodeTitle: r.episodeTitle,
        follows: r.showName
          ? followBySeries.get(Number(r.showTmdbId ?? r.seriesCatalogId)) ?? []
          : undefined,
        show: r.showName
          ? labels.get("s-" + (r.seriesCatalogId ?? r.showTmdbId)) ?? r.showName
          : r.showName,
        season: r.seasonNumber,
        episode: r.episodeNumber,
        episodeTitle: labels.get("e-" + (r.catalogId ?? r.tmdbEpisodeId)) ?? r.episodeTitle,
        title: r.showName
          ? `${labels.get("s-" + (r.seriesCatalogId ?? r.showTmdbId)) ?? r.showName} · S${
            String(r.seasonNumber).padStart(2, "0")
          }E${String(r.episodeNumber).padStart(2, "0")}`
          : labels.get("m-" + (r.catalogId ?? r.tmdbId)) ?? r.title,
        state: r.status,
        delivered: r.transferredAt,
        verified: verifiedDelivery(r) && !r.wrongDeliveryHash,
        ...(r.wrongDeliveryHash && !r.showName && verifiedDelivery(r) &&
            String(r.infoHash).toLowerCase() === r.wrongDeliveryHash
          ? { reported: true }
          : {}),
        deliveries: deliveryEvents(
          String((r.showName ? "e-" : "m-") + (r.catalogId ?? r.tmdbEpisodeId ?? r.tmdbId)),
          r,
        ),
        rejections: r.rejections,
        replacementRequestedAt: r.replacementRequestedAt,
        yearCorrectedAt: r.yearCorrectedAt,
        copyRequestedAt: r.copyRequestedAt,
        cleaned: r.localCleanedAt,
        year: r.year,
        airDate: r.airDate,
        reason: r.error
          ? "Recorded error · inspect operator status"
          : rejectionSummary(r.noMatchReason),
      })),
    ],
  };
  joined?.({ rows: raw.length });
  return projection;
}
// Keep a delivery's identity when a replacement moves it into the historical list.
export function deliveryEvents(key: string, r: Record<string, unknown>) {
  const records = Array.isArray(r.previousDeliveries) ? [...r.previousDeliveries] : [];
  records.push({ ...r, at: r.transferredAt, removedAt: r.archivedAt });
  const events = new Map<
    string,
    {
      id: string;
      verified?: boolean;
      reported?: boolean;
      at: string;
      missingAt?: string;
      removedAt?: string;
      bytes: number | null;
    }
  >();
  for (const receipt of records) {
    if (typeof receipt?.at !== "string" || !Number.isFinite(Date.parse(receipt.at))) continue;
    const at = new Date(receipt.at).toISOString();
    const id = key + "@" + at;
    const reported = !!receipt.wrongDeliveryHash || events.get(id)?.reported;
    events.set(id, {
      id,
      at,
      ...(reported ? { reported: true } : {}),
      verified: !reported && (verifiedDelivery({ ...receipt, transferredAt: at }) ||
        events.get(id)?.verified),
      ...(receipt.missingAt ? { missingAt: receipt.missingAt } : {}),
      removedAt: receipt.removedAt ?? events.get(id)?.removedAt,
      bytes: byteCount(receipt.bytes) ? receipt.bytes : events.get(id)?.bytes ?? null,
    });
  }
  return [...events.values()];
}
export function cache<T>(
  load: () => Promise<T>,
  interval: (value: T) => number,
  changed?: (value: T, previous: T | undefined) => void,
  equal?: (a: T, b: T) => boolean,
  failed?: () => void,
  validate?: (value: T) => void,
  label: "catalog" | "policy" | "live" = "catalog",
) {
  let generation = 0, checkedGeneration = -1, sharedWhileRefreshing = false;
  let expiryAnnounced = false;
  let data: T | undefined,
    changedAt: number | null = null,
    observed: number | null = null,
    revision: string | null = null,
    stale = true,
    next = 0,
    pending: Promise<void> | undefined;
  const read = async (waitForReading: boolean | "available" = true, early = 0) => {
    if (Date.now() >= next - (stale ? 0 : early) && !pending) {
      mark("miss", { generation });
      const startedAtGeneration = generation;
      pending = Promise.resolve().then(async () => {
        const loaded = span(label);
        try {
          const value = await load();
          loaded?.({ generation: startedAtGeneration });
          if (generation !== startedAtGeneration) {
            mark("discard", { generation });
            return;
          }
          const previous = data;
          const compare = span("compare");
          const changedReading = previous === undefined || !equal?.(previous, value);
          compare?.();
          if (changedReading) {
            const checked = span("validate");
            validate?.(value);
            checked?.();
            changedAt = Date.now();
            data = value;
            revision = crypto.randomUUID();
          }
          observed = Date.now();
          expiryAnnounced = false;
          checkedGeneration = startedAtGeneration;
          const recovered = stale && previous !== undefined;
          stale = false;
          next = observed + interval(value);
          // A tab displaying a previous reading needs the new check time even if
          // no values changed. Keep the revision tied to the data.
          if (changedReading || recovered || sharedWhileRefreshing) changed?.(value, previous);
        } catch {
          if (generation !== startedAtGeneration) return;
          mark("failure", { generation });
          if (!stale) failed?.();
          stale = true;
          next = Date.now() + 15000;
        } finally {
          pending = undefined;
          sharedWhileRefreshing = false;
          if (generation !== startedAtGeneration) {
            next = 0;
            void read();
          }
        }
      });
    }
    if (!pending) mark("hit", { generation });
    if (early && pending && !stale && !expiryAnnounced && Date.now() >= next) {
      // A hung proactive renewal must revoke expired evidence even if a tab
      // is otherwise idle. Notify again when the new observation arrives.
      expiryAnnounced = sharedWhileRefreshing = true;
      failed?.();
    }
    // Expiring on time is different from a write or a transfer invalidation.
    // An explicit invalidation always requires a new reading.
    if (Date.now() < next && !stale && checkedGeneration === generation) {
      // Early renewal does not revoke unexpired evidence.
    } else if (waitForReading === "available" && !stale && checkedGeneration === generation) {
      if (pending) {
        mark("available", { generation });
        sharedWhileRefreshing = true;
      }
    } else if (waitForReading) await pending;
    return {
      rows: data ?? [],
      revision,
      observed,
      stale: stale || checkedGeneration !== generation,
      refreshing: !!pending && Date.now() >= next,
      changed: changedAt,
    };
  };
  return Object.assign(read, {
    invalidate(reason: "write" | "conflict" | "transfer" | "operation" = "write") {
      generation++;
      mark(reason, { generation });
      next = 0;
    },
  });
}
function commandOrigin(headers: Headers, origin?: string) {
  if (headers.get("host") === "127.0.0.1:9184") return "http://127.0.0.1:9184";
  if (origin && new URL(origin).host === headers.get("host")) return origin;
  return null;
}
export function localCommandRequest(headers: Headers, configured?: string) {
  const origin = commandOrigin(headers, configured);
  return !!origin && headers.get("origin") === origin;
}
async function boundedBody(req: Request, limit: number) {
  if (!req.body) return null;
  const reader = req.body.getReader(), bytes = new Uint8Array(limit);
  let n = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (n + value.length > limit) {
        await reader.cancel();
        throw new RangeError("frame");
      }
      bytes.set(value, n);
      n += value.length;
    }
    return n
      ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, n)))
      : null;
  } finally {
    reader.releaseLock();
  }
}
type Sources = {
  preload?: boolean;
  model?: Start;
  catalog: () => ReturnType<typeof catalog>;
  downloads: (meter: TransferMeter) => ReturnType<typeof live>;
  library: (frame: unknown) => Promise<unknown>;
  prepare?: () => Promise<void>;
  policyLead?: () => number;
  command: (request: string) => Promise<string>;
  stream: ReturnType<typeof journalStream>;
  chats: ChatStreams;
  signal?: AbortSignal;
  journal?: string;
  origin?: string;
};
export async function boardHandler(sources: Sources) {
  sampleLoop(sources.signal);
  const { stream, journal = "", origin, chats } = sources;
  let meter = new TransferMeter(journal ? journal + ".transfers" : undefined);
  try {
    await meter.restore();
  } catch {
    // Preserve a damaged checkpoint for recovery; the board can still measure this session.
    console.error("Could not restore transfer readings; collecting in memory");
    meter = new TransferMeter();
  }
  const changes = boardChanges();
  const model = sources.model
    ? catalogClient(sources.model, changes.publish, sources.signal)
    : undefined;
  const extra = model && sources.model ? supplemental(sources.model, sources.signal) : undefined;
  const artwork = artworkCache(journal ? journal + ".artwork" : undefined, async (digests) => {
    if (extra) return await extra.images(digests);
    const query = await new Deno.Command("/usr/local/bin/swamp", {
      args: [
        "data",
        "query",
        'modelName == "artwork" && specName == "image" && name in ' +
        JSON.stringify(digests.map((digest) => "image-" + digest)),
        "--limit",
        String(digests.length),
        "--select",
        "content",
        "--json",
      ],
      stderr: "null",
      signal: AbortSignal.timeout(8000),
    }).output();
    if (!query.success) throw Error("Artwork data query failed");
    return JSON.parse(new TextDecoder().decode(query.stdout)).results;
  });
  const libraryReads = new Set([
    "capabilities",
    "transfers.history",
    "automation.get",
    "automation.history",
    "owner.read",
    "briefs.preview",
    ...briefReads,
    "arrivals.get",
    "files.get",
    "messages.get",
    "messages.list",
    "requests.get",
    "library.find",
    "library.stats",
    "history.find",
    "cases.get",
  ]);
  const exposed = new Set(permittedOperations("board"));
  const callLibrary = librarySocket(sources.library);
  const guard = model && !sources.model?.repo
    ? boardGuard(() => changes.publish("catalog"), () => policies.invalidate("operation"))
    : undefined;
  const policies = cache(
    async (): Promise<Policy> => {
      if (!model) {
        return {
          rules: Automation.parse(
            await callLibrary({ version: 1, op: "automation.get", input: {} }, true),
          ),
        };
      }
      const policy = Policy.parse(await callLibrary({ installationPolicy: 1 }, true));
      if (guard) await guard.observe(policy);
      return policy;
    },
    () => 60000,
    (_value, previous) => {
      if (previous || model) changes.publish("catalog");
    },
    undefined,
    () => changes.publish("catalog"),
    undefined,
    "policy",
  );
  async function readRules(wait: boolean | "available" = true) {
    const { rows, ...rest } = await policies(wait);
    if (Array.isArray(rows)) return { ...rest, rows, weekly: undefined };
    return { ...rest, rows: guard ? guard.apply(rows.rules) : rows.rules, weekly: rows.weekly };
  }
  const readCatalog = cache(
    sources.catalog,
    // Sampling already stops when the last subscriber leaves. A catalog first
    // read while the page loads must have the same freshness window as a live one.
    () => 20000,
    () => changes.publish("catalog"),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
    () => changes.publish("catalog"),
    catalogIndex,
  );
  const readLive = cache(
    () => sources.downloads(meter),
    (rows) =>
      rows.some((r) => ["queued", "downloading"].includes(r.state)) ? 4000 : model ? 4000 : 14000,
    (rows, previous) => {
      const states = (items: typeof rows) =>
        items.map((r) => r.id + "=" + r.state).sort().join("|");
      if (!model && previous && states(rows) !== states(previous)) {
        readCatalog.invalidate("transfer");
      }
      changes.publish("live");
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
    () => changes.publish("live"),
    undefined,
    "live",
  );
  // Collect intervals while the dashboard is closed. Browser and background reads share the cache.
  const sample = () => {
    if (model) {
      void readLive(false, 750);
      void policies(false, sources.policyLead?.() ?? 12000).then(({ rows }) => {
        if (!Array.isArray(rows)) {
          void guard?.observe(rows);
          void sources.prepare?.();
        }
      });
    } else {
      void readLive();
      if (changes.watching) void readCatalog();
    }
  };
  sample();
  if (sources.preload && !model) {
    void readCatalog(false);
    void readRules(false);
  }
  const sampler = setInterval(sample, model ? 500 : 5000);
  const invalidate = (reason: "write" | "conflict" | "operation") => {
    if (model) model.invalidate(reason);
    else readCatalog.invalidate(reason);
  };
  Deno.unrefTimer(sampler);
  let flushing = false;
  const flush = setInterval(async () => {
    if (flushing) return;
    flushing = true;
    try {
      await meter.save();
    } catch {
      console.error("Could not persist transfer readings");
    } finally {
      flushing = false;
    }
  }, 60000);
  Deno.unrefTimer(flush);
  sources.signal?.addEventListener("abort", () => {
    clearInterval(sampler);
    clearInterval(flush);
  }, { once: true });

  const assets = new Map<string, { body: Uint8Array<ArrayBuffer>; type: string }>();
  for (
    const [route, file, type] of [
      ["/", "index.html", "text/html"],
      [
        "/board.js",
        "board.js",
        "text/javascript",
      ],
      ["/operations.json", "operations.json", "application/json"],
      ["/reference.js", "reference.js", "text/javascript"],
      ...[
        "appearance.js",
        "briefs.js",
        "artwork.js",
        "actions.js",
        "stats.js",
        "stats-readings.js",
        "night-shift-chart.js",
      ].map((
        file,
      ) => ["/" + file, file, "text/javascript"]),
      ...["stats.css", "plot.css"].map((file) => ["/" + file, file, "text/css"]),
      ...["instrument-serif-italic", "barlow-condensed-semibold"].map((name) => {
        const file = "stock/fonts/" + name + ".woff2";
        return ["/" + file, file, "font/woff2"];
      }),

      ["/favicon.svg", "favicon.svg", "image/svg+xml"],
      ["/board.css", "board.css", "text/css"],
    ]
  ) {
    assets.set(route, { body: await Deno.readFile(new URL(file, import.meta.url)), type });
  }
  type Run = {
    id: string;
    mode: string;
    status: string;
    started: number;
    finished?: number;
    runId?: string;
    subject?: string;
    subjectLabel?: string;
    commandKey?: string;
    authority?: string;
    fingerprint?: string;
    action?: string;
    revision?: string;
  };
  type Plan = { observed: string; acquisitions: string[]; deliveries: string[] };
  let history: Run[] = [], preview: Plan | null = null;
  let pendingSave = Promise.resolve();
  function save() {
    const value = JSON.stringify({ history, preview });
    pendingSave = pendingSave.catch(() => {}).then(async () => {
      // The unit grants exactly these two writable paths. Never follow a
      // stale temporary symlink, even after an interrupted journal write.
      const temporary = journal + ".new";
      await Deno.remove(temporary).catch((e) => {
        if (!(e instanceof Deno.errors.NotFound)) throw e;
      });
      const file = await Deno.open(temporary, { write: true, createNew: true, mode: 0o600 });
      try {
        const bytes = new TextEncoder().encode(value);
        let n = 0;
        while (n < bytes.length) n += await file.write(bytes.subarray(n));
        await file.sync();
      } finally {
        file.close();
      }
      await Deno.rename(temporary, journal);
      await syncDirectory(dirname(journal));
    });
    return pendingSave;
  }
  if (journal) {
    try {
      const saved = JSON.parse(await Deno.readTextFile(journal));
      history = saved.history.slice(0, 50);
      preview = Preview.safeParse(saved.preview).data ?? null;
      for (const h of history) {
        if (h.status === "Running") {
          h.status = "Interrupted · check operator status";
          h.finished = Date.now();
        }
      }
      await save();
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }
  let operation: Run = history[0] ?? { id: "", mode: "", status: "Idle", started: 0 };
  async function operate(run: Run, request: string) {
    try {
      const result = await sources.command(request);
      const reply = CommandResponse.parse(JSON.parse(result));
      if (reply.status !== "succeeded") {
        const reasons: Record<string, string> = {
          busy: "Another installation operation is running",
          inhibited: "Admissions are paused",
          stale: "Evidence changed. Reload this item before deciding",
          conflict: "Provider identity conflicts with the catalog",
          paused: "The downloader still reports this item paused",
          offline: "Downloader telemetry is unavailable",
        };
        if (reply.reason && Object.hasOwn(reasons, reply.reason)) {
          run.status = "Failed · " + reasons[reply.reason];
          return;
        }
        throw Error();
      }
      if (run.mode === "preview") preview = Preview.parse(reply.preview);
      run.runId = reply.runId ?? undefined;
      run.status = run.mode === "replace" && typeof reply.replacementStatus === "string"
        ? "Succeeded · " + reply.replacementStatus
        : "Succeeded";
    } catch {
      run.status = (run.mode === "confirm" || run.mode === "resolve")
        ? "Failed · check current candidates or installation status"
        : "Failed · inspect operator journal";
    } finally {
      run.finished = Date.now();
      if (run.subject || run.status.startsWith("Succeeded")) invalidate("operation");
      if (journal) await save();
      changes.publish("catalog");
    }
  }
  const handle = async (req: Request, info?: { completed: Promise<void> }) => {
    const headers = {
      "Cache-Control": "no-store",
      "X-Astra-Reading": changes.revision,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    };
    const url = new URL(req.url);
    const route = url.pathname;
    if (
      !commandOrigin(req.headers, origin) ||
      req.headers.has("origin") && !localCommandRequest(req.headers, origin)
    ) {
      return new Response(null, { status: 403, headers });
    }
    const artworkMatch = /^\/api\/artwork\/([a-f0-9]{64})$/.exec(route);
    if (artworkMatch && req.method === "GET") {
      try {
        const bytes = await artwork(artworkMatch[1]);
        if (!bytes) return new Response(null, { status: 404, headers });
        return new Response(bytes, {
          headers: {
            ...headers,
            "Content-Type": "image/jpeg",
          },
        });
      } catch {
        return new Response(null, { status: 503, headers: { ...headers, "Retry-After": "5" } });
      }
    }
    if (route.startsWith("/api/library/live/") && req.method === "GET") {
      const match = /^\/api\/library\/live\/(msg-[a-f0-9]{64})(\/stream)?$/.exec(route);
      if (!commandOrigin(req.headers, origin) || !match) {
        return new Response(null, { status: 403, headers });
      }
      return match[2]
        ? chats.subscribe(match[1], headers, info?.completed ?? req.signal)
        : Response.json(chats.snapshot(match[1]), { headers });
    }
    if (route === "/api/library" && req.method === "POST") {
      if (!localCommandRequest(req.headers, origin)) {
        return new Response(null, { status: 403, headers });
      }
      let readingOwner = false;
      try {
        let parsed;
        try {
          parsed = Frame.safeParse(await boundedBody(req, 32768));
        } catch (error) {
          return new Response(null, { status: error instanceof RangeError ? 413 : 400, headers });
        }
        if (!parsed.success) {
          return Response.json(problem("invalid", "operations"), { status: 400, headers });
        }
        const frame = parsed.data;
        if (!exposed.has(frame.op)) {
          return Response.json(problem("unauthorized", "operations"), { status: 403, headers });
        }
        if (frame.op === "owner.read") {
          readingOwner = true;
          const query = OwnerQuery.safeParse(frame.input);
          if (!query.success) {
            return Response.json(problem("invalid", "library"), { status: 400, headers });
          }
          // Only the interactive board opts in. In particular, don't freeze a
          // legacy "latest" receipt link to a previous delivery.
          const wait = req.headers.get("prefer") === "wait=0" && query.data.receipt !== "latest"
            ? "available"
            : true;
          if (model) {
            const observe = async () => {
              const [liveReading, policy] = await Promise.all([
                readLive(wait === true),
                readRules(wait === true),
              ]);
              const { rows: downloads, ...live } = liveReading;
              const rules = Array.isArray(policy.rows) ? null : {
                ...policy.rows,
                ...(policy.refreshing ? { refreshing: true } : {}),
                ...(policy.stale
                  ? { admission: "unknown" as const, nativeReady: false, stale: true }
                  : {}),
              };
              return {
                kind: "owner" as const,
                downloads,
                rules,
                weekly: policy.weekly,
                live: { ...live, source: "live" as const, stale: live.stale || live.refreshing },
                input: query.data,
                commands: query.data.item ? history : [],
                available: wait === "available",
              };
            };
            const job = await observe();
            const before = changes.revision;
            let view = await model.request(job);
            // A cold reconstruction or an explicit fence can outlast a live
            // sample. Use the new readings, including negative guard checks.
            // Don't queue a second scan or wait on optional work.
            if (
              before !== changes.revision ||
              !job.live.stale && Date.now() - (job.live.observed ?? 0) >= 4000 ||
              job.rules?.checkedAt && !job.rules.stale &&
                Date.now() - Date.parse(job.rules.checkedAt) >= 60000
            ) {
              view = await model.request(await observe());
            }
            const serialized = span("serialize");
            const response = Response.json(view, { headers });
            serialized?.();
            return response;
          }
          const [, , policy] = await Promise.all([
            readCatalog(false),
            readLive(),
            readRules(wait),
          ]);
          // A slow catalog check can outlast several downloader readings.
          await readCatalog(wait);
          const { rows: downloads, ...live } = await readLive();
          const { rows: source, ...catalog } = await readCatalog(wait);
          if (!("rows" in source)) {
            return Response.json(problem("unavailable", "library"), { status: 503, headers });
          }
          const rules = Array.isArray(policy.rows) ? null : {
            ...policy.rows,
            ...(policy.refreshing ? { refreshing: true } : {}),
            ...(policy.stale
              ? { admission: "unknown" as const, nativeReady: false, stale: true }
              : {}),
            remaining: source.remaining,
          };
          const viewed = span("owner");
          const view = ownerView(
            source,
            downloads,
            rules,
            catalog,
            { ...live, source: "live" },
            query.data,
            true,
            history,
          );
          viewed?.({ rows: view.items.length });
          const serialized = span("serialize");
          const response = Response.json(view, { headers });
          serialized?.();
          return response;
        }
        let value: unknown;
        if (extra && frame.op === "transfers.history") value = await extra.samples(frame.input);
        else if (model && indexedReads.has(frame.op)) {
          const policy = await readRules(false);
          const offline = policy.stale || policy.refreshing || Array.isArray(policy.rows) ||
            policy.rows.storage === "unconfirmed";
          value = await model.request({
            kind: "auxiliary",
            op: frame.op,
            input: frame.input,
            offline,
          });
        } else {
          if (model && (frame.op === "messages.put" || frame.op === "arrivals.ack")) {
            // Scheduling hint only. Authorization, errors and the mandatory
            // post-write invalidation are independent of delivery.
            void model.request({ kind: "saving" }).catch(() => {});
          }
          value = await callLibrary(frame, libraryReads.has(frame.op));
        }
        const failure = LibraryProblem.safeParse(value);
        if (failure.success) {
          const status =
            ({ conflict: 409, invalid: 400, blocked: 423, unauthorized: 403, unavailable: 503 })[
              failure.data.error
            ];
          if (status === 409) {
            invalidate("conflict");
            if (frame.op === "copies.remove") changes.publish("catalog");
          }
          return Response.json(failure.data, { status, headers });
        }
        if (!libraryReads.has(frame.op)) {
          invalidate("write");
          if (!model) changes.publish("catalog");
        }
        if (!model && Object.hasOwn(briefWriteOps, frame.op)) changes.publish("briefs");
        if (!model && frame.op === "arrivals.ack") changes.publish("arrivals");
        return Response.json(value, { headers });
      } catch {
        return Response.json(
          problem("unavailable", readingOwner ? "library" : "operations"),
          { status: 503, headers },
        );
      }
    }
    if (route.startsWith("/api/operate/") && req.method === "POST") {
      const mode = route.slice("/api/operate/".length);
      if (!["preview", "discover", "run", "confirm", "resolve", "replace"].includes(mode)) {
        return new Response(null, { status: 404, headers });
      }
      if (!localCommandRequest(req.headers, origin)) {
        return new Response(null, { status: 403, headers });
      }
      let data;
      try {
        data = await boundedBody(req, 4096) ?? {};
      } catch (error) {
        return new Response(null, { status: error instanceof RangeError ? 413 : 400, headers });
      }
      const parsed = parseCommand(mode, data);
      if (!parsed) return Response.json(problem("invalid", "operations"), { status: 400, headers });
      const commandKey = req.headers.get("X-Command-Key") ?? crypto.randomUUID();
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(commandKey)) {
        return new Response(null, { status: 400, headers });
      }
      const { request, subject, action, revision } = parsed;
      const fingerprint = new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(mode + "\n" + request)),
      ).toHex();
      let subjectLabel;
      if (subject && model) {
        const label = await model.request({ kind: "subject", subject }).catch(() => undefined);
        if (typeof label === "string") subjectLabel = label;
      } else if (subject) {
        const reading = await readCatalog(false);
        if ("rows" in reading.rows) {
          const item = reading.rows.rows.find((r) =>
            r.id === subject ||
            ("key" in r && (r.key === subject || r.requestIds?.includes(subject!)))
          );
          if (item) subjectLabel = String(item.title ?? subject);
        }
      }
      const prior = history.find((r) => r.commandKey === commandKey);
      if (prior) {
        return prior.fingerprint === fingerprint
          ? Response.json(prior, { headers })
          : Response.json({ code: "key-conflict", review: "operations" }, { status: 409, headers });
      }
      if (operation.status === "Running") {
        return Response.json({ code: "busy", review: "operations" }, { status: 409, headers });
      }
      operation = {
        id: crypto.randomUUID(),
        commandKey,
        fingerprint,
        authority: "board",
        action,
        revision,
        mode,
        status: "Running",
        started: Date.now(),
        subject,
        subjectLabel,
      };
      history = [operation, ...history].slice(0, 50);
      if (journal) {
        try {
          await save();
        } catch {
          operation.status = "Failed · could not reserve this command";
          operation.finished = Date.now();
          return Response.json(problem("unavailable", "operations"), { status: 503, headers });
        }
      }
      void operate(operation, request).catch(() => console.error("Board history write failed"));
      return Response.json(operation, { status: 202, headers });
    }
    if (req.method !== "GET") return new Response(null, { status: 405, headers });
    if (route === "/api/operations") {
      return commandOrigin(req.headers, origin)
        ? Response.json({ operation, history, preview }, { headers })
        : new Response(null, { status: 403, headers });
    }
    if (route === "/api/stats") {
      const range = url.searchParams.get("range") ?? "24h";
      if (!validRange(range)) return new Response(null, { status: 400, headers });
      const deliveryPage = Number(url.searchParams.get("deliveryPage") ?? 1);
      if (!Number.isSafeInteger(deliveryPage) || deliveryPage < 1 || deliveryPage > 50000) {
        return new Response(null, { status: 400, headers });
      }
      if (model) {
        const [liveReading, policy] = await Promise.all([readLive(false), readRules(false)]);
        const end = Date.now();
        try {
          const stats = await model.request({
            kind: "stats",
            range,
            end,
            sample: measured(range, meter, end),
            downloads: liveReading.rows,
            offline: Array.isArray(policy.rows) || policy.rows.storage === "unconfirmed",
            policyStale: policy.stale || policy.refreshing,
            liveStale: liveReading.stale || liveReading.refreshing,
            page: deliveryPage,
            summary: url.searchParams.get("summary") === "1",
          });
          return Response.json(stats, { headers });
        } catch {
          return new Response(null, { status: 503, headers });
        }
      }
      const [liveReading, catalogReading, policy] = await Promise.all([
        readLive(),
        readCatalog(false),
        readRules(),
      ]);
      const volumeUnavailable = !Array.isArray(policy.rows) &&
        policy.rows.storage === "unconfirmed";
      const stats = libraryStats(
        range,
        meter,
        "rows" in catalogReading.rows ? catalogReading.rows.rows : null,
        liveReading.rows,
        catalogReading.stale || policy.stale,
        liveReading.stale,
        Date.now(),
        {
          receipts: "receipts" in catalogReading.rows ? catalogReading.rows.receipts : [],
          volumeUnavailable,
        },
      );
      if (url.searchParams.get("summary") === "1") {
        const { buckets: _b, active: _a, recent: _r, ...summary } = stats;
        return Response.json(summary, { headers });
      }
      const page = Math.min(deliveryPage, Math.max(1, Math.ceil(stats.recent.length / 30)));
      return Response.json({
        ...stats,
        deliveryPage: page,
        activeCount: stats.active.length,
        active: stats.active.slice(0, 30),
        recent: stats.recent.slice((page - 1) * 30, page * 30),
      }, { headers });
    }
    if (route === "/api/reference/workflows") {
      try {
        return new Response(await Deno.readTextFile("assets/native/workflow-reference.json"), {
          headers: { ...headers, "Content-Type": "application/json" },
        });
      } catch {
        return new Response(null, { status: 503, headers });
      }
    }
    if (route === "/api/changes") {
      const stream = changes.stream(headers);
      if (stream.ok) void sources.prepare?.();
      return stream;
    }
    if (route === "/api/feed/stream") return stream(headers);
    if (route === "/api/feed") {
      const item = url.searchParams.get("item"), run = url.searchParams.get("run");
      try {
        const result = run
          ? await runFeed(run, url.searchParams.get("kind") ?? "workflow")
          : item
          ? extra ? await extra.events(item) : await itemFeed(item)
          : await overview();
        return result
          ? Response.json(result, { headers })
          : new Response(null, { status: 400, headers });
      } catch {
        return new Response(null, { status: 503, headers });
      }
    }
    // Pre-cutover tabs must reload. Never send a full unpaged library.
    if (route === "/api/board") {
      return new Response("Reload the library.", { status: 410, headers });
    }
    // Overlap the read-only Swamp queries with the browser's module loading.
    // Reconcile through owner.read after subscription, sharing any outstanding reads.
    if (!model && route === "/board.js" && localCommandRequest(req.headers, origin)) {
      const warm = () => {
        void readCatalog(false);
        void readRules(false);
      };
      if (info) void info.completed.then(() => setTimeout(warm, 0), () => {});
      else warm();
    }
    const asset = assets.get(route);
    return asset
      ? new Response(asset.body, {
        headers: { ...headers, "Content-Type": asset.type + "; charset=utf-8" },
      })
      : new Response(null, { status: 404, headers });
  };
  if (!tracing) return handle;
  return (req: Request, info?: { completed: Promise<void> }) => {
    const id = crypto.randomUUID();
    return correlated(id, async () => {
      const done = span("http");
      const response = await handle(req, info);
      response.headers.set("X-Astra-Trace", id);
      done?.({ status: response.status });
      return response;
    });
  };
}
if (import.meta.main) {
  mark("startup", undefined, 0);
  const chats = new ChatStreams();
  const transport = boardTransport("/run/hoardarr/board-library.sock");
  const publishers = Deno.listen({ transport: "unix", path: chatSocket });
  (async () => {
    for await (const publisher of publishers) void chats.receive(publisher);
  })();
  const handler = await boardHandler({
    preload: true,
    model: { path: Deno.args[0] + ".catalog" },
    origin: Deno.args[1],
    journal: Deno.args[0],
    stream: journalStream(),
    chats,
    catalog,
    downloads: live,
    library: (frame) =>
      transport.send(
        traceEnvelope(frame),
        !!frame && typeof frame === "object" && "installationPolicy" in frame,
      ),
    prepare: transport.prepare,
    policyLead: transport.policyLead,
    command: async (request) => {
      const socket = await Deno.connect({
        transport: "unix",
        path: "/run/hoardarr/board-command.sock",
      });
      try {
        const out = socket.writable.getWriter();
        await out.write(new TextEncoder().encode(request + "\n"));
        out.releaseLock();
        return await new Response(socket.readable).text();
      } finally {
        try {
          socket.close();
        } catch { /* already closed */ }
      }
    },
  });
  Deno.serve({ path: "/run/hoardarr-board/http.sock" }, handler);
}
