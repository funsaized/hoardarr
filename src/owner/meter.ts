/** The enrolled command host is the only process that can checkpoint the meter.
 * The read socket, shadow service and disposable profiles never request a save.
 */
import { TransferMeter } from "./stats.ts";
import { assertAdmission, ownershipDirectory } from "../../extensions/models/_lib/runtime.ts";

type Save = () => Promise<void>;

// Maintenance changes admission under this same guard. Take a shared
// lock on the existing file. Never create an ownership directory or
// grant the command host write access to the guard or admission file.
export async function checkpointMeter(repo: string, save: Save) {
  const path = (await ownershipDirectory(repo)) + "/lease.guard";
  const info = await Deno.lstat(path);
  if (!info.isFile || info.nlink !== 1 || await Deno.realPath(path) !== path) {
    throw Error("Untrusted ownership guard");
  }
  using guard = await Deno.open(path, { read: true });
  if (!await guard.tryLock(false)) throw Error("Admission check busy");
  const active = await guard.stat();
  if (active.dev !== info.dev || active.ino !== info.ino || active.nlink !== 1) {
    throw Error("Ownership guard changed");
  }
  await assertAdmission(repo, true);
  await save();
}

export async function transferHistory(file?: string, authorize?: (save: Save) => Promise<void>) {
  let meter = new TransferMeter(file), damaged = false, failed = false;
  try {
    await meter.restore();
  } catch {
    // Keep every byte for recovery. Report current-session samples separately.
    meter = new TransferMeter();
    damaged = true;
  }
  let pending: Promise<void> | undefined;
  const flush = () => {
    if (!file || !authorize || damaged || !meter.dirty) return Promise.resolve();
    return pending ??= (async () => {
      await authorize(() => meter.save());
      failed = false;
    })().catch(() => {
      failed = true;
      console.error(
        "Transfer history not saved. Check admission, storage and the previous checkpoint.",
      );
    }).finally(() => pending = undefined);
  };
  return {
    meter,
    get available() {
      return !damaged && !failed;
    },
    flush,
    async close() {
      await pending;
      await flush();
    },
  };
}
