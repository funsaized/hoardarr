// A separate fixture process owns all mutations. This adapter can only read.
import { serve } from "../../src/owner/service.ts";
import { catalogNotices } from "../../src/owner/catalog-notices.ts";
import { session } from "../owner_perf/seed.ts";
import { runFixture } from "./serve_fixture.ts";
import { storageFixture } from "./storage_fixture.ts";
import { createHash } from "node:crypto";
const { root, repo } = await storageFixture();
const reader = Deno.args[0] === "companion" ? "session" : Deno.args[0];
if (reader !== "paged" && reader !== "session") throw Error("Unknown reader");
const generation = await Deno.readTextFile(root + "/identity");
const control = Deno.env.get("SWAMP_CONTROL_PLANE_DIR");
let datastore;
if (control) {
  if (!control.endsWith("/control-plane")) throw Error("Invalid fixture storage");
  const directory = control.slice(0, -"control-plane".length) + "datastore";
  if (await Deno.realPath(directory) !== directory) throw Error("Unexpected fixture storage");
  datastore = createHash("sha256").update(directory).digest("hex");
}
const runtime = Deno.args[1] ?? root;
if (runtime !== root) {
  const info = await Deno.lstat(runtime);
  if (
    !/^\/tmp\/terminal-idle-[\w-]+$/.test(runtime) || !info.isDirectory ||
    info.uid !== Deno.uid() || (info.mode! & 0o777) !== 0o700
  ) throw Error("Expected private idle fixture");
}
// This optional counter lives beside the test driver, outside Swamp. Only
// the fixture writer advances it. Capture it before the first inventory.
const latest = async () => Number(await Deno.readTextFile(root + "/commits"));
const initial = Deno.env.get("TERMINAL_TEST_REVISIONS") === "1" ? await latest() : undefined;
const server = await serve(runtime, {
  repo,
  reader,
  sessionExecutable: Deno.args[0] === "companion" ? Deno.args[2] : undefined,
  path: runtime + "/checkpoint",
  sourceNotices: true,
  binding: { installation: session, generation, uid: Deno.uid()!, datastore },
});
const notices = initial === undefined
  ? undefined
  : catalogNotices(initial, latest, server.catalogChanged);
try {
  await runFixture(server, runtime, notices?.observe);
} finally {
  notices?.close();
}
