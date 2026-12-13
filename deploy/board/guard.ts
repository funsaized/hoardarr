// Read-only negative checks while the socket renews the complete mount and
// settings authority. Never turn a failed socket check into an approval.
import { readGuestIdentity } from "../../extensions/models/_lib/guest.ts";
import {
  assertAdmission,
  ownershipDirectory,
  readLease,
} from "../../extensions/models/_lib/runtime.ts";
import type { Policy } from "../../src/board_policy.ts";
import { mark } from "../../src/owner_trace.ts";

type Guard = Pick<Policy["rules"], "owner" | "admission" | "storage">;
const unknown: Guard = { owner: null, admission: "unknown", storage: "unconfirmed" };
async function probe(policy: Policy): Promise<Guard> {
  const { repoRoot, installationId } = await readGuestIdentity();
  const directory = await ownershipDirectory(repoRoot);
  const lease = await readLease(directory + "/lease.json");
  let admission: Guard["admission"] = "open";
  try {
    await assertAdmission(repoRoot, true);
  } catch (error) {
    admission = error instanceof Error && error.message.startsWith("Admissions inhibited:")
      ? "paused"
      : "unknown";
  }
  if (policy.storage) {
    if (policy.storage.installationId !== installationId) return unknown;
    await Promise.all(policy.storage.roots.map(async ({ path, storageId }) => {
      const marker = path + "/.hoardarr-storage.json";
      if (await Deno.realPath(marker) !== marker) throw Error("Storage path changed");
      const identity = JSON.parse(await Deno.readTextFile(marker));
      if (identity.storageId !== storageId || identity.installationId !== installationId) {
        throw Error("Storage identity changed");
      }
    }));
  }
  return {
    admission,
    owner: lease ? (lease.kind ?? "media") + " · " + lease.acquiredAt : null,
    storage: policy.rules.storage,
  };
}
export function boardGuard(change: () => void, renew: () => void, load = probe) {
  let current: Guard = unknown, last = 0, active: Promise<void> | undefined;
  function set(next: Guard) {
    const prior = current;
    current = next;
    if (
      prior.admission !== current.admission || prior.owner !== current.owner ||
      prior.storage !== current.storage
    ) {
      if (
        (prior.storage === "unconfirmed" || prior.admission !== "open") && last &&
        next.admission === "open"
      ) renew();
      change();
    }
  }
  function observe(policy: Policy) {
    if (active) {
      if (last && Date.now() - last >= 2500) set(unknown);
      return active;
    }
    const began = Date.now();
    active = load(policy).then(
      (next) => {
        set(Date.now() - began >= 2500 ? unknown : next);
        last = began;
      },
      () => {
        mark("failure");
        set(unknown);
        last = began;
      },
    ).finally(() => active = undefined);
    return active;
  }
  function apply(rules: Policy["rules"]) {
    const guard = Date.now() - last >= 2500 ? unknown : current;
    return {
      ...rules,
      owner: guard.owner,
      admission: rules.admission === "open" ? guard.admission : rules.admission,
      storage: guard.storage === "unconfirmed" ? guard.storage : rules.storage,
    };
  }
  return { observe, apply };
}
