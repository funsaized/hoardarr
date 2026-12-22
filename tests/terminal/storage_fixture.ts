// Shared guards for the offline, CLI-backed fixture. No path argument or installation lookup.
import { strict as assert } from "node:assert";
import { readConfig } from "../../src/config.ts";

export async function storageFixture() {
  const root = Deno.cwd();
  assert(/^\/tmp\/terminal-qa-[\w-]+$/.test(root));
  const repo = root + "/control";
  assert.equal(await Deno.realPath(repo), repo);
  const info = await Deno.lstat(root);
  assert(info.uid === Deno.uid() && (info.mode! & 0o777) === 0o700);
  const config = await readConfig(repo + "/hoardarr.yaml");
  assert(config.profile === "demo" && !config.guest);
  assert(Object.values(config.providers).every((p) => ["fixture", "local"].includes(p)));
  assert(Object.values(config.paths).every((p) => p.startsWith(repo + "/payload/")));
  assert(!Deno.env.get("SWAMP_REPO_DIR") && !Deno.env.get("SWAMP_SERVE_URL"));
  return { root, repo };
}
