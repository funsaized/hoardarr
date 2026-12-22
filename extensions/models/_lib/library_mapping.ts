/** Private, deterministic crosswalk. Never emit resource bodies, magnets or credential values. */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "npm:zod@4.5.1";
import { type LibraryExport, libraryIndex, sourceKey } from "./library_inventory.ts";
import { inventoryDigest } from "./migration.ts";
import { libraryItemId } from "./catalog_identity.ts";
import { FileIdentitySchema, ReceiptSchema, TransferSchema } from "./contracts.ts";
import { TorlinkSnapshotSchema } from "./torlink_state.ts";

export const MappingContext = z.strictObject({
  observedAt: z.iso.datetime(),
  runtime: z.string().regex(/^[a-f0-9]{64}$/),
  generation: z.string().min(1).max(100),
});
type Value = Record<string, unknown>;
function object(raw: unknown): Value {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Value : {};
}

export function libraryMapping(bundle: LibraryExport, context: z.infer<typeof MappingContext>) {
  const index = libraryIndex(bundle);
  const counts = new Map<string, number>();
  const inverse = new Map<string, string>();
  const subjects = new Map(index.items.map((i) => [i.id, i.key]));
  const deliveries = new Map<string, typeof index.deliveries>();
  for (const d of index.deliveries) {
    const key = subjects.get(d.item)!;
    const rows = deliveries.get(key) ?? [];
    rows.push(d);
    deliveries.set(key, rows);
  }
  const handles = index.crosswalk.map(({ source, digest, refs }) => {
    const [group] = JSON.parse(source);
    const handle = libraryItemId(bundle.installation, source);
    if (inverse.has(handle)) throw Error("Ambiguous mapping");
    inverse.set(handle, source);
    counts.set(group, (counts.get(group) ?? 0) + 1);
    return { source, handle, digest, refs };
  });
  const unresolved: { source: string; reason: string }[] = [];
  const issue = (source: string, reason: string) => unresolved.push({ source, reason });
  const claimed = new Map<
    string,
    { bytes: number; sha256: string; source: string; identity?: unknown }
  >();
  const matched = new Set<string>();
  const owners = new Map<string, Set<string>>();
  const add = (id: unknown, key: unknown) => {
    if (typeof id !== "string" || typeof key !== "string" || !/^[a-f\d]{40}$/i.test(id)) return;
    const hash = id.toLowerCase();
    const set = owners.get(hash) ?? new Set<string>();
    set.add(key);
    owners.set(hash, set);
  };
  const config = object(
    bundle.records.find((r) => r.group === "installation" && r.key === "configuration")?.value,
  );
  const root = object(config.paths).library;
  const items = new Map(
    index.items.filter((i) => i.kind !== "series").map((i) => [i.source, i.key]),
  );
  for (const r of bundle.records) {
    if (r.group !== "swamp") continue;
    const meta = object(r.value), body = object(meta.content), source = sourceKey(r);
    if (meta.isLatest !== true || meta.lifecycle === "deleted") continue;
    const key = items.get(source);
    if (key) {
      add(body.infoHash, key);
      for (const prior of Array.isArray(body.previousDeliveries) ? body.previousDeliveries : []) {
        add(object(prior).infoHash, key);
      }
    }
    if (meta.modelName !== "pipeline" || meta.specName !== "deliveryReceipt") continue;
    const receipt = ReceiptSchema.safeParse(body.receipt).data;
    const manifest = TransferSchema.safeParse(body.manifest).data;
    if (!receipt || !manifest || typeof body.item !== "string") {
      issue(source, "malformed receipt");
      continue;
    }
    const entries = manifest.entries.toSorted((a, b) =>
      a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0
    );
    const aggregate = createHash("sha256").update(
      entries.map((e) => e.sha256 + "  " + e.relativePath + "\n").join(""),
    ).digest("hex");
    const subject = manifest.mediaKind === "movie" ? "m-" + manifest.key : manifest.key;
    const all = deliveries.get(subject) ?? [];
    const ordinal = all.findIndex((d) =>
      d.verifiedAt === receipt.verifiedAt && d.path === receipt.destination &&
      d.hash === aggregate && d.bytes === receipt.totalBytes
    );
    const d = all[ordinal];
    if (
      !d || matched.has(d.id) || subject !== body.item || receipt.key !== manifest.key ||
      meta.name !== "delivery-" + subject + "-" + (ordinal + 1) + "-" + aggregate ||
      manifest.aggregateSha256 !== aggregate || receipt.manifestSha256 !== aggregate ||
      receipt.totalBytes !== manifest.totalBytes || entries.reduce((n, e) =>
          n + e.bytes, 0) !== receipt.totalBytes ||
      new Set(entries.map((e) => e.relativePath.toLowerCase())).size !== entries.length
    ) {
      issue(source, "unmatched delivery or manifest");
      continue;
    }
    matched.add(d.id);
    if (d.archivedAt) continue;
    if (
      receipt.provider !== "local" || !manifest.libraryRelativeDir || typeof root !== "string" ||
      join(root, manifest.libraryRelativeDir) !== d.path
    ) {
      issue(source, "destination requires verification");
      continue;
    }
    if (
      receipt.files &&
      (receipt.files.length !== entries.length ||
        new Set(receipt.files.map((f) => f.relativePath)).size !== entries.length)
    ) issue(source, "inconsistent receipt files");
    for (const { relativePath, bytes, sha256 } of entries) {
      const path = join(manifest.libraryRelativeDir, relativePath);
      if (claimed.has(path)) issue(source, "multiple file owners");
      const identity = receipt.files?.find((f) => f.relativePath === relativePath)?.identity;
      if (receipt.files && !identity) issue(source, "receipt file absent");
      claimed.set(path, { bytes, sha256, source, identity });
    }
  }
  for (const d of index.deliveries) {
    if (!matched.has(d.id)) issue(d.source, "catalog delivery without matching receipt");
  }
  const downloader: { hash: string; owners: string[]; state: string; position: number }[] = [];
  for (const r of bundle.records) {
    const source = sourceKey(r), f = object(r.value);
    if (r.group === "library-file" || r.group === "staging-file") {
      if (typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) {
        issue(source, "hash unavailable");
      }
      if (!FileIdentitySchema.safeParse(f.identity).success) {
        issue(source, "missing regular file identity");
      }
      if (r.key === ".hoardarr-storage.json" && config.guest) continue;
      if (r.group === "library-file") {
        const file = claimed.get(r.key);
        if (!file) issue(source, "unclaimed library file");
        else if (f.bytes !== file.bytes || f.sha256 !== file.sha256) {
          issue(source, "file differs from receipt");
        } else if (
          file.identity && inventoryDigest(file.identity) !== inventoryDigest(f.identity)
        ) issue(source, "file identity changed since receipt");
        claimed.delete(r.key);
      }
    }
    if (r.group === "downloader" && r.key === "state") {
      const t = TorlinkSnapshotSchema.parse(r.value);
      for (
        const [group, rows] of [["queue", t.queue], ["history", t.history], [
          "seed",
          t.seeds,
        ]] as const
      ) {
        rows.forEach((row, position) => {
          const hash = (typeof row === "string" ? row : row.id).toLowerCase();
          const keys = [...owners.get(hash) ?? []].sort();
          if (keys.length !== 1) issue(source, "unresolved " + group + " ownership at " + position);
          downloader.push({ hash, owners: keys, state: group, position });
        });
      }
    }
  }
  for (const file of claimed.values()) issue(file.source, "missing library file");
  const data = {
    format: "mapping-v1",
    context: MappingContext.parse(context),
    installation: bundle.installation,
    exportDigest: bundle.digest,
    schemas: { library: bundle.version, configuration: config.schemaVersion ?? null },
    scope: "library and staging SHA-256, retained Swamp records and downloader state",
    counts: Object.fromEntries(counts),
    handles,
    inverse: Object.fromEntries(inverse),
    downloader,
    matchedDeliveries: matched.size,
    unresolved,
  };
  return { ...data, digest: inventoryDigest(data) };
}
export function verifyMapping(
  bundle: LibraryExport,
  raw: unknown,
  context: z.infer<typeof MappingContext>,
) {
  const expected = libraryMapping(bundle, context);
  if (inventoryDigest(raw) !== inventoryDigest(expected)) {
    throw Error("Mapping differs from source");
  }
  return expected;
}
