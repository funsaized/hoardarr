import { join } from "node:path";
import { z } from "npm:zod@4.5.1";
import { createHash } from "node:crypto";

export const Generation = z.strictObject({
  version: z.literal(1),
  installation: z.uuid(),
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  runtime: z.string().regex(/^[a-f0-9]{64}$/),
});
export type Generation = z.infer<typeof Generation>;
export async function activeGeneration(project: string, installation: string) {
  const path = join(project, "instance/library-generation.json");
  try {
    const stat = await Deno.lstat(path);
    if (!stat.isFile || stat.isSymlink) throw Error("Invalid library generation manifest");
    const gen = Generation.parse(JSON.parse(await Deno.readTextFile(path)));
    if (gen.installation !== installation) throw Error("Foreign library generation");
    return gen;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null;
    throw e;
  }
}
export async function activeDatastore(project: string, installation: string) {
  const gen = await activeGeneration(project, installation);
  return gen
    ? join(project, "instance/library-generations", gen.name, "datastore")
    : join(project, "instance/datastore");
}
export async function runtimeIdentity() {
  return createHash("sha256").update(await Deno.readFile("/etc/hoardarr/runtime-manifest.json"))
    .digest("hex");
}
