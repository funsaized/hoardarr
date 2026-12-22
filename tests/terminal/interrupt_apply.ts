// Fault injection in an uncommissioned, networkless qualification guest only.
// The actual application creates the archives and the installed CLI recovers them.
import { strict as assert } from "node:assert";

const repo = "/var/lib/hoardarr/control";
assert(Deno.uid() && Deno.cwd() === repo);
const file = "/etc/hoardarr/instance.json";
const info = await Deno.lstat(file);
assert(info.isFile && !info.uid && !(info.mode! & 0o022));
const guest = JSON.parse(await Deno.readTextFile(file));
const project = guest.projectRoot;
assert(guest.purpose === "qualification" && guest.repoRoot === repo);
assert(guest.uid === Deno.uid() && /\/dist\/pqa[a-f0-9]{8}$/.test(project));
await assert.rejects(Deno.lstat("/etc/hoardarr/commissioned.json"), Deno.errors.NotFound);
const load = (path: string) => import("file:///opt/hoardarr/" + path);
const { assertGuestContext, assertGuestStopped } = await load("src/native.ts");
const { ensureIdle } = await load("src/install.ts");
const { readConfig } = await load("src/config.ts");
const { withOperatorGate, leaseOperation, readLease } = await load(
  "extensions/models/_lib/runtime.ts",
);
const { durableJson } = await load("extensions/models/_lib/durable.ts");
const { activeDatastore } = await load("extensions/models/_lib/library_generation.ts");
const { applyTransaction } = await load("src/transaction.ts");
const path = project + "/hoardarr.yaml";
const config = await readConfig(path);
await assertGuestContext(config, repo);
const root = project + "/state/maintenance";
const owner = crypto.randomUUID();
await withOperatorGate(repo, true, async () => {
  await assertGuestStopped(config, repo);
  await ensureIdle(repo);
  const datastore = await activeDatastore(project, guest.installationId);
  const comment = "\n# Isolated interruption " + owner + "\n";
  const prior = await Deno.readTextFile(path);
  assert(!prior.includes("# Isolated interruption"));
  await leaseOperation(repo, async (lease: string) => {
    assert(!await readLease(lease));
    const gate = JSON.parse(await Deno.readTextFile(root + "/ownership/admission.json"));
    assert.equal(gate.inhibited, true);
    await durableJson(lease, {
      owner,
      kind: "configuration",
      acquiredAt: new Date().toISOString(),
      storage: config.guest.storage,
    });
  });
  await applyTransaction(repo, async () => {
    // Exit while a real configuration change is visible. No partial commit,
    // fake journal or deliberate change to media, checkout code or tooling.
    await Deno.writeTextFile(path, comment, { append: true, create: false });
    assert.equal(await Deno.readTextFile(path), prior + comment);
    console.log(JSON.stringify({ interrupted: owner, installation: guest.installationId }));
    Deno.exit(88);
  }, {
    owner,
    journalRoot: root + "/apply",
    externalManaged: [datastore, path, project + "/instance/checkout.json"],
    effectsRoot: root + "/effects",
  });
});
throw Error("Missing interruption");
