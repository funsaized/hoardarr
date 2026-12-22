import { parse } from "npm:yaml@2.8.1";
import { z } from "npm:zod@4.5.1";
import { createHash } from "node:crypto";
import { libraryItemId } from "../../extensions/models/_lib/catalog_identity.ts";
import { type Binding, identity } from "./catalog-binding.ts";

export async function installedBinding(repo: string, native: boolean): Promise<Binding> {
  const uid = Deno.uid();
  if (!uid || await Deno.realPath(repo) !== repo) {
    throw Error("Use the canonical installation under the service account");
  }
  const file = repo + "/.swamp.yaml";
  const info = await Deno.lstat(file);
  if (!info.isFile || info.isSymlink || info.uid !== uid || (info.mode! & 0o022)) {
    throw Error("Untrusted checkout");
  }
  const marker = z.object({
    repoId: z.uuid(),
    datastore: z.object({
      path: z.string(),
      type: z.literal("filesystem"),
      managedConfig: z.literal(true),
    }).optional(),
  }).parse(parse(await Deno.readTextFile(file)));
  if (native) {
    const binding = await identity();
    if (
      !marker.datastore || uid !== binding.uid ||
      createHash("sha256").update(marker.datastore.path).digest("hex") !== binding.datastore
    ) throw Error("Installation changed");
    return {
      ...binding,
      generation: libraryItemId(binding.installation, "generation:" + binding.generation),
    };
  }
  if (marker.datastore) throw Error("Native datastore requires enrollment");
  return {
    installation: marker.repoId,
    generation: libraryItemId(marker.repoId, "generation:original"),
    uid,
  };
}

export async function confirmBinding(repo: string, native: boolean, expected: Binding) {
  const next = await installedBinding(repo, native);
  if (
    next.installation !== expected.installation || next.generation !== expected.generation ||
    next.uid !== expected.uid || next.datastore !== expected.datastore
  ) throw Error("Reopen after installation change");
  return next;
}
