import { createHash } from "node:crypto";
import { join } from "node:path";
import { activeGeneration } from "../../extensions/models/_lib/library_generation.ts";
import { readGuestIdentity } from "../../extensions/models/_lib/guest.ts";
export type Binding = { installation: string; generation: string; uid: number; datastore?: string };
export async function identity(): Promise<Binding> {
  const { installationId: installation, uid, projectRoot } = await readGuestIdentity();
  for (
    const path of ["state/maintenance/migration-pending.json", "instance/library-cutover.json"]
  ) {
    try {
      await Deno.lstat(join(projectRoot, path));
      throw Error("Generation change pending");
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }
  const active = await activeGeneration(projectRoot, installation);
  const path = active
    ? join(projectRoot, "instance/library-generations", active.name, "datastore")
    : join(projectRoot, "instance/datastore");
  if ((await Deno.realPath(path)) !== path || !(await Deno.lstat(path)).isDirectory) {
    throw Error("Active datastore unavailable");
  }
  const datastore = createHash("sha256").update(path).digest("hex");
  return { installation, uid, datastore, generation: JSON.stringify(active) };
}
