/** Native presentation can lose a permission between two full settings reads.
 * Check admission, owner and storage again on use. A probe can only restrict
 * the settings snapshot. Every effect still goes through its own writer.
 */
import { readGuestIdentity } from "../../extensions/models/_lib/guest.ts";
import {
  assertAdmission,
  ownershipDirectory,
  readLease,
} from "../../extensions/models/_lib/runtime.ts";
import { assertStorage } from "../../extensions/models/_lib/storage.ts";
import type { Policy } from "../owner_policy.ts";

type Confirmation = Pick<Policy["rules"], "owner" | "admission" | "storage">;

async function observe(repo: string, policy: Policy): Promise<Confirmation> {
  const identity = await readGuestIdentity();
  if (
    !policy.storage || identity.installationId !== policy.storage.installationId ||
    identity.repoRoot !== repo
  ) throw Error("Installation changed");
  // A marker reached through a symlink cannot identify a volume.
  for (const { path } of policy.storage.roots) {
    const marker = path + "/.hoardarr-storage.json";
    if (await Deno.realPath(marker) !== marker) throw Error("Storage identity changed");
  }
  await assertStorage(policy.storage);
  const lease = await readLease((await ownershipDirectory(repo)) + "/lease.json");
  let admission: Confirmation["admission"] = "open";
  try {
    await assertAdmission(repo, true);
  } catch (error) {
    admission = error instanceof Error && error.message.startsWith("Admissions inhibited:")
      ? "paused"
      : "unknown";
  }
  return {
    admission,
    owner: lease ? (lease.kind ?? "media") + " · " + lease.acquiredAt : null,
    storage: policy.rules.storage,
  };
}

export function guard(
  repo: string,
  probe = observe,
  now = Date.now,
  monotonic = () => performance.now(),
) {
  const pending = new WeakMap<Policy, Promise<Policy>>();
  return (policy: Policy) => {
    if (policy.rules.stale) return Promise.resolve(policy);
    const active = pending.get(policy);
    if (active) return active;
    const check = async (): Promise<Policy> => {
      const start = now(), begin = monotonic();
      const rules = policy.rules;
      try {
        const next = await probe(repo, policy);
        const age = now() - start, elapsed = monotonic() - begin;
        if (age < 0 || elapsed < 0 || age >= 2500 || elapsed >= 2500) {
          throw Error("Observation expired");
        }
        return {
          ...policy,
          rules: {
            ...rules,
            owner: next.owner,
            admission: rules.admission === "open" ? next.admission : rules.admission,
            storage: next.storage === "unconfirmed" ? next.storage : rules.storage,
          },
        };
      } catch {
        return {
          rules: {
            ...rules,
            owner: null,
            admission: "unknown",
            storage: "unconfirmed",
            stale: true,
            nativeReady: false,
            remaining: null,
            weekly: undefined,
          },
        };
      }
    };
    const work = check().finally(() => pending.delete(policy));
    pending.set(policy, work);
    return work;
  };
}
