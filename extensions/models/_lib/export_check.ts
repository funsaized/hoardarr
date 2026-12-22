/** The offline broker can only review the fixture's separate export tree. */
import { join } from "node:path";
import { checkedPath, fileHash, fileIdentity, sameIdentity } from "../local_destination.ts";
import { canonicalDirectory } from "./storage.ts";
import { fixtureBinding } from "./terminal_command.ts";

export async function fixtureVolume(repo: string) {
  await fixtureBinding(repo);
  const root = repo + "/payload/library";
  await canonicalDirectory(root);
  const s = await Deno.stat(root);
  const identity = s.dev + ":" + s.ino;
  if (!s.ino || identity !== await Deno.readTextFile(repo + "/../library-volume")) {
    throw Error("Storage offline");
  }
  return identity;
}
export async function checkExport(
  repo: string,
  path: string,
  bytes: number,
  sha: string,
  signal: AbortSignal,
) {
  await fixtureVolume(repo);
  const library = repo + "/payload/library", out = repo.slice(0, -8) + "/export";
  await canonicalDirectory(out);
  if (!path.startsWith(library + "/")) throw Error("Outside library");
  const copy = await checkedPath(out, join(out, path.slice(library.length + 1)));
  const before = await fileIdentity(copy);
  if (
    before.bytes !== bytes || (await Deno.lstat(copy)).nlink !== 1 ||
    await fileHash(copy, signal) !== sha ||
    !sameIdentity(before, await fileIdentity(copy))
  ) throw Error("Independent export changed");
  return before;
}
