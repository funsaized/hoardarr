/** Identify the superseded files owned by known installation packages.
 * Run under the configuration lease. Hold on unrecognized or linked entries.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileHash } from "../extensions/models/local_destination.ts";

const legacy = new Map([
  [
    "deploy/devvm/hoardarr-board-tunnel@.service",
    "2ba172b19292c9ac34ff88eb12607a0743ab2cbc196ef6fd05e15287c3abd750",
  ],
  ["src/board_policy.ts", "f51a67ecd394f322db9217105a8ff81db685e066129fb3116f22f093dc945763"],
  ["src/board_reading.ts", "4f97625d82a23997505e19a53a33ba4976d8d170f901ac4d4b0235690703b9c9"],
]);
const known = new Set([
  "14a1cff63729b0c8255c6118a5352d478e343d76144167b4655b589ce513d6ed", // Astra
  "d2597c00eda11cd73682dfbc98e6d0e3de453cbeeaebee4fabf4f73420132d5e", // milestone 6
  "0daa714296db317097ff86c6dc40826d87f1b146290902fbb03aecb53f3e25a7", // milestone 7
]);

function hold(name: string): never {
  throw new Error(
    "Unrecognized application file or link. Preserve it and check the installation before retrying. Path " +
      name,
  );
}

export async function existingEntry(path: string, directory: boolean) {
  let stat;
  try {
    stat = await Deno.lstat(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
  if (directory ? !stat.isDirectory : !stat.isFile || stat.nlink !== 1) hold(path);
  return true;
}

export async function supersededFiles(repo: string) {
  const files: string[] = [];
  const directories: string[] = [];
  for (const path of ["src", "deploy", "deploy/devvm"]) {
    await existingEntry(join(repo, path), true);
  }
  for (const [name, expected] of legacy) {
    const path = join(repo, name);
    if (!await existingEntry(path, false)) continue;
    if (await fileHash(path) !== expected) hold(name);
    files.push(path);
  }
  const root = join(repo, "deploy", "board");
  if (await existingEntry(root, true)) {
    const rows: string[] = [];
    async function inspect(parent: string) {
      for await (const entry of Deno.readDir(join(root, parent))) {
        const name = join(parent, entry.name);
        const path = join(root, name);
        if (entry.isDirectory && (name === "stock" || name === "stock/fonts")) {
          await inspect(name);
        } else {
          if (!entry.isFile || !await existingEntry(path, false)) hold(path);
          rows.push(name + "\0" + await fileHash(path) + "\n");
          files.push(path);
        }
      }
      directories.push(join(root, parent));
    }
    await inspect("");
    const hash = createHash("sha256").update(rows.sort().join("")).digest("hex");
    if (rows.length !== 42 || !known.has(hash)) hold(root);
  }
  return [...files.sort(), ...directories];
}
