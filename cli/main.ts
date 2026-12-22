#!/usr/bin/env -S deno run --allow-all
import { operationArguments } from "../src/owner/operations.ts";
import { operationCatalog, operationForm, operationInputs } from "../src/owner/reference.js";
import { Resolution } from "../extensions/models/_lib/attention.ts";
import { previewIdentities } from "../src/identity.ts";
import { movieSummary } from "../src/movies.ts";
/** Hoardarr operator CLI. All scheduled execution remains a Swamp workflow. */
import { ARCHIVE_HELP, archiveCommand } from "../src/archive.ts";
import { tvProgress } from "../extensions/models/_lib/tv_progress.ts";
import { requestCommand, requestStatus, validateRequestOptions } from "../src/requests.ts";
import type { SearchState } from "../extensions/models/_lib/tv_backlog.ts";
import { dirname, join, resolve } from "node:path";
import { ConfigSchema, defaultConfig, readConfig } from "../src/config.ts";
import { effectiveConfiguration, ensureIdle, exists, install } from "../src/install.ts";
import { backup } from "../src/backup.ts";
import { command, jsonCommand, swamp, withPreparedSwamp } from "../src/swamp.ts";
import { prepareCompose } from "../src/compose.ts";
import { doctor } from "../src/doctor.ts";
import {
  assertAdmission,
  leaseOperation,
  ownershipDirectory,
  readLease,
  withOperatorGate,
} from "../extensions/models/_lib/runtime.ts";
import {
  assertCommissioned,
  assertGuestStopped,
  configurationPath,
  initializeNative,
  withNativeInitialization,
} from "../src/native.ts";
import { durableJson, durableRemove } from "../extensions/models/_lib/durable.ts";
import { recoverApplyTransaction } from "../src/transaction.ts";
import { readTorlinkState } from "../src/torlink_state.ts";
import {
  inhibitAdmissions,
  recoverSnapshotMaintenance,
  restoreSnapshot,
} from "../src/maintenance.ts";
import { prepareRelocation, resumeRelocation } from "../src/migration_actions.ts";
import {
  compareInventories,
  inventoryInstallation,
  InventorySchema,
} from "../src/migration_inventory.ts";

import { traceCommand } from "../src/owner_trace.ts";
import { boardCall, libraryCall, processInbox, readFrame } from "../src/library_api.ts";
import { activeDatastore } from "../extensions/models/_lib/library_generation.ts";
import { migrationCommand } from "../src/library_migration.ts";

const HELP = `Hoardarr operator
Usage: hoardarr <command> [--dir PATH] [--config PATH] [--json]

init       Prepare and install a demo or compose-vpn-local profile (--profile NAME).
apply      Generate and validate definitions from the selected configuration.
doctor     Check runtime, extension loading and configured filesystem paths.
confirm-series Choose a TVmaze series (--review KEY --id ID --revision TIME).
identity   preview tracked-episode links, remaining conflicts and air-time holds.
resolve    exclude|link|retry|pause|resume|reseed|recheck --target KEY --revision VALUE [--candidate ID] [--match ID] [--control SESSION].
plan       Preview catalog work; --refresh also refreshes discovery.
run        Reconcile discovery, downloads, verified delivery and cleanup.
archive    Preview, submit, inspect or cancel removal of exported local copies (archive help for options).
organize   Organize existing local library copies; --dry-run previews filenames.
status     Show catalog states and outstanding reconciliation ownership.
request    Manage scoped media requests (request help for options).
operations Show the versioned operator contract. Use --json for structured results.

${operationCatalog.operations.map((op) => operationForm(op.command)[0]).join("\n")}
recover    Restore the environment and release an interrupted run's ownership.
recover-apply Roll back an interrupted native configuration transaction (--journal PATH).
recover-maintenance Verify and release a restored snapshot's own maintenance owner (--snapshot, --owner).
schedule   enable|disable the generated schedule.
backup     Archive installation definitions and state outside the installation.
movies [explain TITLE_OR_TMDB_ID]   Show saved movie progress, archive counts and search problems.
native-init Initialize a fresh, root-identified guest installation; admissions stay inhibited.
native-service-check Check commissioning and guest readiness at service startup.
native-check Assert commissioning, storage, admission, downloader state and guest readiness.
inhibit    Persistently inhibit new media admissions; current owner may finish/recover.
admit      Reopen native admissions after commissioning and maintenance verification.
restore    Verify and restore a complete snapshot into new explicit roots (--snapshot, --mapping).
library    Agent intake, request status and generation migration.
migration  inventory | compare | prepare --mapping JSON --snapshot PATH | resume --session UUID.

Fresh schedules are disabled. Swamp authentication is required even for the demo.
`;
async function mainUnlocked(
  argv: string[],
  received?: { frame: unknown; activation: number },
  receive?: (value: unknown) => void,
): Promise<void> {
  const action = argv[0] ?? "help";
  const option = (key: string, fallback?: string) => {
    const index = argv.indexOf(key);
    return index < 0 ? fallback : argv[index + 1];
  };
  const repo = resolve(option("--dir", Deno.cwd())!),
    configPath = resolve(option("--config", await configurationPath(repo))!);
  const output = receive ??
    ((value: unknown) =>
      console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2)));
  if (["help", "--help", "-h"].includes(action)) {
    output(HELP);
    return;
  }
  if (action === "archive" && argv.some((arg) => ["help", "--help", "-h"].includes(arg))) {
    output(ARCHIVE_HELP);
    return;
  }
  if (action === "native-init") {
    if (await exists(configPath)) {
      throw new Error("Configuration exists; use apply or explicit migration");
    }
    const config = await initializeNative(repo);
    await install(config, repo, { pull: !argv.includes("--no-pull") });
    output({
      installed: repo,
      profile: config.profile,
      admissions: "inhibited",
      scheduleActive: false,
    });
    return;
  }
  if (action === "inhibit") {
    await inhibitAdmissions(repo, option("--reason", "Operator maintenance")!);
    output({ admissions: "inhibited" });
    return;
  }
  if (action === "restore") {
    const snapshot = option("--snapshot"), mapping = option("--mapping");
    if (!snapshot || !mapping) {
      throw new Error("restore requires --snapshot PATH and --mapping JSON_FILE");
    }
    await restoreSnapshot(resolve(snapshot), JSON.parse(await Deno.readTextFile(mapping)));
    output({ restored: true, admissions: "remain inhibited until qualified" });
    return;
  }
  if (action === "migration") {
    if (argv[1] === "prepare") {
      const mapping = option("--mapping"), snapshot = option("--snapshot");
      if (!mapping || !snapshot) {
        throw new Error("Use --mapping JSON_FILE and --snapshot COMPLETE_SNAPSHOT");
      }
      output(
        await prepareRelocation(
          await readConfig(configPath),
          repo,
          resolve(snapshot),
          JSON.parse(await Deno.readTextFile(mapping)),
        ),
      );
      return;
    }
    if (argv[1] === "resume") {
      const session = option("--session");
      if (!session) throw new Error("Use --session UUID from the pending migration");
      output(await resumeRelocation(await readConfig(configPath), repo, session));
      return;
    }
    if (argv[1] === "inventory") {
      const path = option("--output");
      if (!path) {
        throw new Error(
          "Use --output for the private semantic inventory; it can contain acquisition locators",
        );
      }
      await durableJson(resolve(path), await inventoryInstallation(repo));
      output({
        inventory: resolve(path),
        consistency:
          "Read-only observation; a consistent snapshot additionally requires maintenance and stopped writers",
      });
      return;
    }
    if (argv[1] === "compare") {
      const before = option("--before"), after = option("--after");
      if (!before || !after) throw new Error("Use --before and --after inventory paths");
      const result = compareInventories(
        InventorySchema.parse(JSON.parse(await Deno.readTextFile(before))),
        InventorySchema.parse(JSON.parse(await Deno.readTextFile(after))),
        option("--mapping") ? JSON.parse(await Deno.readTextFile(option("--mapping")!)) : [],
      );
      output(result);
      if (!result.passed) throw new Error("Migration comparison failed; cutover is blocked");
      return;
    }
    throw new Error("Use migration inventory, compare, prepare or resume");
  }
  if (action === "init") {
    if (await exists(configPath)) {
      throw new Error("Configuration already exists; use apply");
    }
    const profile = option("--profile", "compose-vpn-local") as "demo" | "compose-vpn-local";
    if (!["demo", "compose-vpn-local"].includes(profile)) {
      throw new Error("Use demo or compose-vpn-local; native images use protected provisioning");
    }
    if (profile === "compose-vpn-local") {
      await prepareCompose(repo);
      output({ prepared: repo, next: "Configure secrets and run docker compose up -d" });
      return;
    }
    const config = defaultConfig(join(repo, "payload"), profile);
    if (profile === "demo") config.download.minFreeBytes = 0;
    await install(config, repo, { pull: !argv.includes("--no-pull") });
    output({
      installed: repo,
      profile,
      scheduleEnabled: false,
      next: profile === "demo"
        ? "hoardarr run"
        : "Configure VPN, credentials and mounts, then run doctor",
    });
    return;
  }
  if (action === "backup") {
    output({ backup: await backup(repo, option("--backup-dir", `${repo}-backups`)!) });
    return;
  }
  const config = await readConfig(configPath);
  if (action === "library") {
    if (argv[1] === "board-call") {
      if (!received) throw Error("Missing v1 frame");
      output(
        await traceCommand(
          received.frame,
          (frame) => boardCall(repo, config, frame),
          received.activation,
        ),
      );
      return;
    }
    if (argv[1] === "call" || argv[1] === "adapter-call") {
      output(
        await libraryCall(
          repo,
          config,
          await readFrame(Deno.stdin.readable),
          argv[1] === "adapter-call"
            ? "adapter." + (config.guest?.adapterUser ?? config.guest?.user ?? "local")
            : "operator",
        ),
      );
      return;
    }
    if (argv[1] === "tick") {
      output(await processInbox(repo, config));
      return;
    }
    output(await migrationCommand(argv.slice(1), repo, config));
    return;
  }
  if (action === "identity") {
    if (argv[1] !== "preview") throw Error("Use identity preview");
    output(await previewIdentities(repo, config.interests.shows));
    return;
  }
  if (action === "movies") {
    const args = argv.slice(1, argv.includes("--dir") ? argv.indexOf("--dir") : undefined).filter(
      (a) => a !== "--json",
    );
    if (args.length && (args[0] !== "explain" || args.length < 2)) {
      throw new Error("Use movies [explain TITLE_OR_TMDB_ID]");
    }
    output(await movieSummary(repo, args.length ? args.slice(1).join(" ") : undefined));
    return;
  }
  if (action === "resolve") {
    if (config.guest) await assertCommissioned(config, repo);
    else if (!["link", "exclude"].includes(argv[1])) {
      throw Error("Transfer and search controls require an enrolled installation");
    }
    const data = Resolution.parse(
      argv[1] === "link" ? { action: "link", ...operationInputs("resolve link", argv) } : {
        action: argv[1],
        target: option("--target"),
        revision: option("--revision"),
        ...(option("--candidate") ? { candidate: Number(option("--candidate")) } : {}),
        ...(option("--match") ? { match: Number(option("--match")) } : {}),
        ...(option("--control") ? { control: option("--control") } : {}),
      },
    );
    const result = await jsonCommand<Record<string, unknown>>([
      "model",
      "method",
      "run",
      "pipeline",
      "resolveAttention",
      ...Object.entries(data).flatMap(([k, v]) => ["--input", k + "=" + v]),
    ], repo);
    output({ status: "succeeded", runId: result.runId ?? result.id });
    return;
  }
  if (action === "confirm-series") {
    if (!config.guest) throw new Error("Series review requires an enrolled operator console");
    await assertCommissioned(config, repo);
    const review = option("--review"), id = option("--id"), revision = option("--revision");
    if (
      !review || !/^tracked-[a-f0-9]{32}-status$/.test(review) || !id ||
      !/^[1-9][0-9]{0,14}$/.test(id) || !revision || !Number.isFinite(Date.parse(revision))
    ) throw new Error("Invalid series review");
    await assertAdmission(repo, true);
    await leaseOperation(repo, async (path) => {
      if (await readLease(path)) throw new Error("An installation operation is running");
      await command([
        "model",
        "method",
        "run",
        "tracked-tv",
        "confirmSeries",
        "--input",
        "review=" + review,
        "--input",
        "id=" + id,
        "--input",
        "revision=" + revision,
        "--json",
      ], repo);
    });
    output({ status: "succeeded" });
    return;
  }
  if (action === "archive") {
    if (config.providers.destination !== "local") {
      throw new Error("Archive requires the local destination");
    }
    if (config.guest) await assertCommissioned(config, repo);
    output(await archiveCommand(argv, repo));
    return;
  }
  if (action === "request") {
    output(await requestCommand(argv, repo, config));
    return;
  }
  if (action === "recover-maintenance") {
    const snapshot = option("--snapshot"), owner = option("--owner");
    if (!config.guest || !snapshot || !owner) {
      throw new Error("Use a native installation, --snapshot PATH and --owner UUID");
    }
    await recoverSnapshotMaintenance(
      repo,
      config.guest.projectRoot,
      resolve(snapshot),
      owner,
      () => assertGuestStopped(config, repo),
    );
    output({ recovered: true, owner, admissions: "remain inhibited" });
    return;
  }
  if (action === "admit") {
    if (!config.guest) throw new Error("admit requires a native installation");
    await assertCommissioned(config, repo);
    await readTorlinkState(config.paths.state);
    await ensureIdle(repo);
    await command(["model", "method", "run", "network-session", "assert-guest", "--json"], repo);
    await leaseOperation(repo, async (path) => {
      if (await readLease(path)) {
        throw new Error("Existing ownership must finish or recover before reopening admissions");
      }
      await durableJson(join(dirname(path), "admission.json"), {
        inhibited: false,
        reason: "Explicitly admitted after maintenance verification",
      });
    });
    output({
      admissions: "open",
      scheduleActive: (await effectiveConfiguration(config)).schedule.enabled,
    });
    return;
  }
  if (action === "recover-apply") {
    if (!config.guest) throw new Error("recover-apply requires a native installation");
    await inhibitAdmissions(repo, "Interrupted configuration recovery");
    const journal = option("--journal");
    const root = `${config.guest.projectRoot}/state/maintenance`;
    if (!journal || dirname(resolve(journal)) !== `${root}/apply`) {
      throw new Error("Select this installation's exact apply checkpoint directory");
    }
    const leasePath = join(await ownershipDirectory(repo), "lease.json");
    const lease = await readLease(leasePath);
    if (!lease || lease.kind !== "configuration") {
      throw new Error("No interrupted configuration owner");
    }
    await recoverApplyTransaction(repo, resolve(journal), {
      owner: lease.owner,
      externalManaged: [
        await activeDatastore(config.guest.projectRoot, config.guest.installationId),
        `${config.guest.projectRoot}/hoardarr.yaml`,
        `${config.guest.projectRoot}/instance/checkout.json`,
      ],
      effectsRoot: `${root}/effects`,
      verifyNoWriters: () => assertGuestStopped(config, repo),
    });
    for (const workflow of ["media", "hoardarr-recovery"]) {
      await command(["workflow", "validate", workflow, "--json"], repo);
    }
    await leaseOperation(repo, async (path) => {
      if ((await readLease(path))?.owner !== lease.owner) {
        throw new Error("Configuration owner changed during recovery");
      }
      await durableRemove(path);
    });
    output({ recovered: true, owner: lease.owner, admissions: "remain inhibited" });
    return;
  }
  if (action === "native-check" || action === "native-service-check") {
    await assertCommissioned(config, repo, action === "native-service-check");
    if (action === "native-check") await assertAdmission(repo, true);
    await readTorlinkState(config.paths.state);
    const wait = action === "native-service-check" && argv.includes("--wait-vpn");
    await command([
      "model",
      "method",
      "run",
      "network-session",
      wait ? "wait-guest" : "assert-guest",
      "--json",
    ], repo);
    output({ ready: true });
    return;
  }
  if (action === "apply") {
    await install(config, repo, { pull: !argv.includes("--no-pull") });
    output({ applied: repo });
    return;
  }
  if (action === "schedule") {
    const mode = argv[1];
    if (mode !== "enable" && mode !== "disable") {
      throw new Error("Use schedule enable or schedule disable");
    }
    await ensureIdle(repo);
    config.schedule.enabled = mode === "enable";
    if (config.guest) {
      if (mode === "enable") {
        await assertCommissioned(config, repo);
        await assertAdmission(repo, true);
      }
      await durableJson(`${config.guest.projectRoot}/state/maintenance/activation.json`, {
        installationId: config.guest.installationId,
        enabled: mode === "enable",
      });
    }
    await install(ConfigSchema.parse(config), repo, { pull: false });
    output({ schedule: config.schedule });
    return;
  }
  if (action === "doctor") {
    const report = await doctor(config, repo, argv.includes("--live"));
    output(report);
    if (!report.ok) throw new Error("Preflight failed; resolve the failed checks before running");
    return;
  }
  if (action === "status") {
    const result = await jsonCommand([
      "data",
      "query",
      'modelName in ["movie-catalog", "episode-catalog"] && name.startsWith("catalog-")',
      "--select",
      '{"name": name, "status": attributes.status, "error": attributes.error, "archivedAt": ("archivedAt" in attributes ? attributes.archivedAt : null)}',
    ], repo);
    const episodes = await jsonCommand<{ results: Record<string, unknown>[] }>([
      "data",
      "query",
      'modelName == "episode-catalog" && specName == "episode"',
      "--select",
      "content",
    ], repo);
    const attempts = await jsonCommand<{ results: { attempts: SearchState }[] }>([
      "data",
      "query",
      'modelName == "pipeline" && name == "searchState-current"',
      "--select",
      "content",
    ], repo);
    const identities = await jsonCommand([
      "data",
      "query",
      'specName == "resolvedShow"',
      "--select",
      "content",
    ], repo);
    const snapshots = await jsonCommand<{ results: Record<string, unknown>[] }>([
      "data",
      "query",
      'name == "snapshot-current" && specName == "snapshot"',
      "--select",
      "content",
    ], repo);
    const searches = await jsonCommand<{ results: Record<string, unknown>[] }>([
      "data",
      "query",
      'name == "search-current" && specName == "search"',
      "--select",
      "content",
    ], repo);
    output({
      downloader: { source: "saved-snapshot", snapshots: snapshots.results },
      searchHealth: searches.results.map((s) => ({
        searchedAt: s.searchedAt,
        errors: (s.queries as Record<string, unknown>[] ?? []).flatMap((q) =>
          Object.entries(q.sources as Record<string, { ok: boolean; error?: string }> ?? {})
            .filter(([, source]) => !source.ok)
            .map(([source, result]) => ({ query: q.key, source, error: result.error }))
        ),
      })),
      shows: identities,
      television: tvProgress(episodes.results, attempts.results[0]?.attempts ?? {}),
      requests: (await requestStatus(repo, config)).requests,
      limits: { movieWeekly: config.interests.limit, television: config.television },
      catalog: result,
      schedule: (await effectiveConfiguration(config)).schedule,
      lease: await readLease(join(await ownershipDirectory(repo), "lease.json")),
    });
    return;
  }
  if (action === "recover") {
    if (config.guest) {
      await assertGuestStopped(config, repo, true);
      // A dead process can leave Swamp run records active. Reap only after root proves writers gone;
      // application ownership and catalogs stay intact for the recovery DAG.
      await command(["run", "doctor", "--fix", "--json"], repo);
    }
    await ensureIdle(repo);
    const lease = await readLease(join(await ownershipDirectory(repo), "lease.json"));
    if (!lease) {
      output({ recovered: false, reason: "No held lease" });
      return;
    }
    if (lease.kind && lease.kind !== "media") {
      throw new Error("Use the matching maintenance/configuration recovery path for this owner");
    }
    await command(["workflow", "validate", "hoardarr-recovery", "--json"], repo);
    await command([
      "workflow",
      "run",
      "hoardarr-recovery",
      "--input",
      `owner=${lease.owner}`,
      "--json",
    ], repo);
    await command([
      "model",
      "method",
      "run",
      "coordinator",
      "release",
      "--input",
      `owner=${lease.owner}`,
      "--json",
    ], repo);
    output({ recovered: true, owner: lease.owner });
    return;
  }
  if (action === "plan" || action === "run" || action === "organize") {
    if (action === "organize" && config.providers.destination !== "local") {
      throw new Error("Existing-library reorganization currently requires the local destination");
    }
    if (config.guest) {
      await assertAdmission(repo, true);
      if (await readLease(join(await ownershipDirectory(repo), "lease.json"))) {
        throw new Error("Existing owner must finish or recover before native execution");
      }
      if (action !== "plan" || argv.includes("--refresh")) await assertCommissioned(config, repo);
    }
    await command(["workflow", "validate", "media", "--json"], repo);
    const result = await swamp([
      "workflow",
      "run",
      "media",
      "--input",
      `dryRun=${action === "plan" || argv.includes("--dry-run")}`,
      "--input",
      `refresh=${argv.includes("--refresh")}`,
      "--input",
      `reorganize=${action === "organize"}`,
      "--input",
      `acquire=${action !== "organize"}`,
      "--json",
    ], repo);
    if (argv.includes("--json")) output(result.stdout);
    else {try {
        const value = JSON.parse(result.stdout);
        output({ status: value.status, runId: value.runId ?? value.id, workflow: "media" });
      } catch {
        output(result.stdout);
      }}
    let failed = result.code !== 0;
    try {
      failed ||= JSON.parse(result.stdout).status !== "succeeded";
    } catch {
      failed = true;
    }
    if (failed) {
      throw new Error(
        "Run failed; inspect the Swamp workflow report and use recover if ownership remains held",
      );
    }
    return;
  }
  throw new Error(`Unknown command: ${action}`);
}
export async function main(argv: string[]): Promise<void> {
  if (argv[0] === "request") validateRequestOptions(argv);
  const action = argv[0] ?? "help";
  if (["help", "--help", "-h"].includes(action)) {
    console.log(HELP);
    return;
  }
  if (action === "operations") {
    console.log(
      argv.includes("--json")
        ? JSON.stringify(operationCatalog, null, 2)
        : operationCatalog.operations.map((op) => operationForm(op.command).join("\n")).join(
          "\n\n",
        ),
    );
    return;
  }
  const index = argv.indexOf("--dir"), repo = resolve(index < 0 ? Deno.cwd() : argv[index + 1]);
  if (action === "native-init") {
    return await withNativeInitialization(repo, () => mainUnlocked(argv));
  }
  if (["init", "restore", "inhibit"].includes(action)) return await mainUnlocked(argv);
  const exclusive = [
    "apply",
    "backup",
    "migration",
    "schedule",
    "recover",
    "recover-apply",
    "confirm-series",
    "resolve",
    "recover-maintenance",
    "admit",
  ].includes(action) || (action === "library" && ["export", "activate"].includes(argv[1]));
  // A v1 script can close its input without a command. Never acquire a lock,
  // resolve configuration or enter a behavior until the complete frame arrives.
  if (action === "library" && argv[1] === "board-call") {
    const activation = performance.now();
    return await withPreparedSwamp(
      repo,
      () => readFrame(Deno.stdin.readable, true),
      (frame) => withOperatorGate(repo, false, () => mainUnlocked(argv, { frame, activation })),
    );
  }
  await withOperatorGate(repo, exclusive, () => mainUnlocked(argv));
}
/** Reuse the operator implementation and its gate, with no caller-selected flags. */
export async function ownerOperation(
  repo: string,
  mode: string,
  input: unknown,
  confirm: () => Promise<void>,
) {
  const argv = [...operationArguments(mode, input), "--dir", repo];
  if (argv[0] === "request") validateRequestOptions(argv);
  return await withOperatorGate(repo, ["resolve", "confirm-series"].includes(argv[0]), async () => {
    await confirm();
    let result: unknown;
    await mainUnlocked(argv, undefined, (value) => {
      result = value;
    });
    return result;
  });
}

if (import.meta.main) {
  try {
    await main(Deno.args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    Deno.exitCode = 1;
  }
}
