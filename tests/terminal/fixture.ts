// No Swamp repo or login is opened by this synthetic fixture.
import { session } from "../owner_perf/seed.ts";
import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
function privateRoot(root: string) {
  assert(root.startsWith("/tmp/") && Deno.realPathSync(root) === root);
  const info = Deno.lstatSync(root);
  assert(info.isDirectory && info.uid === Deno.uid() && (info.mode! & 0o777) === 0o700);
}
export async function setup(root: string, size: number) {
  privateRoot(root);
  assert.equal([...Deno.readDirSync(root)].length, 0);
  const { project } = await import("./cel.ts");
  const { rows } = project(size);
  Deno.writeTextFileSync(root + "/seed", JSON.stringify(rows), { createNew: true, mode: 0o600 });
  Deno.writeTextFileSync(root + "/overlay", "{}", { createNew: true, mode: 0o600 });
  Deno.writeTextFileSync(root + "/identity", crypto.randomUUID(), { createNew: true, mode: 0o600 });
  return rows;
}
export function start(root: string) {
  privateRoot(root);
  for (const name of ["identity", "seed", "overlay"]) {
    const info = Deno.lstatSync(root + "/" + name);
    assert(info.isFile && info.uid === Deno.uid() && info.nlink === 1);
  }
  Deno.env.set("HOARDARR_SWAMP", fileURLToPath(new URL("session.mjs", import.meta.url)));
  return {
    repo: root,
    path: root + "/checkpoint",
    binding: {
      installation: session,
      uid: Deno.uid()!,
      generation: Deno.readTextFileSync(root + "/identity"),
    },
  };
}
export function publish(root: string, data: object) {
  Deno.writeTextFileSync(root + "/next", JSON.stringify(data), { mode: 0o600 });
  Deno.renameSync(root + "/next", root + "/overlay");
}
if (import.meta.main) await setup(Deno.args[0], Number(Deno.args[1]));
