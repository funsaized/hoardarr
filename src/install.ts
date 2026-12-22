import { activeDatastore } from "../extensions/models/_lib/library_generation.ts";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "npm:yaml@2.8.1";
import type { Config } from "./config.ts";
import { encodeConfig } from "./config.ts";
import { resolveProviders } from "./providers.ts";
import { DescriptorSchema } from "../extensions/models/_lib/contracts.ts";
import { Ledger, outstanding } from "../extensions/models/_lib/media_reservation.ts";
import { Choice } from "../extensions/models/_lib/release_choice.ts";
import { ReleaseSwitch } from "../extensions/models/_lib/switch_release.ts";
import { workflowDefinitions } from "./workflows.ts";
import { command, jsonCommand, queryData, swamp } from "./swamp.ts";
import { existingEntry, supersededFiles } from "./upgrade_files.ts";
import { applyTransaction, RollbackError } from "./transaction.ts";
import { leaseOperation, readLease } from "../extensions/models/_lib/runtime.ts";
import { durableJson, durableRemove } from "../extensions/models/_lib/durable.ts";
import { assertStorage } from "../extensions/models/_lib/storage.ts";
import {
  assertGuestContext,
  assertGuestStopped,
  configurationPath,
  guestAssets,
} from "./native.ts";
import { inhibitAdmissions } from "./maintenance.ts";
import { fileHash } from "../extensions/models/local_destination.ts";
import { disabledTorlinkSearchSources } from "../extensions/models/torlink_search.ts";
export const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const pins = {
  "@funsaized/torlink": "2026.11.05.1",
  "@swamp/ssh": "2026.07.28.1",
  "@keeb/mms": "2026.07.18.1",
  "@kitquiet/gluetun": "2026.07.23.1",
  "@whyvez/disk-usage": "2026.05.28.1",
};
export function profilePins(config: Config): Record<string, string> {
  if (config.profile === "demo") return {};
  const required = new Set(["@funsaized/torlink", "@keeb/mms", "@whyvez/disk-usage"]);
  if (config.profile === "compose-vpn-local") required.add("@kitquiet/gluetun");
  if (config.providers.destination === "ssh") required.add("@swamp/ssh");
  return Object.fromEntries(Object.entries(pins).filter(([name]) => required.has(name)));
}
export async function exists(path: string): Promise<boolean> {
  try {
    await Deno.lstat(path);
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
}
export async function copyTree(from: string, to: string): Promise<void> {
  await existingEntry(to, true);
  await Deno.mkdir(to, { recursive: true });
  for await (const entry of Deno.readDir(from)) {
    if (entry.isSymlink) throw new Error(`Refusing symlink: ${entry.name}`);
    if (entry.isDirectory) await copyTree(join(from, entry.name), join(to, entry.name));
    else if (
      entry.isFile && !entry.name.endsWith("_test.ts") && entry.name !== "upstream_extensions.json"
    ) {
      const path = join(to, entry.name);
      await existingEntry(path, false);
      await Deno.copyFile(join(from, entry.name), path);
    }
  }
}

/** Hydrate known public cache files; an empty directory is not an installed package. */
async function hydratePublicTree(from: string, to: string): Promise<void> {
  await Deno.mkdir(to, { recursive: true });
  const directory = await Deno.lstat(to);
  if (!directory.isDirectory || directory.isSymlink) {
    throw new Error("Unsafe public cache directory");
  }
  for await (const entry of Deno.readDir(from)) {
    const source = join(from, entry.name), target = join(to, entry.name);
    if (entry.isSymlink) throw new Error("Unexpected symlink in public extension cache");
    if (entry.isDirectory) await hydratePublicTree(source, target);
    else if (entry.isFile) {
      if (await exists(target)) {
        const actual = await Deno.lstat(target);
        if (
          !actual.isFile || actual.isSymlink || await fileHash(source) !== await fileHash(target)
        ) throw new Error(`Cached extension differs from the pinned layer: ${target}`);
      } else await Deno.copyFile(source, target);
    }
  }
}

export async function hydratePublicExtensions(cache: string, repo: string, datastore: string) {
  const lock = join(datastore, "config", "upstream_extensions.json");
  const present = await exists(lock);
  const installed = present ? JSON.parse(await Deno.readTextFile(lock)) : {};
  const included = JSON.parse(await Deno.readTextFile(join(cache, "upstream_extensions.json")));
  const missing = Object.entries(included).filter(([name]) => !Object.hasOwn(installed, name));
  await hydratePublicTree(
    join(cache, "pulled-extensions"),
    join(repo, ".swamp/config/pulled-extensions"),
  );
  const files = join(cache, "additional-files");
  if (await exists(files)) await hydratePublicTree(files, repo);
  // An upgraded datastore already has a lock. Add the image's new packages after their files exist.
  if (!present || missing.length) {
    await durableJson(lock, { ...installed, ...Object.fromEntries(missing) });
  }
}

export async function ensureIdle(repo: string): Promise<void> {
  if (!await exists(join(repo, ".swamp.yaml"))) return;
  const state = await jsonCommand<{ runs: unknown[] }>(["run", "history", "--active"], repo);
  if (state.runs.length) {
    throw new Error(
      "Installation has active runs; finish or recover them before changing configuration",
    );
  }
}
export async function install(
  config: Config,
  repo: string,
  options: { pull?: boolean } = {},
): Promise<void> {
  if (config.guest) {
    await assertGuestContext(config, repo);
    await assertStorage(config.guest.storage);
    await inhibitAdmissions(repo, "Configuration application awaiting verification");
    await assertGuestStopped(config, repo);
  }
  await ensureIdle(repo);
  const owner = crypto.randomUUID();
  await leaseOperation(repo, async (path) => {
    if (await readLease(path)) {
      throw new Error("Reconciliation ownership is held; recover before applying configuration");
    }
    await durableJson(
      path,
      {
        owner,
        kind: "configuration",
        acquiredAt: new Date().toISOString(),
        ...(config.guest ? { storage: config.guest.storage } : {}),
      },
    );
  });
  let release = true;
  try {
    const target = resolve(repo);
    if (await Deno.realPath(target) !== target) throw new Error("Expected a canonical checkout");
    const prior = target === sourceRoot ? [] : await supersededFiles(target);
    await applyTransaction(
      repo,
      async () => {
        if (target !== sourceRoot) {
          const current = await supersededFiles(target);
          if (current.length !== prior.length || current.some((path, i) => path !== prior[i])) {
            throw new Error("The previous installation changed during backup");
          }
          // Each old file has a known digest. Remove empty directories last.
          for (const path of current) await Deno.remove(path);
        }
        await installUnlocked(config, repo, options);
      },
      config.guest
        ? {
          owner,
          journalRoot: `${config.guest.projectRoot}/state/maintenance/apply`,
          externalManaged: [
            await activeDatastore(config.guest.projectRoot, config.guest.installationId),
            `${config.guest.projectRoot}/hoardarr.yaml`,
            `${config.guest.projectRoot}/instance/checkout.json`,
          ],
          effectsRoot: `${config.guest.projectRoot}/state/maintenance/effects`,
        }
        : {},
    );
  } catch (error) {
    release = !(error instanceof RollbackError);
    throw error;
  } finally {
    if (release) {
      await leaseOperation(repo, async (path) => {
        if ((await readLease(path))?.owner === owner) await durableRemove(path);
      });
    }
  }
}
// The reservation writer inspects the fixture's own payload roots. A third-party
// destination owns its storage contract, even when selected in a demo.
export function fixtureReservations(config: Config, repo: string) {
  return config.profile === "demo" && config.providers.search === "fixture" &&
    config.providers.downloader === "fixture" && config.providers.network === "fixture" &&
    config.providers.destination === "local" &&
    config.paths.staging === join(repo, "payload/downloads") &&
    config.paths.library === join(repo, "payload/library");
}

type FixtureRecord = { spec: string; data: unknown };
export function assertFixtureSettled(rows: FixtureRecord[]) {
  let seen = false;
  for (const row of rows) {
    if (row.spec === "releaseChoice") {
      if (Choice.parse(row.data).mode !== "automatic") {
        throw Error("Resolve the saved release choice before changing demo providers");
      }
    } else if (row.spec === "releaseSwitch") {
      if (!["committed", "cancelled"].includes(ReleaseSwitch.parse(row.data).phase)) {
        throw Error("Finish the release switch before changing demo providers");
      }
    } else {
      if (seen || row.spec !== "reservation") throw Error("Ambiguous fixture reservation ledger");
      seen = true;
      const state = Ledger.parse(row.data);
      if (
        outstanding(state).length || state.desk?.pending ||
        state.account.charges.some((c) => c.uncertain || c.rule && c.actual === undefined) ||
        state.desk?.rules.some((r) => r.status === "automatic" || r.status === "held")
      ) {
        throw Error(
          "Resolve pending reservations and pause automatic rules before changing demo providers",
        );
      }
    }
  }
}

async function installUnlocked(
  config: Config,
  repo: string,
  { pull = true }: { pull?: boolean } = {},
): Promise<void> {
  repo = resolve(repo);
  const selected = await resolveProviders(config);
  await ensureIdle(repo);
  await Deno.mkdir(repo, { recursive: true });
  if (!await exists(join(repo, ".swamp.yaml"))) {
    await command(["repo", "init", repo, "--no-vault", "--tool", "none", "--json"]);
  }
  if (config.guest) {
    const marker = parse(await Deno.readTextFile(join(repo, ".swamp.yaml"))) as {
      datastore?: { type?: string; path?: string; managedConfig?: boolean };
    };
    const path = await activeDatastore(config.guest.projectRoot, config.guest.installationId);
    if (!marker.datastore) {
      await command(["datastore", "setup", "filesystem", "--path", path, "--json"], repo);
      await command(["datastore", "config", "migrate", "--json"], repo);
    } else if (
      marker.datastore.path !== path || marker.datastore.type !== "filesystem" ||
      !marker.datastore.managedConfig
    ) {
      throw new Error("Native datastore mapping differs from the reviewed durable layout");
    }
    // Rehydrate the exact public extension installation shipped in the pinned layer.
    // Credentials and behavior data are never part of this cache; their datastore stays on the share.
    const cache = "/opt/hoardarr-public-extensions";
    if (!pull && await exists(cache)) {
      await hydratePublicExtensions(cache, repo, path);
    }
  }
  if (repo !== sourceRoot) {
    for (
      const directory of [
        "extensions",
        "src",
        "cli",
        "bin",
        "terminal",
        "deploy",
        "examples",
        "licenses",
      ]
    ) {
      await copyTree(join(sourceRoot, directory), join(repo, directory));
    }
    for (
      const filename of [
        "manifest.yaml",
        "deno.json",
        "deno.lock",
        "README.md",
        "LICENSE",
        "THIRD_PARTY_NOTICES.md",
      ]
    ) {
      await existingEntry(join(repo, filename), false);
      await Deno.copyFile(join(sourceRoot, filename), join(repo, filename));
    }
  }
  if (pull && config.profile !== "demo") {
    for (const [name, version] of Object.entries(profilePins(config))) {
      await command(["extension", "pull", `${name}@${version}`, "--yes", "--json"], repo);
    }
  }
  for (const descriptor of Object.values(selected)) {
    const loaded = await jsonCommand<{ version: string; methods: { name: string }[] }>([
      "model",
      "type",
      "describe",
      descriptor.type,
      "--compact",
    ], repo);
    if (loaded.version !== descriptor.version) {
      throw new Error(
        `Provider ${descriptor.id} requires ${descriptor.type}@${descriptor.version}, loaded ${loaded.version}. Check local extension sources for an override.`,
      );
    }
    for (const method of Object.values(descriptor.methods)) {
      if (!loaded.methods.some((m) => m.name === method)) {
        throw new Error(`Provider ${descriptor.id} is missing method ${method}`);
      }
    }
  }
  const definitions = await jsonCommand<{ results: { name: string; id: string; type: string }[] }>([
    "model",
    "search",
  ], repo);
  const existing = new Map(definitions.results.map((d) => [d.name, d]));
  const demo = fixtureReservations(config, repo);
  if (config.profile === "demo" && !demo) {
    if (config.curator?.automatic) {
      throw Error("Automatic curator requires isolated fixture storage");
    }
    // A reconfiguration must not let an outstanding add or a pinned release
    // fall through to a provider that cannot enforce its original reservation.
    if (existing.has("requests") || existing.has("pipeline")) {
      assertFixtureSettled(
        await queryData<FixtureRecord>(
          repo,
          '(modelName == "requests" && specName in ["reservation","releaseChoice"]) || (modelName == "pipeline" && specName == "releaseSwitch")',
          '{"spec":specName,"data":content}',
        ),
      );
    }
  }
  const define = async (name: string, type: string, globalArguments: Record<string, unknown>) => {
    const prior = existing.get(name);
    if (prior && prior.type !== type) {
      throw new Error(
        `Provider type changed for ${name}; migrate its state explicitly before replacing it`,
      );
    }
    const value = prior ??
      await jsonCommand<{ id: string; type: string; name: string }>(
        ["model", "create", type, name],
        repo,
      );
    const current = await jsonCommand<
      {
        currentTypeVersion: string;
        typeVersion: string;
        globalArguments: Record<string, unknown>;
        version: number;
        tags: Record<string, string>;
        reports?: { require?: (string | { name: string; methods?: string[] })[]; skip?: string[] };
      }
    >(["model", "get", name], repo);
    const migrationReport = "@funsaized/hoardarr/migration-comparison";
    const reports = name === "coordinator"
      ? {
        ...current.reports,
        require: [
          ...(current.reports?.require ?? []).filter((ref) =>
            (typeof ref === "string" ? ref : ref.name) !== migrationReport
          ),
          { name: migrationReport, methods: ["compareMigration"] },
        ],
      }
      : current.reports;
    if (
      JSON.stringify(current.globalArguments) === JSON.stringify(globalArguments) &&
      current.typeVersion === current.currentTypeVersion &&
      JSON.stringify(current.reports) === JSON.stringify(reports)
    ) return;
    await command(
      ["model", "edit", name, "--json"],
      repo,
      stringify({
        id: value.id,
        name,
        type,
        typeVersion: current.currentTypeVersion,
        version: current.version,
        tags: current.tags ?? {},
        globalArguments,
        methods: {},
        ...(reports ? { reports } : {}),
      }),
    );
  };
  await define("movie-catalog", "hoardarr/movie-catalog", {
    policy: config.policies.movie,
    downloadProvider: config.providers.downloader,
  });
  await define("episode-catalog", "hoardarr/episode-catalog", {
    shows: config.interests.shows.filter((s) => s.tmdbId),
    policy: config.policies.episode,
    downloadProvider: config.providers.downloader,
  });
  await define(
    "coordinator",
    "@funsaized/hoardarr/coordinator",
    config.guest ? { storage: config.guest.storage } : {},
  );
  if (config.providers.discovery === "tmdb") {
    await define("tracked-tv", "@funsaized/hoardarr/tracked-tv", {
      shows: config.interests.shows,
      ...(config.guest?.inboxAgent === "external" ? { externalCurator: true } : {}),
    });
  }
  const actual: Record<string, string> = {};
  const defined = new Set<string>();
  for (const [role, descriptor] of Object.entries(selected)) {
    const id = descriptor.id;
    const name = id === "torlink"
      ? (role === "search" ? "torlink-search" : "torlink")
      : id === "tmdb"
      ? "movie-discovery"
      : id === "guest-nordvpn"
      ? "network-session"
      : id === "fixture"
      ? "fixture"
      : `${id}-${role}`;
    actual[role] = name;
    if (!defined.has(name)) {
      let settings: Record<string, unknown> = config.providerSettings[id] ?? {};
      if (id === "torlink") {
        settings = {
          binary: config.torlink.binary,
          baseUrl: config.torlink.baseUrl,
          allowInsecureRemote: config.torlink.allowInsecureRemote,
          concurrency: role === "search" ? config.search.concurrency : config.download.concurrency,
          ...(config.torlink.token ? { token: config.torlink.token } : {}),
        };
      }
      if (id === "tmdb") settings = { apiKey: config.tmdbKey };
      if (id === "fixture") settings = { stagingRoot: config.paths.staging };
      if (id === "local") {
        settings = {
          stagingRoot: config.paths.staging,
          libraryRoot: config.paths.library,
          ...(config.guest ? { storage: config.guest.storage } : {}),
        };
      }
      if (id === "ssh") settings = { ...settings, stagingRoot: config.paths.staging };
      if (id === "gluetun") settings = { gluetunModel: "gluetun" };
      if (id === "guest-nordvpn") {
        settings = {
          guestInterface: config.guest!.vpnInterface,
          guestProtocol: config.guest!.vpnProtocol,
        };
      }
      await define(name, descriptor.type, settings);
      defined.add(name);
    }
    await define(
      `${role === "downloader" ? "download" : role}-provider`,
      "@funsaized/hoardarr/provider",
      {
        definition: name,
        ...(demo && ["downloader", "destination"].includes(role) ? { reserve: true } : {}),
        descriptor: config.guest && id === "torlink" && role === "search"
          ? { ...descriptor, methods: { ...descriptor.methods, search: "boundedSearch" } }
          : descriptor,
      },
    );
  }
  const requestSupported = Boolean(
    selected.discovery.methods.resolveTitle && selected.discovery.methods.requestTargets,
  );
  if (requestSupported) {
    const metadataSettings = selected.discovery.id === "tmdb"
      ? { apiKey: config.tmdbKey }
      : selected.discovery.id === "fixture"
      ? { stagingRoot: config.paths.staging }
      : config.providerSettings[selected.discovery.id] ?? {};
    await define("request-metadata", selected.discovery.type, metadataSettings);
  }
  await define("request-provider", "@funsaized/hoardarr/provider", {
    definition: requestSupported ? "request-metadata" : actual.discovery,
    descriptor: selected.discovery,
  });
  await define("artwork", "@funsaized/hoardarr/artwork", {
    tmdb: config.providers.discovery === "tmdb",
  });
  if (config.guest) {
    await define("research-browser", "@mgreten/agent-browser-batch", {
      binaryPath: "/usr/local/libexec/hoardarr-browser-batch",
      defaultTimeoutMs: 21000,
    });
  }
  await define("brief-research", "@funsaized/hoardarr/brief-research", {
    fixture: config.profile === "demo",
    browser: Boolean(config.guest),
    feeds: config.movieReleaseFeeds ?? [],
  });
  const installation = config.guest?.installationId ??
    parse(await Deno.readTextFile(join(repo, ".swamp.yaml"))).repoId;
  await define("requests", "@funsaized/hoardarr/requests", {
    supported: requestSupported,
    ownerSearch: {
      installation,
      policies: config.policies,
      switching: config.switching,
      staging: config.paths.staging,
      floor: config.download.minFreeBytes,
      provider: demo
        ? "fixture"
        : config.guest && config.providers.search === "torlink"
        ? "torlink"
        : "offline",
      ...(config.guest ? { interface: config.guest.vpnInterface } : {}),
      perSource: config.search.perSource,
      timeoutSeconds: config.search.timeoutSeconds,
    },
    ...(demo
      ? {
        curator: {
          discovery: actual.discovery,
          policy: config.curator ?? {},
          regional: config.interests.limit,
          region: config.interests.region,
          enabled: config.interests.movies,
          feeds: config.movieReleaseFeeds,
        },
        huntSettings: {
          installation,
          policies: config.policies,
          switching: config.switching,
          staging: config.paths.staging,
          floor: config.download.minFreeBytes,
        },
      }
      : {}),
    ...(config.providers.destination === "local" ? { libraryRoot: config.paths.library } : {}),
    resolveMethod: selected.discovery.methods.resolveTitle ?? "resolveTitle",
    retryHours: config.television.retryHours,
    ...(config.guest ? { storage: config.guest.storage } : {}),
  });
  if (config.providers.destination === "local") {
    await define("archives", "@funsaized/hoardarr/archives", {
      libraryRoot: config.paths.library,
      ...(config.guest ? { storage: config.guest.storage } : {}),
    });
  }
  await define("media-files", "hoardarr/media-files", {
    stagingRoot: config.paths.staging,
    catalogModelName: "movie-catalog",
    episodeCatalogModelName: "episode-catalog",
    sha256Binary: "/usr/bin/sha256sum",
    libraryRoot: config.providers.destination === "local"
      ? config.paths.library
      : config.providerSettings[config.providers.destination]?.libraryRoot ?? config.paths.library,
    destinationModelName: actual.destination,
    ...(config.guest
      ? {
        storage: config.guest.storage,
        journalRoot: `${config.guest.projectRoot}/state/maintenance/cleanup`,
      }
      : {}),
  });
  await define("pipeline", "@funsaized/hoardarr/pipeline", {
    ...config.observation,
    ...(demo
      ? {
        huntSettings: {
          installation,
          policies: config.policies,
          switching: config.switching,
          staging: config.paths.staging,
          floor: config.download.minFreeBytes,
        },
      }
      : {}),
    reviewedTmdbAliases: config.reviewedTmdbAliases,
    installationId: installation,
    requestModel: "requests",
    ...(config.guest
      ? {
        switchPolicy: config.switching,
        stagingRoot: config.paths.staging,
        minFreeBytes: config.download.minFreeBytes,
      }
      : {}),
    ...(config.providers.discovery === "tmdb" ? { trackedShows: config.interests.shows } : {}),
    destination: actual.destination,
    ...(config.providers.destination === "local" ? { libraryRoot: config.paths.library } : {}),
    maxMovieAttempts: config.policies.movie.maxAttempts,
    maxEpisodeAttempts: config.policies.episode.maxAttempts,
    seedTime: config.download.seedTime,
    discoveryModel: actual.discovery,
    ...(config.guest && config.providers.search === "torlink"
      ? { disabledSearchSources: disabledTorlinkSearchSources }
      : {}),
    titleOverrides: config.library.titleOverrides,
    movieEnabled: config.interests.movies,
    episodeSearchLimit: config.television.searchesPerRun,
    episodeDownloadLimit: config.television.downloadsPerRun,
    episodeRetryHours: config.television.retryHours,
    downloadProvider: config.providers.downloader,
    ...(config.guest ? { expectedInterface: config.guest.vpnInterface } : {}),
  });
  if (config.guest) await guestAssets(config, repo);
  await define("files-provider", "@funsaized/hoardarr/provider", {
    definition: "media-files",
    descriptor: DescriptorSchema.parse({
      contractVersion: 1,
      id: "files",
      roles: ["destination"],
      type: "hoardarr/media-files",
      version: "2026.11.09.1",
      capabilities: [],
      methods: {
        deliver: "stage",
        prepare: "prepare",
        stage: "stage",
        inspect: "inspect",
        manifest: "manifest",
        cleanup: "cleanup",
      },
    }),
  });
  if (config.profile === "compose-vpn-local") {
    await define("gluetun", "@kitquiet/gluetun", {
      baseUrl: "http://127.0.0.1:8000",
      apiKey: '${{ vault.get("hoardarr", "GLUETUN_API_KEY") }}',
    });
  }
  if (config.profile !== "demo") {
    await define("staging-disk", "@whyvez/disk-usage", { path: config.paths.staging });
  }
  const ids: Record<string, string> = {}, paths: Record<string, string> = {};
  for (
    const name of [
      "media",
      ...(config.guest && config.providers.downloader === "torlink"
        ? ["hoardarr-transfer-sampling"]
        : []),
      "hoardarr-artwork",
      "hoardarr-briefs",
      "hoardarr-observation",
      "hoardarr-discovery",
      "hoardarr-acquisition",
      "hoardarr-delivery",
      "hoardarr-recovery",
    ]
  ) {
    const found = await swamp(["workflow", "get", name, "--json"], repo);
    const value = found.code === 0
      ? JSON.parse(found.stdout)
      : await jsonCommand(["workflow", "create", name], repo);
    ids[name] = value.id;
    paths[name] = value.path;
  }
  const effectiveConfig = await effectiveConfiguration(config);
  for (const workflow of workflowDefinitions(effectiveConfig, ids)) {
    await Deno.writeTextFile(paths[String(workflow.name)], stringify(workflow));
  }
  const vaults = await jsonCommand<{ vaults?: { name: string }[]; results?: { name: string }[] }>([
    "vault",
    "list",
  ], repo);
  if (![...(vaults.vaults ?? []), ...(vaults.results ?? [])].some((v) => v.name === "hoardarr")) {
    await command([
      "vault",
      "create",
      "local_encryption",
      "hoardarr",
      "--config",
      JSON.stringify({
        auto_generate: true,
        base_dir: config.guest ? `${config.guest.projectRoot}/secrets/vault` : repo,
      }),
      "--json",
    ], repo);
  }
  for (const path of Object.values(config.paths)) await Deno.mkdir(path, { recursive: true });
  await Deno.writeTextFile(await configurationPath(repo), encodeConfig(config), { mode: 0o600 });
  await command(["workflow", "validate", "media", "--json"], repo);
  for (const name of Object.keys(ids).filter((n) => n !== "media")) {
    await command(["workflow", "validate", name, "--json"], repo);
  }
  if (config.guest) {
    // Preserve Swamp's assigned repository identity and external datastore mapping for a fresh disk.
    await durableJson(
      `${config.guest.projectRoot}/instance/checkout.json`,
      parse(await Deno.readTextFile(join(repo, ".swamp.yaml"))),
    );
  }
}

/** Resolve native activation from preserved state, including for operator status. */
export async function effectiveConfiguration(config: Config): Promise<Config> {
  if (config.guest) {
    const activationPath = `${config.guest.projectRoot}/state/maintenance/activation.json`;
    let enabled = false;
    try {
      const activation = JSON.parse(await Deno.readTextFile(activationPath));
      if (
        typeof activation.enabled !== "boolean" ||
        activation.installationId !== config.guest.installationId
      ) throw new Error("Invalid native activation record");
      enabled = activation.enabled;
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
    return { ...config, schedule: { ...config.schedule, enabled } };
  }
  return config;
}
