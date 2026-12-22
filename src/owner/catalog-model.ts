/** Latest-resource inventory and projection. Only the Swamp CLI resolves the datastore.
 * A hint schedules work. It does not certify a snapshot. One sorted, bounded response
 * covers the entire inventory, or the candidate is rejected. */
import { createHash } from "node:crypto";
import { type Policy, type RegionalRow, weeklyReading } from "../owner_policy.ts";
import { z } from "npm:zod@4.5.1";
import { Message } from "../../extensions/models/_lib/inbox.ts";
import { catalogIndex, withOwnerSummary } from "./view.ts";
import { fileProjection } from "../owner_reading.ts";
import { mark, span } from "../owner_trace.ts";
import type { Select } from "../query_session.ts";
import {
  catalogPredicate,
  catalogProjection,
  joinCatalog,
  searchDetails,
  sessionKey,
  sourceFailure,
} from "./projection.ts";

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
  paged?: boolean;
  readonly comparable?: boolean;
  query: Select;
  recent?: <T>(predicate: string, select: string, limit: number) => Promise<T[]>;
  hint: () => Promise<string | null>;
  inventory?: <T>(models: Record<string, string[]>) => Promise<T[]>;
  bind?: (expected: string | undefined) => void;
  preload?: () => void;
  recycle?: () => void;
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
  const ids = new Set<string>();
  for (const entry of rows) {
    if (!Array.isArray(entry) || entry.length !== 3) throw Error("Broken checkpoint row");
    const [raw, body, extra] = entry;
    const descriptor = checked(raw), key = logical(descriptor);
    if (
      entries.has(key) || ids.has(descriptor[6]) ||
      (body !== false &&
        (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length)) ||
      !extra || typeof extra !== "object" || Array.isArray(extra)
    ) throw Error("Broken checkpoint data");
    ids.add(descriptor[6]);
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
  // Compare destination identity without retaining the absolute path.
  const pathId = (value: string) => createHash("sha256").update(value).digest("hex");
  if (desc[4] === "deliveryReceipt" && typeof row.data.destination === "string") {
    row.data.destination = pathId(row.data.destination);
  }
  if (desc[4] === "movie" || desc[4] === "episode") {
    for (const item of [row, ...row.previousDeliveries]) {
      item.remotePath = typeof item.remotePath === "string" && item.remotePath.length
        ? pathId(item.remotePath)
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

// A session returns a complete, ordered array of JSON tuples. An exact match
// to the already validated inventory needs no new keys, tuples or maps.
// Any difference, including order or tuple width, takes the normal path.
function matchesInventory(raw: unknown[], previous: Inventory) {
  if (raw.length !== previous.size) return false;
  let i = 0;
  for (const [known] of previous.values()) {
    const item = raw[i++];
    if (!Array.isArray(item) || item.length !== known.length) return false;
    for (let j = 0; j < known.length; j++) if (known[j] !== item[j]) return false;
  }
  return true;
}
type Observation = { generation: number; observed: number; since: number; verified: number };
function advance(proof: Observation) {
  const at = Date.now();
  if (at < proof.verified) throw Error("Clock stepped back during catalog read");
  proof.verified = at;
  return { at, generation: proof.generation, observed: proof.observed };
}
function inventory(db: Source, proof: Observation): Promise<Map<string, Descriptor>>;
function inventory(
  db: Source,
  proof: Observation,
  prior?: Inventory,
): Promise<Map<string, Descriptor> | null>;
async function inventory(db: Source, proof: Observation, prior?: Inventory) {
  const done = span("inventory");
  function finish(rows: number) {
    const at = advance(proof);
    done?.({ rows, ...at });
  }
  const raw = db.inventory
    ? await db.inventory<Descriptor>(specs)
    : await db.query<Descriptor>(scope, metadata);
  if (prior && (db.inventory || db.paged) && matchesInventory(raw, prior)) {
    finish(prior.size);
    return null;
  }
  const latest = new Map<string, Descriptor>();
  const ids = new Set<string>();
  for (const value of raw) {
    const d = checked(value), key = logical(d);
    if (latest.has(key) || ids.has(d[6])) throw Error("Duplicate descriptor");
    ids.add(d[6]);
    latest.set(key, d);
  }
  finish(latest.size);
  return latest;
}
// Both pinned Swamp readers enforce CEL maxListElements on literal ID lists.
// The initial catalog can fit even when a later bulk import hits this limit.
const maxIds = 1000;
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

export async function reconcile(
  db: Source,
  previous?: Snapshot,
  fence = () => 0,
  drift?: () => void,
  settle?: (token: string, generation: number) => Promise<void>,
) {
  const started = performance.now();
  let staged = previous?.entries ?? new Map<string, Entry>();
  if (!previous) {
    const all = await db.query<Entry>(scope, fields);
    for (const e of all) put(staged, e);
    mark("refresh", { rows: all.length });
  }
  async function moved(pass: number, generation: number, token: string | null) {
    drift?.();
    mark("discard", { depth: pass });
    if (pass < 4 && token !== null) await settle?.(token, generation);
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
    const since = performance.now(), observed = Date.now();
    const proof = { generation, observed, since, verified: observed };
    const latest = await inventory(db, proof, previous?.entries);
    if (latest === null) {
      // A paged query is not transactional, even for a perfect cache hit.
      // Compare every descriptor again before reusing the installed bodies.
      if (db.paged && (await inventory(db, proof, previous!.entries)) !== null) {
        drift?.();
        mark("discard", { depth: pass });
        continue;
      }
      const after = await db.hint();
      if (before !== after) {
        await moved(pass, generation, after);
        continue;
      }
      const value = previous!;
      mark(
        "reconcile",
        { rows: value.entries.size, depth: pass, ...advance(proof) },
        started,
      );
      return { value, ...proof, hint: after, changed: new Set<string>(), first: false };
    }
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
      // Revoke the old window before waiting for a changed body or a
      // second census, even when the notification and both hints were lost.
      if (changed.size) drift?.();
    }
    // Skip obsolete body work when a write already raced the inventory.
    // A matching hint cannot replace the descriptor or final write fences.
    if (settle && missing.length && before !== null) {
      const now = await db.hint();
      if (before !== now) {
        await moved(pass, generation, now);
        continue;
      }
    }
    staged = next;
    for (let i = 0; i < missing.length; i += maxIds) {
      const batch = missing.slice(i, i + maxIds);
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
    if (before !== after) {
      await moved(pass, generation, after);
      continue;
    }
    if (next.size !== latest.size || missing.length && !db.inventory && !db.paged) {
      mark("discard", { depth: pass });
      continue;
    }
    // A page cursor orders rows but does not freeze them between CLI launches.
    // Also fence an unchanged restore and an empty reading with another census.
    if (db.paged) {
      const second = await inventory(db, proof);
      if (
        latest.size !== second.size ||
        [...latest].some(([key, d]) => !second.has(key) || !same(d, second.get(key)!))
      ) {
        drift?.();
        mark("discard", { depth: pass });
        continue;
      }
    }
    const ordered = missing.length
      ? new Map(Array.from(latest.keys(), (k) => [k, next.get(k)!]))
      : next;
    const value = previous && !changed.size ? previous : assemble(ordered, previous, changed);
    mark(
      "reconcile",
      { rows: latest.size, depth: pass, ...advance(proof) },
      started,
    );
    return { value, ...proof, hint: after, changed, first: !previous };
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
