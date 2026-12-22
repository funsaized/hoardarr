import { span } from "../owner_trace.ts";
import { artworkIndex } from "./view.ts";
import { digest } from "../../extensions/models/_lib/briefs.ts";
import { byteCount } from "./stats.ts";
import { indexRemovals, removalPredicate, removalProjection } from "../removal_reading.ts";
import { queryPages } from "../swamp.ts";
import {
  currentSelection,
  endReason,
  membershipRevision,
  verifiedDelivery,
} from "../../extensions/models/_lib/requests.ts";
import { releaseHold, releaseHolds } from "../../extensions/models/_lib/policy.ts";
import { artworkRevision } from "../../extensions/models/_lib/artwork.ts";
import { episodeCoverage, type Projection, reviewRows, trackedIncidents } from "./reviews.ts";
// The browser only sees these projections. Provider responses can include private locators.
export const catalogPredicate = removalPredicate + " || " +
  '(modelName == "request-metadata" && specName == "requestTargets" && "observed" in attributes) || (modelName == "artwork" && specName == "artwork") || (modelName == "requests" && specName in ["request","releaseChoice","displayLabel","artworkChoice","message","brief","briefDecision","briefRun","copyReading","arrivalMark","arrivalReading"]) || (modelName == "pipeline" && specName in ["deliveryReceipt","feedBudget"]) || (modelName == "movie-catalog" && specName == "movie") || (modelName == "episode-catalog" && specName in ["episode", "showList"]) || (modelName == "pipeline" && specName in ["archive","operatorDecision","transferObservation", "catalogIdentity", "searchState", "releaseSwitch", "episodeReview", "identityReview"] && (specName in ["episodeReview","identityReview"] || !("resolved" in attributes) || !attributes.resolved)) || (modelName == "pipeline" && specName == "feedReview" && attributes.state in ["pending","deferred"]) || (modelName == "tracked-tv" && (specName in ["episodeList","seriesDecision","backoff"] || (specName == "refreshStatus" && attributes.state != "ready")))';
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
  'specName == "releaseChoice" ? {"facet":"releaseChoice","data":{"target":attributes.target,"mode":attributes.mode,"hash":"candidate" in attributes ? attributes.candidate.infoHash : ""}} : ' +
  'specName == "requestTargets" ? {"facet":"coverage","data":{"at":attributes.checkedAt,"episodes":attributes.observed}} : ' +
  'specName == "displayLabel" ? {"labelKey":attributes.subject, "label":attributes.name} : ' +
  'specName in ["request","brief","artworkChoice","message","briefDecision","copyReading","arrivalMark","arrivalReading","feedBudget"] ? {"facet":specName,"data":attributes} : ' +
  'specName == "briefRun" ? {"facet":specName,"data":{"id":attributes.id,"briefId":attributes.brief.id,"createdAt":attributes.createdAt,"occurrence":attributes.occurrence,"state":attributes.state,"deadline":attributes.deadline,"picks":attributes.picks.map(p,{"id":p.id,"title":p.title,"year":p.year,"subject":"subject" in p ? p.subject : null})}} : ' +
  'specName == "deliveryReceipt" ? {"facet":specName,"data":{"key":attributes.item,"at":attributes.receipt.verifiedAt,"name":name,"sha":attributes.receipt.manifestSha256,"bytes":attributes.receipt.totalBytes,"destination":attributes.receipt.destination,"fileKey":attributes.receipt.key,"manifestKey":attributes.manifest.key,"aggregate":attributes.manifest.aggregateSha256,"total":attributes.manifest.totalBytes}} : ' +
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
  '"recovery":"recovery" in attributes ? attributes.recovery : null,' +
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
export type Transfer = {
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
export type Saved = {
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
function matchingObservation(
  row: Record<string, unknown>,
  records: Map<string, Record<string, unknown>>,
) {
  const suffix = row.showName
    ? `episode-${row.catalogId ?? row.tmdbEpisodeId}`
    : `movie-${row.catalogId ?? row.tmdbId}`;
  const health = records.get("transfer-health-" + suffix);
  if (!health || String(health.hash).toLowerCase() !== String(row.infoHash).toLowerCase()) {
    return undefined;
  }
  const { decision, observedAt, idleMs, byteRate, metadataMs, lastProgressAt, etaSeconds, events } =
    health;
  return {
    session: health.sessionKey ?? sessionKey(health.session),
    recovery: health.recovery ?? undefined,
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
  const proofs = new Map<string, Record<string, unknown>[]>();
  function handoff(key: string, r: Record<string, unknown>) {
    const ordinal = (Array.isArray(r.previousDeliveries) ? r.previousDeliveries.length : 0) + 1;
    const fileKey = key.replace(/^m-/, "");
    const list = proofs.get(key) ?? [];
    const records = list.filter((d) =>
      String(d.name).startsWith("delivery-" + key + "-" + ordinal + "-")
    );
    const d = records[0];
    if (
      records.length !== 1 || !d || d.fileKey !== fileKey || d.manifestKey !== fileKey ||
      d.aggregate !== d.sha || d.total !== d.bytes ||
      d.name !== "delivery-" + key + "-" + ordinal + "-" + d.sha ||
      list.filter((other) => other.at === d.at).length !== 1
    ) return;
    if (!r.transferredAt) return r.status === "transfer-ready" ? "published" : undefined;
    if (
      d.at === r.transferredAt && d.sha === r.sha256 && d.bytes === r.bytes &&
      d.destination === r.remotePath && verifiedDelivery(r)
    ) return "matched";
  }
  const choices = new Map<string, string>();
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
      case "releaseChoice":
        if (d.mode !== "automatic") {
          choices.set(
            d.target,
            d.mode === "hold" ? "Held for your choice" : "Locked #" + String(d.hash).slice(-8),
          );
        }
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
        if (!proofs.has(d.key)) proofs.set(d.key, []);
        proofs.get(d.key)!.push(d);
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
          topic: d.input.text?.slice(0, 200),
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
  const artwork = artworkIndex(results.flatMap((row) => {
    const record = row.imageRecord;
    return record &&
        (!record.override ||
          pins[record.subject] ===
            artworkRevision({
              subject: record.subject,
              source: record.source,
              attribution: record.attribution,
            }))
      ? [record]
      : [];
  }));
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
        choice: r.transferredAt
          ? undefined
          : choices.get((r.showName ? "e-" : "m-") + (r.catalogId ?? r.tmdbEpisodeId ?? r.tmdbId)),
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
        handoff: handoff(
          String((r.showName ? "e-" : "m-") + (r.catalogId ?? r.tmdbEpisodeId ?? r.tmdbId)),
          r,
        ),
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
