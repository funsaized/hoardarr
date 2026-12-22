import type { Policy } from "../owner_policy.ts";

// A display reading never authorizes a command. Coalesce simultaneous reads,
// including a slow refresh. Neither waiting for the writer nor setting the
// clock back can extend the lifetime of a successful observation.
export function settings(
  read: () => Promise<Policy>,
  wall = Date.now,
  monotonic = () => performance.now(),
) {
  type Start = { wall: number; monotonic: number };
  let revision = 0;
  let pending: Promise<Policy> | undefined;
  let last: { start: Start; value: Policy } | undefined;
  let failed: Start | undefined;
  const start = () => ({ wall: wall(), monotonic: monotonic() });

  function recent(when: Start, limit: number) {
    const a = wall() - when.wall, b = monotonic() - when.monotonic;
    return a >= 0 && a < limit && b >= 0 && b < limit;
  }

  function fallback(): Policy {
    if (!last) throw Error("Settings unavailable");
    // Retain the date and descriptive limits. Do not infer ownership,
    // available space, or even possession of a local copy from old data.
    return {
      rules: {
        ...last.value.rules,
        stale: true,
        refreshing: false,
        owner: null,
        admission: "unknown",
        storage: "unconfirmed",
        remaining: null,
        nativeReady: false,
        weekly: undefined,
      },
    };
  }

  function current(value: Policy) {
    return last?.value === value && !failed && recent(last.start, 7000);
  }

  async function refresh(id: number) {
    const began = start();
    try {
      const value = await read();
      if (id !== revision) throw Error("Settings changed");
      const checked = Date.parse(value.rules.checkedAt ?? "");
      if (
        value.rules.stale || !Number.isFinite(checked) || checked < began.wall ||
        checked > wall() || !recent(began, 7000)
      ) throw Error("Settings expired");
      failed = undefined;
      last = { value, start: began };
      return value;
    } catch {
      if (id !== revision) throw Error("Settings changed");
      failed = start();
      return fallback();
    }
  }

  async function get() {
    if (pending) return await pending;
    if (last && current(last.value)) return last.value;
    if (failed && recent(failed, 1000)) return fallback();
    const id = revision;
    pending = refresh(id).finally(() => {
      if (id === revision) pending = undefined;
    });
    return await pending;
  }

  function invalidate() {
    revision++;
    last = undefined;
    failed = undefined;
    pending = undefined;
  }

  return { get, current, invalidate };
}
