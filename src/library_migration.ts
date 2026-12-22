import { captureDatastore, snapshotStore, verifyDatastore } from "./library_checkpoint.ts";
import {
  activeDatastore,
  activeGeneration,
  Generation,
  runtimeIdentity,
} from "../extensions/models/_lib/library_generation.ts";
import { dirname, join, resolve } from "node:path";
import { parse } from "npm:yaml@2.8.1";
import { z } from "npm:zod@4.5.1";
import {
  compareRecords,
  createLibraryExport,
  libraryIndex,
  SourceRecord,
  validateExport,
} from "../extensions/models/_lib/library_inventory.ts";
import { inventoryDigest } from "../extensions/models/_lib/migration.ts";
import { durableJson, durableRemove, syncDirectory } from "../extensions/models/_lib/durable.ts";
import { ownershipDirectory, readLease } from "../extensions/models/_lib/runtime.ts";
import {
  libraryMapping,
  MappingContext,
  verifyMapping,
} from "../extensions/models/_lib/library_mapping.ts";
import { assertStorage, canonicalDirectory } from "../extensions/models/_lib/storage.ts";
import { fileHash } from "../extensions/models/local_destination.ts";
import type { Config } from "./config.ts";
import { ensureIdle } from "./install.ts";
import { assertGuestStopped } from "./native.ts";
import { jsonCommand, queryData } from "./swamp.ts";
import { readTorlinkState } from "./torlink_state.ts";

const JsonRow = z.record(z.string(), z.json());
type Row = z.infer<typeof JsonRow>;
async function blobPath(directory: string, hash: string) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("Invalid evidence digest");
  const root = join(directory, "objects");
  return join(root, hash);
}
async function copyEvidence(from: string, directory: string, hash: string) {
  const dest = await blobPath(directory, hash);
  await stageDirectory(dirname(dest));
  if (await Deno.realPath(from) !== resolve(from)) throw Error("Unexpected evidence object path");
  try {
    const stat = await Deno.lstat(dest);
    if (!stat.isFile || stat.isSymlink || await fileHash(dest) !== hash) {
      throw Error("Damaged retained object " + hash);
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
    const pending = await Deno.makeTempFile({ dir: dirname(dest) });
    try {
      await Deno.copyFile(from, pending);
      if (await fileHash(pending) !== hash) throw Error("Evidence changed while copying");
      const f = await Deno.open(pending, { read: true });
      try {
        await f.sync();
      } finally {
        f.close();
      }
      await Deno.rename(pending, dest);
      await syncDirectory(dirname(dest));
    } finally {
      await Deno.remove(pending).catch((e) => {
        if (!(e instanceof Deno.errors.NotFound)) throw e;
      });
    }
  }
}
async function walkFiles(
  root: string,
  group: string,
  hash: boolean,
  capture?: string,
  identities = false,
) {
  const rows: SourceRecord[] = [];
  async function walk(relative: string) {
    const path = join(root, relative);
    const stat = await Deno.lstat(path);
    if (stat.isSymlink || (!stat.isFile && !stat.isDirectory)) {
      throw Error("Unsupported inventory entry: " + path);
    }
    if (stat.isDirectory) {
      for await (const entry of Deno.readDir(path)) await walk(join(relative, entry.name));
    } else {
      const value: Row = { bytes: stat.size, modified: stat.mtime?.toISOString() ?? null };
      if (identities) {
        value.identity = {
          device: String(stat.dev),
          inode: String(stat.ino),
          bytes: stat.size,
          modified: stat.mtime?.getTime() ?? null,
          changed: stat.ctime?.getTime() ?? null,
        };
      }
      if (hash || capture) value.sha256 = await fileHash(path);
      if (capture) {
        value.blob = value.sha256;
        await copyEvidence(path, capture, String(value.blob));
      }
      const end = await Deno.lstat(path);
      if (
        !end.isFile || end.isSymlink || end.dev !== stat.dev || end.ino !== stat.ino ||
        end.ctime?.getTime() !== stat.ctime?.getTime() || end.size !== stat.size ||
        end.mtime?.getTime() !== stat.mtime?.getTime()
      ) {
        throw Error("File changed during export: " + path);
      }
      rows.push({ group, key: relative, value });
    }
  }
  if (await Deno.realPath(root) !== resolve(root)) {
    throw Error("Noncanonical inventory root: " + root);
  }
  await walk("");
  return rows;
}

// Fingerprint the installed control checkout even when the export tool runs
// from a newer image. Do not inventory the rest of the user's project.
export async function localRuntime(repo: string) {
  await canonicalDirectory(repo);
  const paths = ["manifest.yaml", "deno.lock", "deno.json"];
  async function collect(dir: string) {
    await canonicalDirectory(join(repo, dir));
    for await (const entry of Deno.readDir(join(repo, dir))) {
      const name = join(dir, entry.name);
      if (entry.isSymlink) throw Error("Symlink in installed code: " + name);
      if (
        entry.isDirectory && !entry.name.startsWith(".") &&
        !["node_modules", "__pycache__"].includes(entry.name)
      ) await collect(name);
      if (
        entry.isFile && !/_test\.ts$/.test(name) &&
        (/\.(ts|mjs|js|py|sh)$/.test(name) || dir === "bin" || name === "terminal/hoardarr" ||
          name === "terminal/light.json" || name === "src/owner/operations.json" ||
          name === "deploy/board/operations.json")
      ) paths.push(name);
    }
  }
  for (
    const dir of [
      "src",
      "cli",
      "extensions/models",
      "extensions/reports",
      "bin",
      "deploy",
      "terminal",
    ]
  ) {
    if (dir === "terminal") {
      try {
        await Deno.lstat(join(repo, dir));
      } catch (e) {
        if (e instanceof Deno.errors.NotFound) continue;
        throw e;
      }
    }
    await collect(dir);
  }
  const files = [];
  for (const name of paths.sort()) {
    const path = join(repo, name);
    if (!(await Deno.lstat(path)).isFile) throw Error("Missing installed file: " + name);
    files.push([name, await fileHash(path)]);
  }
  return inventoryDigest(files);
}
export async function exportLibrary(
  repo: string,
  config: Config,
  hash: boolean,
  output: string,
  observedAt?: string,
) {
  const confirmIdle = async () => {
    await ensureIdle(repo);
    if (config.guest) {
      await assertGuestStopped(config, repo);
      if (observedAt) await assertStorage(config.guest.storage);
    }
    if (await readLease(join(await ownershipDirectory(repo), "lease.json"))) {
      throw Error("Recover or drain the active writer before exporting");
    }
  };
  await confirmIdle();
  const marker = z.object({ repoId: z.uuid(), datastore: snapshotStore.optional() }).parse(
    parse(await Deno.readTextFile(join(repo, ".swamp.yaml"))),
  );
  const source: SourceRecord[] = [{
    group: "installation",
    key: "configuration",
    value: z.json().parse(config),
  }];
  if (observedAt) {
    if (!hash) throw Error("Mapping requires --hash-files");
    const g = config.guest;
    const current = g ? await activeGeneration(g.projectRoot, g.installationId) : null;
    source.push({
      group: "installation",
      key: "mapping-v1",
      value: {
        observedAt,
        runtime: g ? await runtimeIdentity() : await localRuntime(repo),
        generation: current?.name ?? "original",
      },
    });
  }
  for (const group of ["model", "workflow"]) {
    const { results } = await jsonCommand<{ results: Row[] }>([group, "search"], repo);
    for (const row of results) {
      const id = z.uuid().parse(row.id);
      source.push({ group, key: id, value: await jsonCommand([group, "get", id], repo) });
    }
  }
  const currentFields = [
    "id",
    "modelId",
    "modelName",
    "modelType",
    "specName",
    "name",
    "version",
    "isLatest",
    "createdAt",
    "lifecycle",
    "workflowRunId",
    "jobName",
    "stepName",
    "dataType",
    "contentType",
  ];
  const projectFields = (fields: string[]) =>
    "{" + fields.map((f) => JSON.stringify(f) + ":" + f).join(",") + "}";
  const dataKey = (row: Row) => JSON.stringify([row.modelId, row.name, row.version]);
  if (marker.datastore) {
    // Read the searchable facts with Swamp. Preserve the complete native store as one opaque object.
    // This avoids 100,000 individual calls to retrieve historical payloads during a fenced cutover.
    const metadata = await queryData<Row>(repo, "version >= 0", projectFields(currentFields));
    const kinds = [
      "movie",
      "episode",
      "request",
      "catalogIdentity",
      "displayLabel",
      "receipt",
      "deliveryReceipt",
      "episodeReview",
      "identityReview",
      "operatorDecision",
      "refreshStatus",
      "archive",
      ...(observedAt
        ? [
          "message",
          "brief",
          "briefRevision",
          "briefRun",
          "briefDecision",
          "copyReading",
          "arrivalMark",
          "arrivalReading",
          "artworkChoice",
          "identitySuggestion",
          "reservation",
          "releaseChoice",
          "terminalChoice",
          "terminalCommand",
          "ownerCommand",
          "ownerTaste",
          "ownerComparison",
          "observedReleases",
          "resolution",
          "releaseSwitch",
          "feedBudget",
          "feedReview",
          "transferObservation",
          "archiveIntent",
          "requestFairness",
          "layout",
          "submissionState",
          "searchState",
          "metadataRetry",
        ]
        : []),
    ];
    const current = await queryData<Row>(
      repo,
      "specName in " + JSON.stringify(kinds),
      projectFields([...currentFields, "content", "contentEncoding"]),
    );
    const facts = new Map(current.map((row) => [dataKey(row), row]));
    for (const meta of metadata) {
      const key = dataKey(meta), row = facts.get(key) ?? meta;
      source.push({ group: "swamp", key, value: row });
      facts.delete(key);
    }
    if (facts.size) throw Error("Current facts missing from source history");
  } else {
    const fields = [
      "id",
      "modelId",
      "modelName",
      "modelType",
      "specName",
      "name",
      "version",
      "isLatest",
      "createdAt",
      "lifecycle",
      "workflowRunId",
      "jobName",
      "stepName",
      "dataType",
      "contentType",
      "content",
      "contentEncoding",
    ];
    const select = "{" + fields.map((f) => JSON.stringify(f) + ":" + f).join(",") + "}";
    let pageSize = 256;
    let cursor: string | undefined;
    const cursors = new Set<string>();
    do {
      const args = [
        "data",
        "query",
        "version >= 0",
        "--select",
        select,
        "--sort",
        "createdAt:asc",
        "--limit",
        String(pageSize),
      ];
      if (cursor) args.push("--cursor", cursor);
      const group = await jsonCommand<{ results: Row[]; limited: boolean; nextCursor?: string }>(
        args,
        repo,
      );
      const bytes = JSON.stringify(group.results).length;
      if (bytes > 0) {
        pageSize = Math.max(
          16,
          Math.min(768, Math.floor(group.results.length * 8_000_000 / bytes)),
        );
      }
      for (const row of group.results) {
        const key = JSON.stringify([row.modelId, row.name, row.version]);
        if (
          !row.isLatest ||
          !["movie", "episode", "request", "catalogIdentity", "deliveryReceipt", "receipt"]
            .includes(String(row.specName))
        ) {
          const content = JSON.stringify(row.content);
          if (content && content.length > 8192) {
            const temp = await Deno.makeTempFile({ dir: output });
            try {
              await Deno.writeTextFile(temp, content);
              const hash = await fileHash(temp);
              await copyEvidence(temp, output, hash);
              delete row.content;
              row.blob = hash;
            } finally {
              await Deno.remove(temp);
            }
          }
        }
        source.push({ group: "swamp", key, value: row });
      }
      cursor = group.nextCursor;
      if ((group.limited && !cursor) || (cursor && cursors.has(cursor))) {
        throw Error("Incomplete or repeated data page");
      }
      if (cursor) cursors.add(cursor);
    } while (cursor);
  }
  const runs = await jsonCommand<{ runs: Row[] }>(["run", "history", "--all"], repo);
  for (const run of runs.runs) {
    source.push({ group: "run", key: z.uuid().parse(run.id), value: run });
  }
  const history = await jsonCommand<{ results: Row[] }>(["workflow", "history", "search"], repo);
  if (marker.datastore) {
    for (const run of history.results) {
      source.push({ group: "execution", key: z.uuid().parse(run.runId), value: run });
    }
  } else {for (let offset = 0; offset < history.results.length; offset += 4) {
      const batch = await Promise.all(
        history.results.slice(offset, offset + 4).map(async (run) => {
          const id = z.uuid().parse(run.runId);
          const value = await jsonCommand<Row>(["workflow", "history", "get", id], repo);
          const text = JSON.stringify(value);
          if (text.length <= 8192) return { group: "execution", key: id, value };
          const temp = await Deno.makeTempFile({ dir: output });
          try {
            await Deno.writeTextFile(temp, text);
            const blob = await fileHash(temp);
            await copyEvidence(temp, output, blob);
            return { group: "execution", key: id, value: { ...run, blob } };
          } finally {
            await Deno.remove(temp);
          }
        }),
      );
      source.push(...batch);
    }}
  source.push(
    ...await walkFiles(config.paths.library, "library-file", hash, undefined, !!observedAt),
    ...await walkFiles(config.paths.staging, "staging-file", hash, undefined, !!observedAt),
  );
  if (config.providers.downloader === "torlink") {
    source.push({
      group: "downloader",
      key: "state",
      value: z.json().parse(
        await readTorlinkState(
          config.paths.state,
          config.profile === "compose-vpn-local" ? "compose" : "initialized",
        ),
      ),
    });
    source.push(...await walkFiles(config.paths.state, "downloader-file", false, output));
  }
  if (config.guest) {
    source.push(
      ...await walkFiles(
        join(config.guest.projectRoot, "state/maintenance"),
        "maintenance",
        false,
        output,
      ),
    );
  }
  await confirmIdle();
  if (marker.datastore) {
    source.push({
      group: "datastore",
      key: "checkpoint",
      value: await captureDatastore(marker.datastore.path, output),
    });
  }
  await confirmIdle();
  return createLibraryExport(config.guest?.installationId ?? marker.repoId, source);
}

async function readJson(path: string) {
  if (await Deno.realPath(path) !== resolve(path) || !(await Deno.lstat(path)).isFile) {
    throw Error("Unexpected library record path");
  }
  return JSON.parse(await Deno.readTextFile(path));
}
async function stageDirectory(path: string) {
  const dest = resolve(path);
  if (await Deno.realPath(dirname(dest)) !== dirname(dest)) {
    throw Error("Noncanonical output parent");
  }
  try {
    await Deno.mkdir(dest, { mode: 0o700 });
    await syncDirectory(dirname(dest));
  } catch (e) {
    if (!(e instanceof Deno.errors.AlreadyExists)) throw e;
    const info = await Deno.lstat(dest);
    if (!info.isDirectory || info.isSymlink || info.uid !== Deno.uid() || (info.mode! & 0o077)) {
      throw Error("Use a private owned target directory");
    }
  }
  return dest;
}
async function store(directory: string, name: string, value: unknown) {
  const file = join(directory, name);
  try {
    const old = await readJson(file);
    if (inventoryDigest(old) !== inventoryDigest(value)) {
      throw Error("Existing target belongs to a different export or is corrupt");
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
    await durableJson(file, value);
  }
}

async function lockedTarget<T>(directory: string, apply: () => Promise<T>) {
  const file = await Deno.open(join(directory, ".library-import.lock"), {
    create: true,
    read: true,
    write: true,
    mode: 0o600,
  });
  try {
    await file.lock(true);
    return await apply();
  } finally {
    file.close();
  }
}

type Bundle = ReturnType<typeof validateExport>;
function mappingContext(bundle: Bundle) {
  const record = bundle.records.find((r) => r.group === "installation" && r.key === "mapping-v1");
  return record ? MappingContext.parse(record.value) : null;
}
async function readMapping(directory: string, bundle: Bundle) {
  const context = mappingContext(bundle);
  if (!context) return null;
  return verifyMapping(bundle, await readJson(join(directory, "mapping-v1.json")), context);
}
function summary(mapping: ReturnType<typeof libraryMapping> | null) {
  return mapping
    ? {
      mapping: mapping.digest,
      unresolved: mapping.unresolved.length,
      matchedDeliveries: mapping.matchedDeliveries,
    }
    : {};
}

export async function migrationCommand(argv: string[], repo: string, config: Config) {
  const [mode, ...rest] = argv;
  const args = new Map<string, string>();
  let hash = false, mappingRequested = false;
  while (rest.length) {
    const key = rest.shift()!;
    if (key === "--json") continue;
    if (key === "--mapping" && mode === "export") {
      mappingRequested = true;
      continue;
    }
    if (key === "--hash-files" && mode === "export") {
      hash = true;
      continue;
    }
    const value = rest.shift();
    if (
      ![
        "--dir",
        "--config",
        ...(mode === "activate"
          ? ["--generation", "--verified-manifest"]
          : mode === "export"
          ? ["--out"]
          : mode === "import"
          ? ["--from", "--into"]
          : ["--from", "--against"]),
      ].includes(key) || !value || value.startsWith("--") || args.has(key)
    ) throw Error("Invalid library argument " + key);
    args.set(key, value);
  }
  const path = (key: string) => {
    const value = args.get(key);
    if (!value) throw Error("Missing " + key);
    return resolve(value);
  };
  const protect = async (target: string) => {
    if (config.guest) {
      const directory = join(
        config.guest.projectRoot,
        "instance",
        mode === "export" ? "library-exports" : "library-generations",
      );
      if (
        dirname(target) === directory &&
        /^[a-z0-9][a-z0-9_-]{0,79}$/.test(target.slice(directory.length + 1))
      ) {
        if (
          mode === "import" &&
          (await activeGeneration(config.guest.projectRoot, config.guest.installationId))?.name ===
            target.slice(directory.length + 1)
        ) throw Error("Cannot import over an active generation");
        await stageDirectory(directory);
        return;
      }
    }
    for (
      const root of [
        repo,
        ...Object.values(config.paths),
        ...(config.guest ? [config.guest.projectRoot] : []),
      ]
    ) {
      if (target === root || target.startsWith(root + "/") || root.startsWith(target + "/")) {
        throw Error("Choose a separate target outside the installation");
      }
    }
  };
  if (mode === "activate") {
    return await activateGeneration(
      repo,
      config,
      args.get("--generation") ?? "",
      args.get("--verified-manifest") ?? "",
    );
  }
  if (mode === "export") {
    const target = path("--out");
    await protect(target);
    await stageDirectory(target);
    return await lockedTarget(target, async () => {
      let observedAt;
      if (mappingRequested) {
        if (!hash) throw Error("Mapping requires --hash-files");
        try {
          observedAt = mappingContext(validateExport(await readJson(join(target, "export.json"))))
            ?.observedAt;
        } catch (e) {
          if (!(e instanceof Deno.errors.NotFound)) throw e;
        }
        observedAt ??= new Date().toISOString();
      }
      const bundle = await exportLibrary(repo, config, hash, target, observedAt);
      const context = mappingContext(bundle);
      const mapping = context ? libraryMapping(bundle, context) : null;
      await store(target, "export.json", bundle);
      if (mapping) await store(target, "mapping-v1.json", mapping);
      return {
        ...summary(mapping),
        export: target,
        records: bundle.records.length,
        digest: bundle.digest,
      };
    });
  }
  if (!["import", "verify"].includes(mode)) throw Error("Use library export, import or verify");
  const from = path("--from"), target = path(mode === "import" ? "--into" : "--against");
  if (target === from || target.startsWith(from + "/") || from.startsWith(target + "/")) {
    throw Error("Use separate export and generation directories");
  }
  const bundle = validateExport(await readJson(join(from, "export.json")));
  const mapping = await readMapping(from, bundle);
  const blobs = new Set(
    bundle.records.flatMap(({ value }) =>
      value && typeof value === "object" && !Array.isArray(value) && typeof value.blob === "string"
        ? [value.blob]
        : []
    ),
  );
  const checkpoint = bundle.records.find((r) => r.group === "datastore" && r.key === "checkpoint");
  const storeBlob = checkpoint
    ? z.object({ blob: z.string(), format: z.literal("swamp-filesystem-tar-v1") }).parse(
      checkpoint.value,
    ).blob
    : null;
  const expected = libraryIndex(bundle);
  if (mode === "import") {
    await protect(target);
    await stageDirectory(target);
    await lockedTarget(target, async () => {
      for (const hash of blobs) await copyEvidence(await blobPath(from, hash), target, hash);
      if (storeBlob) await verifyDatastore("import", target, storeBlob);
      await store(target, "source.json", bundle);
      await store(target, "catalog.json", expected);
      if (mapping) await store(target, "mapping-v1.json", mapping);
    });
  }
  for (const hash of blobs) {
    const object = join(target, "objects", hash);
    if (
      !/^[a-f0-9]{64}$/.test(hash) || await Deno.realPath(object) !== object ||
      await fileHash(object) !== hash
    ) throw Error("Generation object differs: " + hash);
  }
  if (storeBlob && mode === "verify") await verifyDatastore("verify", target, storeBlob);
  await readMapping(target, bundle);
  const actual = validateExport(await readJson(join(target, "source.json")));
  const records = SourceRecord.array().parse(actual.records);
  const comparison = compareRecords(bundle.records, records);
  const catalogMatches =
    inventoryDigest(await readJson(join(target, "catalog.json"))) === inventoryDigest(expected);
  const passed = (!mapping || !mapping.unresolved.length) && comparison.passed && catalogMatches &&
    actual.installation === bundle.installation && actual.digest === bundle.digest &&
    actual.version === bundle.version;
  if (!passed) {
    throw Error(JSON.stringify({ ...comparison, ...summary(mapping), passed, catalogMatches }));
  }
  return {
    passed,
    ...summary(mapping),
    generation: target,
    groups: Object.fromEntries(
      [...new Set(records.map((r) => r.group))].map((group) => [
        group,
        records.filter((r) => r.group === group).length,
      ]),
    ),
    filesWithContentHashes:
      records.filter((r) =>
        ["library-file", "staging-file"].includes(r.group) && typeof r.value === "object" &&
        r.value !== null && "sha256" in r.value
      ).length,
    records: records.length,
    items: expected.items.length,
    deliveries: expected.deliveries.length,
    requests: expected.requests.length,
    digest: bundle.digest,
  };
}

export async function activateGeneration(
  repo: string,
  config: Config,
  rawName: string,
  verified: string,
) {
  const g = config.guest;
  if (!g) throw Error("Generation selection requires the enrolled native installation");
  const gen = Generation.parse({
    version: 1,
    installation: g.installationId,
    name: rawName,
    digest: verified,
    runtime: await runtimeIdentity(),
  });
  const base = join(g.projectRoot, "instance"), dir = join(base, "library-generations", gen.name);
  if (await Deno.realPath(dir) !== dir) throw Error("Generation must be on enrolled storage");
  const previous = await activeGeneration(g.projectRoot, g.installationId);
  if (previous?.name === gen.name && previous.digest !== gen.digest) {
    throw Error("Generation name already in use");
  }
  const owner = await ownershipDirectory(repo);
  const gate = z.object({ inhibited: z.literal(true) });
  const fence = async () => {
    await assertGuestStopped(config, repo);
    gate.parse(await readJson(join(owner, "admission.json")));
    if (await readLease(join(owner, "lease.json"))) {
      throw Error("Recover the owner before switching");
    }
  };
  await fence();
  const bundle = validateExport(await readJson(join(dir, "source.json")));
  const mapping = await readMapping(dir, bundle);
  const observedAt = mapping?.context.observedAt;
  if (mapping?.unresolved.length) throw Error("Unresolved inventory differences");
  if (bundle.digest !== verified || bundle.installation !== g.installationId) {
    throw Error("Verified export belongs to another generation");
  }
  if (
    inventoryDigest(await readJson(join(dir, "catalog.json"))) !==
      inventoryDigest(libraryIndex(bundle))
  ) throw Error("Imported catalog differs");
  for (const rec of bundle.records) {
    const v = rec.value;
    if (v && typeof v === "object" && !Array.isArray(v) && typeof v.blob === "string") {
      const object = await blobPath(dir, v.blob);
      if (await Deno.realPath(object) !== object || await fileHash(object) !== v.blob) {
        throw Error("Imported evidence differs");
      }
    }
  }
  const pendingPath = join(base, "library-cutover.json"),
    activePath = join(base, "library-generation.json");
  const currentMarker = z.object({ datastore: z.object({ path: z.string() }).passthrough() })
    .passthrough();
  let resuming = false;
  let checkpoint: { generation: Generation; marker: ReturnType<typeof currentMarker.parse> };
  try {
    checkpoint = z.object({ generation: Generation, marker: currentMarker }).parse(
      await readJson(pendingPath),
    );
    resuming = true;
    if (inventoryDigest(checkpoint.generation) !== inventoryDigest(gen)) {
      throw Error("Finish the pending generation cutover first");
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
    if (previous?.name === gen.name) return { active: gen.name, digest: gen.digest };
    const marker = currentMarker.parse(parse(await Deno.readTextFile(join(repo, ".swamp.yaml"))));
    if (marker.datastore.path !== await activeDatastore(g.projectRoot, g.installationId)) {
      throw Error("Unexpected source datastore");
    }
    const hashFiles = bundle.records.some((r) =>
      (r.group === "library-file" || r.group === "staging-file") && typeof r.value === "object" &&
      r.value !== null && "sha256" in r.value
    );
    const fresh = await exportLibrary(repo, config, hashFiles, dir, observedAt);
    const parity = compareRecords(bundle.records, fresh.records);
    if (!parity.passed) throw Error("Final inventory differs: " + JSON.stringify(parity));
    checkpoint = { generation: gen, marker };
    await durableJson(pendingPath, checkpoint);
  }
  await fence();
  const target = join(dir, "datastore");
  const saved = bundle.records.find((r) => r.group === "datastore" && r.key === "checkpoint");
  const snapshot = z.object({ blob: z.string(), format: z.literal("swamp-filesystem-tar-v1") })
    .parse(saved?.value);
  if (resuming) {
    const path = checkpoint.marker.datastore.path;
    const historical = path === join(base, "datastore") ||
      (/^([a-z0-9][a-z0-9_-]{0,79})$/.test(dirname(path).split("/").at(-1) ?? "") &&
        dirname(dirname(path)) === join(base, "library-generations") &&
        path.endsWith("/datastore"));
    if (!historical || path === target || await Deno.realPath(path) !== path) {
      throw Error("Invalid source checkpoint");
    }
    await verifyDatastore("verify", dir, snapshot.blob, dirname(path));
    const files = bundle.records.filter((r) => ["library-file", "staging-file"].includes(r.group));
    const hash = files.some((r) => r.value && typeof r.value === "object" && "sha256" in r.value);
    const now = [
      ...await walkFiles(config.paths.library, "library-file", hash, undefined, !!observedAt),
      ...await walkFiles(config.paths.staging, "staging-file", hash, undefined, !!observedAt),
    ];
    if (!compareRecords(files, now).passed) throw Error("Media changed during interrupted cutover");
  }
  await verifyDatastore("verify", dir, snapshot.blob);
  const marker = {
    ...checkpoint.marker,
    datastore: { ...checkpoint.marker.datastore, path: target },
  };
  const reader = await stageDirectory(join(dir, "history-checkout"));
  await store(reader, ".swamp.yaml", checkpoint.marker);
  await durableJson(join(base, "checkout.json"), marker);
  await durableJson(join(repo, ".swamp.yaml"), marker);
  await durableJson(activePath, gen);
  await fence();
  await durableRemove(pendingPath);
  return { active: gen.name, digest: gen.digest, admissions: "inhibited" };
}
