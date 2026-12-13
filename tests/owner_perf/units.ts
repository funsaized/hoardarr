/** Generate the real appliance units in an offline, unenrolled image only. */
import { nativeConfig } from "../native_config.ts";
import { guestAssets } from "../../src/native.ts";
import { strict as assert } from "node:assert";
const [root, port] = Deno.args;
const project = root + "/library-" + Deno.cwd().split("-").at(-1);
assert(/^\/var\/lib\/astra-perf-(500|5000)$/.test(Deno.cwd()));
assert(/^\d{4,5}$/.test(port) && Number(port) > 1024 && Number(port) < 65536);
const c = nativeConfig(project);
const user = (await Deno.readTextFile("/etc/passwd")).split("\n").map((s) => s.split(":"))
  .find((row) => Number(row[2]) === Deno.uid())?.[0];
assert(user && Deno.uid());
const identity = {
  schemaVersion: 1,
  installationId: "40000000-0000-4000-8000-0000000" + project.split("-").at(-1)!.padStart(5, "0"),
  projectRoot: project,
  repoRoot: Deno.cwd() + "/control",
  purpose: "qualification",
  user,
  uid: Deno.uid(),
  gid: Deno.gid(),
  vpnInterface: "nordlynx",
  vpnProtocol: "NORDLYNX",
};
Object.assign(c.guest!, identity, { boardOrigin: "http://127.0.0.1:" + port });
try {
  // Preserve identity across a reboot. Recreating the file would make the
  // recovery check pass even if the original file had been lost.
  assert.deepEqual(JSON.parse(await Deno.readTextFile("identity.json")), identity);
} catch (error) {
  if (!(error instanceof Deno.errors.NotFound)) throw error;
  await Deno.writeTextFile("identity.json", JSON.stringify(identity), { createNew: true });
}
await guestAssets(c, identity.repoRoot, Deno.cwd() + "/units");
