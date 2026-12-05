import { libraryItemId } from "./catalog_identity.ts";
import { z } from "npm:zod@4.5.1";
import { inventoryDigest } from "./migration.ts";

export const SourceRecord = z.object({
  group: z.string().min(1),
  key: z.string().min(1),
  value: z.json(),
}).strict();
export type SourceRecord = z.infer<typeof SourceRecord>;
export const LibraryExport = z.object({
  version: z.literal(2),
  installation: z.string().min(1),
  records: z.array(SourceRecord),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type LibraryExport = z.infer<typeof LibraryExport>;
export const sourceKey = (row: Pick<SourceRecord, "group" | "key">) =>
  JSON.stringify([row.group, row.key]);

function indexed(records: SourceRecord[]) {
  const byKey = new Map<string, SourceRecord>();
  for (const row of records) {
    const key = sourceKey(row);
    if (byKey.has(key)) throw Error("Duplicate source record " + key);
    byKey.set(key, row);
  }
  return byKey;
}

export function createLibraryExport(installation: string, records: SourceRecord[]): LibraryExport {
  const byKey = indexed(records);
  const sorted = [...byKey.keys()].sort().map((key) => byKey.get(key)!);
  return {
    version: 2,
    installation,
    records: sorted,
    digest: inventoryDigest([installation, sorted]),
  };
}

export function validateExport(raw: unknown) {
  const value = LibraryExport.parse(raw);
  if (createLibraryExport(value.installation, value.records).digest !== value.digest) {
    throw Error("Library export digest mismatch");
  }
  return value;
}

export function compareRecords(expected: SourceRecord[], actual: SourceRecord[]) {
  const before = indexed(expected), after = indexed(actual);
  const missing: string[] = [], changed: string[] = [], extra: string[] = [];
  for (const [key, source] of before) {
    const imported = after.get(key);
    if (!imported) missing.push(key);
    else if (inventoryDigest(source.value) !== inventoryDigest(imported.value)) changed.push(key);
  }
  for (const key of after.keys()) if (!before.has(key)) extra.push(key);
  return { passed: !missing.length && !changed.length && !extra.length, missing, changed, extra };
}

type Json = z.infer<ReturnType<typeof z.json>>;
function object(value: Json | undefined): Record<string, Json> {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** A normalized, deterministic index over the retained source. Historic versions stay addressable. */
export function libraryIndex(bundle: LibraryExport) {
  const identities = new Map<string, { id: string; aliases: Json; kind: string; source: string }>();
  const sourceRef = new Map<string, string[]>();
  const cases: { id: string; source: string }[] = [];
  const aliases = new Map<string, string>();
  for (const r of bundle.records) {
    const meta = object(r.value), a = object(meta.content);
    if (r.group !== "swamp" || meta.isLatest !== true || meta.lifecycle === "deleted") continue;
    if (
      meta.specName === "catalogIdentity" && typeof a.catalogKey === "string" &&
      typeof a.id === "string"
    ) {
      const old = identities.get(a.catalogKey);
      if (old && old.id !== a.id) throw Error("Conflicting catalog identity " + a.catalogKey);
      identities.set(a.catalogKey, {
        id: a.id,
        aliases: a.aliases ?? [],
        kind: String(a.kind),
        source: sourceKey(r),
      });
      sourceRef.set(sourceKey(r), [a.id]);
      for (const alias of Array.isArray(a.aliases) ? a.aliases : []) {
        const id = JSON.stringify([a.kind, object(alias).provider, object(alias).value]);
        if (aliases.has(id) && aliases.get(id) !== a.id) {
          throw Error("Conflicting provider alias " + id);
        }
        aliases.set(id, a.id);
      }
    }
    if (
      ["episodeReview", "identityReview", "operatorDecision", "refreshStatus"].includes(
        String(meta.specName),
      )
    ) {
      const id = inventoryDigest([bundle.installation, meta.modelId, meta.name]);
      cases.push({ id, source: sourceKey(r) });
      sourceRef.set(sourceKey(r), [id]);
    }
  }
  type Item = {
    id: string;
    key: string;
    kind: string;
    title: string;
    parent: string | null;
    aliases: Json;
    source: string;
  };
  const items: Item[] = [];
  const series = new Map<string, Item>();
  const deliveries: {
    id: string;
    item: string;
    path: string;
    bytes: Json;
    hash: string;
    verifiedAt: string;
    archivedAt: Json;
    source: string;
  }[] = [];
  const requests: { id: string; source: string }[] = [];
  const crosswalk = bundle.records.map((record) => {
    const source = sourceKey(record);
    const refs: string[] = sourceRef.get(source) ?? [];
    const meta = object(record.value), body = object(meta.content);
    if (record.group === "swamp" && meta.isLatest === true && meta.lifecycle !== "deleted") {
      const movie = meta.modelName === "movie-catalog" && meta.specName === "movie";
      const episode = meta.modelName === "episode-catalog" && meta.specName === "episode";
      if (movie || episode) {
        const number = body.catalogId ?? (movie ? body.tmdbId : body.tmdbEpisodeId);
        if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) {
          throw Error("Invalid catalog identity " + source);
        }
        const key = (movie ? "m-" : "e-") + number;
        const identity = identities.get(key);
        if (body.localId && identity && identity.id !== body.localId) {
          throw Error("Catalog alias conflict " + key);
        }
        const id = String(identity?.id ?? body.localId ?? libraryItemId(bundle.installation, key));
        let parent: string | null = null;
        if (episode) {
          const seriesKey = "s-" + (body.seriesCatalogId ?? body.showTmdbId);
          const root = identities.get(seriesKey);
          parent = String(
            root?.id ?? body.seriesLocalId ?? libraryItemId(bundle.installation, seriesKey),
          );
          if (series.has(seriesKey) && series.get(seriesKey)!.id !== parent) {
            throw Error("Series identity conflict");
          }
          series.set(seriesKey, {
            id: parent,
            key: seriesKey,
            kind: "series",
            title: String(body.showName ?? seriesKey),
            parent: null,
            aliases: root?.aliases ?? [],
            source,
          });
          refs.push(parent);
        }
        items.push({
          id,
          key,
          kind: movie ? "movie" : "episode",
          title: String(body.title ?? body.episodeTitle ?? body.showName ?? key),
          parent,
          aliases: identity?.aliases ?? [],
          source,
        });
        refs.push(id);
        const previous = Array.isArray(body.previousDeliveries) ? body.previousDeliveries : [];
        for (const raw of [...previous, body]) {
          const copy = object(raw);
          if (
            typeof copy.remotePath !== "string" || typeof copy.sha256 !== "string" ||
            typeof copy.transferredAt !== "string"
          ) continue;
          const delivery = inventoryDigest([id, copy.remotePath, copy.sha256, copy.transferredAt]);
          refs.push(delivery);
          deliveries.push({
            id: delivery,
            item: id,
            path: copy.remotePath,
            bytes: copy.bytes ?? null,
            hash: copy.sha256,
            verifiedAt: copy.transferredAt,
            archivedAt: copy.archivedAt ?? null,
            source,
          });
        }
      } else if (
        meta.modelName === "requests" && meta.specName === "request" && typeof body.id === "string"
      ) {
        requests.push({ id: body.id, source });
        refs.push(body.id);
      }
    }
    return { source, digest: inventoryDigest(record.value), refs };
  });
  items.push(...series.values());
  const keys = new Set(items.map((i) => i.key));
  for (const [key, entry] of identities) {
    if (!keys.has(key)) items.push({ ...entry, key, title: key, parent: null });
  }
  const byKey = new Map(items.map((i) => [i.key, i.id]));
  const evidenceByDelivery = new Map<string, string>();
  for (const d of deliveries) {
    evidenceByDelivery.set(JSON.stringify([d.item, d.path, d.hash, d.bytes, d.verifiedAt]), d.id);
  }
  const crossBySource = new Map(crosswalk.map((r) => [r.source, r]));
  for (const row of bundle.records) {
    if (row.group !== "swamp") continue;
    const meta = object(row.value), body = object(meta.content);
    const receipt = meta.specName === "deliveryReceipt"
      ? object(body.receipt)
      : meta.specName === "receipt"
      ? body
      : null;
    if (!receipt || typeof receipt.key !== "string") continue;
    const key = typeof body.item === "string"
      ? body.item
      : receipt.key.startsWith("e-")
      ? receipt.key
      : "m-" + receipt.key;
    const id = evidenceByDelivery.get(
      JSON.stringify([
        byKey.get(key),
        receipt.destination,
        receipt.manifestSha256,
        receipt.totalBytes,
        receipt.verifiedAt,
      ]),
    );
    if (id) crossBySource.get(sourceKey(row))!.refs.push(id);
  }
  for (const list of [items, requests, deliveries, cases]) {
    if (new Set(list.map((v) => v.id)).size !== list.length) {
      throw Error("Conflicting library identities");
    }
  }
  return { items, requests, deliveries, cases, crosswalk };
}
