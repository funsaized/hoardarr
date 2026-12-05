import { join, resolve } from "node:path";
import { z } from "npm:zod@4.5.1";
import { fileHash } from "../extensions/models/local_destination.ts";
import { syncDirectory } from "../extensions/models/_lib/durable.ts";

/** Swamp owns this format. The snapshot retains its operational records and all historical bytes. */
export async function captureDatastore(path: string, output: string) {
  if (await Deno.realPath(path) !== resolve(path)) throw Error("Unexpected datastore path");
  const objects = join(output, "objects");
  await Deno.mkdir(objects, { mode: 0o700, recursive: true });
  if (await Deno.realPath(objects) !== objects) throw Error("Unexpected object directory");
  const temp = await Deno.makeTempFile({ dir: objects });
  try {
    const result = await new Deno.Command("tar", {
      args: ["--sort=name", "--format=gnu", "--numeric-owner", "-cf", temp, "-C", path, "."],
      stderr: "piped",
    }).output();
    if (!result.success) {
      throw Error(
        "Cannot capture a stable Swamp datastore: " +
          new TextDecoder().decode(result.stderr).slice(0, 300),
      );
    }
    const blob = await fileHash(temp);
    const dest = join(objects, blob);
    const file = await Deno.open(temp, { read: true });
    try {
      await file.sync();
    } finally {
      file.close();
    }
    await Deno.rename(temp, dest);
    await syncDirectory(objects);
    return { blob, format: "swamp-filesystem-tar-v1", bytes: (await Deno.stat(dest)).size };
  } finally {
    await Deno.remove(temp).catch((error) => {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    });
  }
}
export const snapshotStore = z.object({
  type: z.literal("filesystem"),
  path: z.string().min(1),
  managedConfig: z.literal(true),
});

export async function verifyDatastore(
  mode: "import" | "verify",
  directory: string,
  blob: string,
  against = directory,
) {
  if (!/^[a-f0-9]{64}$/.test(blob)) throw Error("Invalid datastore digest");
  const script = new URL("./library_checkpoint.py", import.meta.url);
  const result = await new Deno.Command("python3", {
    args: [
      "-I",
      decodeURIComponent(script.pathname),
      mode,
      join(directory, "objects", blob),
      against,
    ],
    stderr: "piped",
  }).output();
  if (!result.success) {
    throw Error(
      "Datastore " + mode + " failed: " + new TextDecoder().decode(result.stderr).slice(-500),
    );
  }
}
