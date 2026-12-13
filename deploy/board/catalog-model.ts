/** Latest-resource inventory and projection. Only the Swamp CLI resolves the datastore.
 * A hint schedules work. It does not certify a snapshot. One sorted, bounded response
 * covers the entire inventory, or the candidate is rejected. */
import { createHash } from "node:crypto";
import { type Policy, type RegionalRow, weeklyReading } from "../../src/board_policy.ts";
import { z } from "npm:zod@4.5.1";
import { Message } from "../../extensions/models/_lib/inbox.ts";
import { catalogIndex, withOwnerSummary } from "../../src/owner_view.ts";
import { fileProjection } from "../../src/board_reading.ts";
import { mark, span } from "../../src/owner_trace.ts";
import type { Select } from "../../src/query_session.ts";
import {
  catalogPredicate,
  catalogProjection,
  joinCatalog,
  searchDetails,
  sessionKey,
  sourceFailure,
} from "./service.ts";

// Include even records that leave the attribute predicate. A resolved review,
// for instance, must remove the pending one even if it no longer projects.
const specs: Record<string, string[]> = {
  "*": ["digitalReleaseMovie", "digitalReleaseRun"],
  archives: ["request"],
  "request-metadata": ["requestTargets"],
  artwork: ["artwork"],
  requests: [
    "request",
    "displayLabel",
    "artworkChoice",
    "message",
    "brief",
    "briefDecision",
    "briefRun",
    "copyReading",
    "arrivalMark",
    "arrivalReading",
  ],
  pipeline: [
    "deliveryReceipt",
    "feedBudget",
    "archive",
    "operatorDecision",
    "transferObservation",
    "catalogIdentity",
    "searchState",
    "releaseSwitch",
    "episodeReview",
    "identityReview",
    "feedReview",
  ],
  "movie-catalog": ["movie"],
  "episode-catalog": ["episode", "showList"],
  "tracked-tv": ["episodeList", "seriesDecision", "backoff", "refreshStatus"],
};
export const scope = Object.entries(specs).map(([model, names]) =>
  "(" + (model === "*" ? "" : "modelName == " + JSON.stringify(model) + " && ") + "specName in " +
  JSON.stringify(names) + ")"
).join(" || ");

// A resource version has an independent data UUID. Also compare the logical
// identity, spec, version, time and length, including on version number reuse.
export const metadata = "[ns,modelName,modelType,modelId,specName,name,id,version,createdAt,size]";
const extra =
  'specName=="digitalReleaseRun" ? {"completedAt":attributes.completedAt,"region":attributes.region,"language":attributes.language} : ' +
  'specName=="digitalReleaseMovie" ? {"region":attributes.region,"discoveredAt":attributes.discoveredAt} : ' +
  'specName=="deliveryReceipt" ? ' + fileProjection +
  ' : specName=="briefRun" ? attributes : specName=="movie" ? {' +
  ["originalTitle", "imdbId", "missingAt", "releaseEvidence"].map((k) =>
    '"' + k + '":"' + k + '" in attributes ? attributes.' + k + " : null"
  ).join(",") +
  "} : {}";
export const fields = "[" + metadata + ",(" + catalogPredicate + ") ? (" + catalogProjection +
  ') : {"excluded":true},' + extra + "]";
export const projectionId = createHash("sha256").update(JSON.stringify([scope, fields])).digest(
  "hex",
);
const text = z.string().min(1);
const Descriptor = z.tuple([
  z.string(),
  text,
  text,
  text,
  text,
  text,
  text,
  z.number().int().nonnegative(),
  z.iso.datetime(),
  z.number().int().nonnegative(),
]);
export type Descriptor = z.infer<typeof Descriptor>;
export type Entry = [Descriptor, ReturnType<typeof JSON.parse>, ReturnType<typeof JSON.parse>];
export type Inventory = Map<string, Entry>;
export type Snapshot = { entries: Inventory; source: ReturnType<typeof joinCatalog> };
export type Source = {
  query: Select;
  hint: () => Promise<string | null>;
  inventory?: <T>(models: Record<string, string[]>) => Promise<T[]>;
  bind?: (expected: string | undefined) => void;
  preload?: () => void;
};
export function logical(d: Descriptor) {
  return JSON.stringify([d[0], d[2], d[3], d[5]]);
}
function same(a: Descriptor, b: Descriptor) {
  return a.every((value, i) => value === b[i]);
}
function checked(value: unknown) {
  const d = Descriptor.parse(value);
  if (!(Object.hasOwn(specs, d[1]) && specs[d[1]].includes(d[4])) && !specs["*"].includes(d[4])) {
    throw Error("Unexpected record scope");
  }
  return d;
}
// Disk rows are already minimized. Running minimize twice would hash the wrong
// session and erase evidence. Recheck tuple, scope and identity separately.
export function restoreEntries(rows: unknown[]): Inventory {
  const entries: Inventory = new Map();
  for (const entry of rows) {
    if (!Array.isArray(entry) || entry.length !== 3) throw Error("Broken checkpoint row");
    const [raw, body, extra] = entry;
    const descriptor = checked(raw), key = logical(descriptor);
    if (
      entries.has(key) ||
      (body !== false &&
        (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length)) ||
      !extra || typeof extra !== "object" || Array.isArray(extra)
    ) throw Error("Broken checkpoint data");
    entries.set(key, [descriptor, body, extra]);
  }
  return entries;
}
function minimize(entry: Entry) {
  const [desc, row, aux] = entry;
  if (row?.excluded === true) {
    entry[1] = false;
    return;
  }
  if (!row || typeof row !== "object" || !Object.keys(row).length) {
    throw Error("Missing projected fields");
  }
  if (["deliveryReceipt", "briefRun", "movie"].includes(desc[4]) && !aux) {
    throw Error("Missing secondary projection");
  }
  if (row.observationKey) {
    row.sessionKey = sessionKey(row.session);
    delete row.session;
  }
  if (row.searchAttempts) {
    for (const [key, value] of Object.entries(row.searchAttempts)) {
      row.searchAttempts[key] = searchDetails(value as Record<string, unknown>, undefined);
    }
    for (const issue of Object.values(row.issues) as { message?: string; category?: string }[]) {
      issue.category = sourceFailure(issue.message);
      delete issue.message;
    }
  }
  if (row.facet === "message") {
    const message = Message.parse(row.data);
    const { claim, input } = message;
    row.data = {
      ...message,
      claim: claim && { actor: claim.actor, until: claim.until },
      input: {
        ...input,
        key: input.key.startsWith("slot/")
          ? "slot/"
          : input.key.startsWith("brief/")
          ? "brief/"
          : "owner",
      },
    };
  }
  if (row.facet === "request") {
    const { id, intent, targets, acceptedAt, endedAt, expandedAt, finale, discovery } = row.data;
    const { url: _, ...media } = intent.media;
    row.data = {
      id,
      intent: { ...intent, media },
      targets,
      acceptedAt,
      endedAt,
      expandedAt,
      finale,
      discovery,
    };
  }
  if (desc[4] === "movie" || desc[4] === "episode") {
    // Only presence is used in the receipt verification predicate.
    for (const item of [row, ...row.previousDeliveries]) {
      item.remotePath = typeof item.remotePath === "string" && item.remotePath.length
        ? "present"
        : null;
    }
  }
}
function put(target: Inventory, entry: Entry) {
  if (!Array.isArray(entry) || entry.length !== 3) throw Error("Invalid projection tuple");
  const d = checked(entry[0]), key = logical(d);
  if (target.has(key)) throw Error("Duplicate latest version");
  minimize(entry);
  target.set(key, entry);
}

async function inventory(db: Source) {
  const done = span("inventory");
  const raw = db.inventory
    ? await db.inventory<Descriptor>(specs)
    : await db.query<Descriptor>(scope, metadata);
  const latest = new Map<string, Descriptor>();
  for (const value of raw) {
    const d = checked(value), key = logical(d);
    if (latest.has(key)) throw Error("Duplicate descriptor");
    latest.set(key, d);
  }
  done?.({ rows: latest.size });
  return latest;
}
function batchPredicate(descriptors: Descriptor[]) {
  const first = descriptors[0], parts = [];
  if (descriptors.every((d) => d[1] === first[1])) {
    parts.push("modelName == " + JSON.stringify(first[1]));
  }
  if (descriptors.every((d) => d[4] === first[4])) {
    parts.push("specName == " + JSON.stringify(first[4]));
  }
  // Use membership, never name ==, since Swamp follows rename markers for literal names.
  parts.push("id in " + JSON.stringify(descriptors.map((d) => d[6])));
  return parts.join(" && ");
}
const summarySpecs = new Set(["message", "arrivalMark", "arrivalReading", "feedBudget"]);
export function assemble(entries: Inventory, previous?: Snapshot, changed?: Set<string>): Snapshot {
  if (previous && changed?.size && [...changed].every((s) => summarySpecs.has(s))) {
    const updates = [];
    for (const [[, , , , spec], row] of entries.values()) {
      if (summarySpecs.has(spec) && row) updates.push(row);
    }
    const { messages, arrivals, marks, remaining } = joinCatalog(updates);
    const source = withOwnerSummary(previous.source, { messages, arrivals, marks, remaining });
    return { entries, source };
  }
  const source = joinCatalog(Array.from(entries.values(), (e) => e[1]).filter((r) => r !== false));
  const checked = span("validate");
  catalogIndex(source);
  checked?.({ rows: source.rows.length });
  return { entries, source };
}

export async function reconcile(db: Source, previous?: Snapshot, fence = () => 0) {
  const started = Date.now();
  let staged = previous?.entries ?? new Map<string, Entry>();
  if (!previous) {
    const all = await db.query<Entry>(scope, fields);
    for (const e of all) put(staged, e);
    mark("refresh", { rows: all.length });
  }
  // Each session inventory is a complete ordered read snapshot, including
  // Swamp's internal pages. A targeted read is usable only for that exact
  // version. Keep matching work across races and restart on missing bodies,
  // mismatched versions or a concurrent write hint. A source without snapshot
  // support must also pass a second inventory after the targeted reads.
  for (let pass = 0; pass < 5; pass++) {
    const before = await db.hint();
    // Each retry starts a brand new complete inventory. Capture the fence
    // immediately before it, after any earlier pass and targeted reads.
    const generation = fence();
    const observed = Date.now();
    const latest = await inventory(db);
    const next: Inventory = new Map();
    const missing: Descriptor[] = [];
    const changed = new Set<string>();
    for (const [key, d] of latest) {
      const row = staged.get(key);
      if (!row || !same(row[0], d)) missing.push(d);
      else next.set(key, row);
      const old = previous?.entries.get(key);
      if (!old || !same(old[0], d)) {
        changed.add(d[4]);
        if (old) changed.add(old[0][4]);
      }
    }
    if (previous) {
      for (const [key, [d]] of previous.entries) if (!latest.has(key)) changed.add(d[4]);
    }
    staged = next;
    for (let i = 0; i < missing.length; i += 1024) {
      const batch = missing.slice(i, i + 1024);
      const done = span("target");
      const predicate = batchPredicate(batch);
      const rows = await db.query<Entry>(predicate, fields);
      const expected = new Map(batch.map((d) => [logical(d), d]));
      if (db.inventory && rows.length) {
        // Swamp selects by immutable ID but opens content by name and
        // version. Deletion and recreation can reuse that path during I/O.
        // Recheck just the selected descriptors after reading the bytes,
        // even when no write hint arrived. Never stage an unconfirmed body.
        const remaining = new Set(expected.keys());
        for (const raw of await db.query<Descriptor>(predicate, metadata)) {
          const d = checked(raw), key = logical(d), wanted = expected.get(key);
          if (wanted && same(wanted, d) && !remaining.delete(key)) {
            throw Error("Duplicate target identity");
          }
        }
        for (const key of remaining) expected.delete(key);
      }
      for (const entry of rows) {
        const wanted = expected.get(logical(entry[0]));
        if (wanted && same(wanted, entry[0])) put(staged, entry);
      }
      done?.({ rows: rows.length });
    }
    const after = await db.hint();
    if (next.size !== latest.size || before !== after || missing.length && !db.inventory) {
      mark("discard", { depth: pass });
      continue;
    }
    const ordered = missing.length
      ? new Map(Array.from(latest.keys(), (k) => [k, next.get(k)!]))
      : next;
    const value = previous && !changed.size ? previous : assemble(ordered, previous, changed);
    mark(
      "reconcile",
      { rows: latest.size, depth: pass },
      performance.now() - (Date.now() - started),
    );
    return { value, observed, generation, hint: after, changed, first: !previous };
  }
  throw Error("No complete, stable catalog inventory");
}

// Catalog evidence can change independently of configuration. Cache just this
// calculation, for this snapshot, region, limit and UTC day.
const regional = new WeakMap<Snapshot, { key: string; value: ReturnType<typeof weeklyReading> }>();
export function weeklyFor(
  snapshot: Snapshot,
  rules: Policy["rules"],
  source: NonNullable<Policy["weekly"]>,
  now: Date,
) {
  const { model, language } = source;
  const { region, limit } = rules;
  const key = JSON.stringify([model, language, region, limit, now.toISOString().slice(0, 10)]);
  const prior = regional.get(snapshot);
  if (prior?.key === key) return prior.value;
  const records: RegionalRow[] = [];
  for (const [[, owner, , , spec], , extra] of snapshot.entries.values()) {
    if (owner === model && (spec === "digitalReleaseMovie" || spec === "digitalReleaseRun")) {
      records.push({ spec, data: extra });
    }
    if (spec === "movie" && extra?.releaseEvidence) {
      records.push({ spec, data: extra.releaseEvidence });
    }
  }
  const value = weeklyReading(records, region, limit, language, now);
  regional.set(snapshot, { key, value });
  return value;
}
