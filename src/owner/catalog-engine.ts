import { windowFor } from "./window.ts";
import type { Query } from "./protocol.ts";
import { reconcile, scope, type Snapshot, type Source, weeklyFor } from "./catalog-model.ts";
import type { Policy } from "../owner_policy.ts";
import { ownerLibrary } from "./catalog-library.ts";
import { type Binding, type Checkpoint, checkpoint, type Historical } from "./catalog-state.ts";
import { mark, span } from "../owner_trace.ts";
import { ownerView, prepareOwnerView } from "./view.ts";
import { indexStats, libraryStats, type measured, type StatsRange } from "./stats.ts";

type View = Parameters<typeof ownerView>;
type Stats = Parameters<typeof libraryStats>;
export type Job =
  | { kind: "window"; query: Query; available: boolean }
  | {
    kind: "owner";
    downloads: unknown;
    rules: View[2];
    weekly?: Policy["weekly"];
    live: View[4];
    input: unknown;
    commands: View[7];
    canOperate?: boolean;
    available: boolean;
  }
  | { kind: "auxiliary"; op: string; input: unknown; offline: boolean }
  | {
    kind: "stats";
    range: StatsRange;
    sample: ReturnType<typeof measured>;
    downloads: Stats[3];
    offline: boolean;
    policyStale: boolean;
    liveStale: boolean;
    end: number;
    page: number;
    summary: boolean;
  }
  | { kind: "subject"; subject: string }
  | { kind: "saving" }
  | { kind: "invalidate"; reason: "write" | "operation" | "conflict" }
  | { kind: "check" };
export type Notice = "catalog" | "briefs" | "arrivals" | "messages";
type Options = {
  renew?: boolean;
  sourceNotices?: boolean;
  source: Source & { close: () => void };
  path?: string;
  binding: () => Promise<Binding>;
  publish: (kind: Notice) => void;
  revoke?: () => void;
};
// Monotonic timestamps are local to this worker. A restored checkpoint
// has no live lease until the worker completes a new inventory.
type Lease = { since?: number; observed: number; verified?: number };
type Installed = Checkpoint & Lease & { library: ReturnType<typeof ownerLibrary> };

const validity = 20000;
const quietInterval = 120;
const untrackedRepair = 5000;
// Continuous complete comparisons dominate idle CPU on large stores. Space
// them by at most one second from observation, with 200 ms hint checks in
// between. Neither the evidence deadline nor the notice path depends on size.
function comparisonPeriod(snapshot: Snapshot) {
  return Math.min(1000, 750 + 50 * Math.floor(snapshot.entries.size / 2048));
}
function remaining({ observed, since, verified }: Lease, at = Date.now()) {
  if (since === undefined || at < (verified ?? observed)) return 0;
  return validity - Math.max(at - observed, performance.now() - since);
}
function expired(lease: Lease, at?: number) {
  return remaining(lease, at) <= 0;
}

// This actor is the only mutation point. Commit serials fence late reads. A
// second pass reuses already decoded resources even after a long rebuild.
export function catalogEngine(
  { source, path, binding, publish, renew, revoke, sourceNotices = false }: Options,
) {
  const statsIndexes = new WeakMap<object, ReturnType<typeof indexStats>>();
  let current: Installed | undefined,
    owner: Binding | undefined,
    disk: ReturnType<typeof checkpoint> | undefined;
  const firstFrame = Promise.withResolvers<void>();
  let prior: Historical | undefined;
  let staged: Snapshot | undefined, pending: Promise<void> | undefined;
  let epoch = 0, confirmed = -1, retryAt = 0, failures = 0;
  let nextHint = 0, checkingHint = false;
  let hint: string | null = null, historical = true, failed = false, shared = false, closed = false;
  // On a local repository the original session can have no write tracker.
  // Its first descending ID is the last row of the same ascending scope.
  // A new head can schedule an inventory early. An unchanged one misses
  // some edits and removals, so keep the existing five-second repair.
  const sampleHead = () =>
    renew && sourceNotices && !!source.inventory && !source.comparable && hint === null &&
    !!source.recent;
  let newest: string | undefined;
  let quietPolls = 0;
  let announced = 0;
  let policy: View[2] = null;
  let saving = false, queued: Checkpoint | undefined;
  let saveBy = 0, saveTimer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  // A hung hint or a slow inventory cannot drive the next periodic tick.
  // Revoke eligibility on time even if the library has no other events.
  function watchExpiry(snapshot: Installed) {
    clearTimeout(expiry);
    expiry = setTimeout(() => {
      if (closed || current !== snapshot || failed) return;
      if (!expired(snapshot)) return watchExpiry(snapshot);
      shared = true;
      publish("catalog");
      void schedule();
    }, Math.max(0, Math.ceil(remaining(snapshot))));
    Deno.unrefTimer(expiry);
  }
  // Only the restart copy is disposable. Keep the first one prompt, then
  // fold a burst into the newest complete snapshot. Bound the delay even
  // if the library never goes quiet.
  function queueSave(state: Checkpoint, initial: boolean) {
    const now = performance.now();
    if (!queued) saveBy = now + (initial ? 250 : 12000);
    queued = state;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void save(), Math.max(0, Math.min(3500, saveBy - now)));
    Deno.unrefTimer(saveTimer);
  }
  async function save() {
    saveTimer = undefined;
    if (saving || !disk || !queued || closed) return;
    saving = true;
    const target = queued;
    queued = undefined;
    try {
      await disk.write(target);
    } catch {
      mark("failure");
    } finally {
      saving = false;
      // The next timer may have fired while the old copy was syncing.
      if (queued && saveTimer === undefined) void save();
    }
  }
  function invalidate() {
    if (current || prior) revoke?.();
    clearTimeout(expiry);
    clearTimeout(saveTimer);
    owner = undefined;
    disk = undefined;
    queued = undefined;
    current = undefined;
    prior = undefined;
    staged = undefined;
    confirmed = -1;
    hint = null;
    checkingHint = false;
    nextHint = 0;
    historical = true;
    source.close();
  }
  async function sameInstallation(starting = false) {
    let next: Binding;
    try {
      next = await binding();
    } catch (error) {
      invalidate();
      throw error;
    }
    if (
      owner && owner.installation === next.installation && owner.uid === next.uid &&
      owner.generation === next.generation && owner.datastore === next.datastore
    ) return true;
    invalidate();
    owner = next;
    source.bind?.(next.datastore);
    if (path) disk = checkpoint(path, next);
    if (disk) {
      if (starting && !closed) source.preload?.();
      const previous = await disk.read(
        starting
          ? async (frame) => {
            if (epoch !== 0 || closed) return;
            prior = frame;
            firstFrame.resolve();
            // Let already queued readers paint before rebuilding the joins.
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          : undefined,
      );
      if (previous) {
        try {
          current = { ...previous, library: ownerLibrary(previous.value.entries) };
        } catch {
          current = undefined;
        }
      }
    }
    return false;
  }
  const ready = sameInstallation(true).catch(() => false).finally(() => {
    prior = undefined;
    firstFrame.resolve();
  });
  // Large 9p batches can spend tens of seconds committing individual
  // resources. After a second change, wait for two quiet intervals
  // before scheduling more work. Always try a real read
  // after a bounded wait, even if a noisy tracker never settles.
  async function settle(token: string, generation: number, moving = true) {
    const end = span("settle");
    let quiet = 0, polls = 0;
    while (polls < 14 && !closed && epoch === generation) {
      await new Promise((resolve) => setTimeout(resolve, quietInterval));
      if (closed || epoch !== generation) break;
      polls++;
      const next = await source.hint();
      if (next === null) break;
      if (next !== token) {
        token = next;
        moving = true;
        quiet = 0;
      } else if (++quiet === (moving ? 2 : 1)) break;
    }
    end?.({ depth: polls });
    if (closed) throw Error("Catalog closed");
  }
  async function refresh(checkOnly: boolean) {
    await ready;
    const same = await sameInstallation();
    if (closed) return;
    if (
      same && checkOnly && current && epoch === confirmed && !failed &&
      !expired(current) && Date.now() - current.observed < 13000
    ) {
      // A local save writes its resource and reports in separate commits.
      // Let the writer trigger the check after those commits. A failed or
      // hung command can defer at most three optional polls. Further inputs
      // cannot extend the deferral, nor can it delay a due or strict check.
      if (performance.now() < nextHint) return;
      nextHint = 0;
      const token = await source.hint();
      if (epoch === confirmed) {
        const age = Date.now() - current.observed;
        // Hints only schedule work. Even a constant or lost hint must
        // eventually be checked against a new transactional inventory.
        const repair = renew && source.comparable
          ? comparisonPeriod(current.value)
          : source.paged
          ? 600
          : token === null
          ? sampleHead() ? untrackedRepair : 1100
          : 13000;
        let changed = token !== hint;
        if (!changed && age >= 0 && age < repair) {
          if (!sampleHead() || !source.recent) return;
          const ids = await source.recent<string>(scope, "id", 1);
          if (closed) return;
          if (ids.length && (typeof ids[0] !== "string" || !ids[0])) {
            throw Error("Invalid Swamp resource ID");
          }
          // Never drop an intervening invalidation, even on an exact head match.
          if (epoch === confirmed && ids[0] === newest) return;
          changed = epoch === confirmed;
        }
        if (changed) {
          checkingHint = true;
          const invalidation = ++epoch;
          revoke?.();
          // A commit releases the wait on the next tick. Neither
          // stability nor a timeout here can renew the snapshot.
          if (renew && source.comparable && token !== null) {
            await settle(token, invalidation, false);
          }
        }
      }
    }
    for (let i = 0; i < 4 && !closed; i++) {
      const retried = !!staged;
      const result = await reconcile(source, staged ?? current?.value, () => epoch, () => {
        if (renew && !checkingHint && confirmed === epoch && !failed) {
          checkingHint = true;
          revoke?.();
        }
      }, renew && current && !historical && source.inventory ? settle : undefined);
      const { generation } = result;
      if (!await sameInstallation()) continue;
      if (generation !== epoch || expired(result)) {
        // Observation begins before the complete inventory. Slow reads and
        // clock changes cannot grant another validity window. Keep matching
        // bodies but require a new inventory, even if the hint is unchanged.
        staged = result.value;
        mark("discard", { generation });
        continue;
      }
      const previous = current;
      const dirty = previous?.value !== result.value;
      const { value, observed } = result;
      const library = dirty ? ownerLibrary(value.entries) : previous.library;
      if (dirty) {
        const indexed = span("index");
        prepareOwnerView(value.source, policy);
        indexed?.({ rows: value.source.rows.length });
      }
      const at = Date.now();
      if (expired(result, at)) {
        staged = value;
        mark("discard", { generation });
        continue;
      }
      // No await between the generation check, validation and publication.
      current = {
        value,
        observed,
        since: result.since,
        verified: at,
        changed: dirty ? observed : previous.changed,
        revision: dirty ? crypto.randomUUID() : previous.revision,
        library,
      };
      quietPolls = dirty || failed || historical ? 0 : quietPolls + 1;
      const announce = dirty || failed || shared || historical || checkingHint ||
        epoch !== confirmed;
      hint = result.hint;
      if (sampleHead()) {
        newest = undefined;
        for (const [descriptor] of value.entries.values()) newest = descriptor[6];
      }
      checkingHint = false;
      confirmed = generation;
      nextHint = 0;
      staged = undefined;
      historical = failed = shared = false;
      watchExpiry(current);
      failures = retryAt = 0;
      mark("publish", { generation, rows: value.entries.size, observed, at });
      // Do not send every successful background comparison to every
      // subscriber. Renew well inside the original 20-second validity.
      if (announce || (renew && (observed < announced || observed - announced >= 9000))) {
        announced = observed;
        const changed = result.changed;
        publish(
          !previous || !dirty || retried
            ? "catalog"
            : [...changed].some((spec) => spec.startsWith("brief"))
            ? "briefs"
            : changed.size === 1 && changed.has("message")
            ? "messages"
            : changed.size && [...changed].every((spec) => spec.startsWith("arrival"))
            ? "arrivals"
            : "catalog",
        );
      }
      if (dirty && disk) queueSave(current, !previous);
      if (renew) source.recycle?.();
      return;
    }
    throw Error("Catalog changed during publication");
  }
  function schedule(checkOnly = false) {
    if (pending) return pending;
    if (closed || Date.now() < retryAt) return Promise.resolve();
    pending = refresh(checkOnly).catch(() => {
      if (closed) return;
      const first = !failed;
      failed = true;
      checkingHint = false;
      retryAt = Date.now() + Math.min(renew ? 800 : 15000, 500 * 2 ** Math.min(5, failures++));
      mark("failure", { depth: failures });
      if (first) publish("catalog");
    }).finally(() => {
      pending = undefined;
      if (!failed && epoch !== confirmed && !closed) void schedule();
    });
    return pending;
  }
  async function read(available: boolean, preview: boolean) {
    await ready;
    const due = !current || historical || failed || checkingHint || epoch !== confirmed ||
      expired(current);
    if (due) {
      const fresh = schedule();
      // A background hint is not a confirmed write. An interactive route
      // may render the prior revision marked stale while we check it.
      // A local write, conflict or operation always cancels this permission.
      if (
        available && current &&
        ((historical && epoch === 0) || epoch === confirmed || (preview && checkingHint))
      ) {
        shared = true;
        mark("available");
      } else {
        await fresh;
        if (confirmed !== epoch && !failed) await schedule();
      }
    } else mark("hit");
    if (!current) throw Error("No complete catalog");
    const { revision, changed, observed } = current;
    const late = expired(current);
    const stale = historical || failed || checkingHint || epoch !== confirmed || late;
    const refreshing = !!pending && (stale || late);
    return { state: current, reading: { revision, changed, observed, stale, refreshing } };
  }
  async function request(job: Job) {
    if (job.kind === "saving") {
      nextHint ||= performance.now() + 1200;
      return;
    }
    if (job.kind === "invalidate") {
      checkingHint = false;
      mark(job.reason, { generation: ++epoch });
      retryAt = 0;
      void schedule();
      return;
    }
    if (job.kind === "check") {
      await schedule();
      return;
    }
    if (job.kind === "window") {
      if (job.available && !current && epoch === 0) {
        await firstFrame.promise;
        if (prior && !closed && epoch === 0) {
          return windowFor(prior.source, job.query, prior, "historical");
        }
      }
      const { state, reading } = await read(job.available, job.available);
      const freshness = historical
        ? "historical"
        : reading.stale || reading.refreshing || expired(state)
        ? "stale"
        : "current";
      if (!job.available && freshness !== "current") throw Error("Unconfirmed snapshot");
      return windowFor(state.value.source, job.query, reading, freshness);
    }
    const latest = job.kind === "owner" && !!job.input && typeof job.input === "object" &&
      "receipt" in job.input && job.input.receipt === "latest";
    const preview = job.kind === "owner" && job.available && !latest;
    if (job.kind === "owner") {
      policy = job.rules;
      // No cached policy, live data, actions or HTTP responses. Recompute
      // this owner view from the validated historical catalog, using
      // the current downloads and clock. Never use it through a write fence.
      if (preview && !job.rules && !current && epoch === 0) {
        await firstFrame.promise;
        if (prior && !closed && epoch === 0) {
          const { source, ...times } = prior;
          const done = span("owner");
          const result = ownerView(
            source,
            job.downloads,
            null,
            { ...times, stale: true, refreshing: true },
            job.live,
            job.input,
            true,
            job.commands,
          );
          done?.({ rows: result.items.length });
          mark("available");
          return result;
        }
      }
    }
    const { state, reading } = await read(preview || job.kind === "stats", preview);
    const data = state.value.source;
    switch (job.kind) {
      case "subject": {
        const subject = job.subject;
        const item = data.rows.find((r) =>
          r.id === subject || ("key" in r && (r.key === subject || r.requestIds?.includes(subject)))
        );
        return item ? String(item.title ?? subject) : undefined;
      }
      case "owner": {
        if ((reading.stale || reading.refreshing) && latest) {
          throw Error("Cannot resolve latest from an unconfirmed reading");
        }
        const done = span("owner");
        const view = ownerView(
          data,
          job.downloads,
          job.rules &&
            {
              ...job.rules,
              remaining: data.remaining,
              ...(job.weekly
                ? { weekly: weeklyFor(state.value, job.rules, job.weekly, new Date()) }
                : {}),
            },
          reading,
          job.live,
          job.input,
          job.canOperate ?? true,
          job.commands,
        );
        done?.({ rows: view.items.length });
        return view;
      }
      case "auxiliary": {
        if (reading.stale || reading.refreshing) throw Error("Unconfirmed catalog");
        return state.library(job.op, job.input, job.offline);
      }
      case "stats": {
        let index = statsIndexes.get(data.rows);
        if (!index) {
          index = indexStats(data.rows, data.receipts);
          statsIndexes.set(data.rows, index);
        }
        const stats = libraryStats(
          job.range,
          { readings: () => job.sample },
          data.rows,
          job.downloads,
          reading.stale || job.policyStale,
          job.liveStale,
          job.end,
          { index, volumeUnavailable: job.offline },
        );
        if (job.summary) {
          const { buckets: _b, active: _a, recent: _r, ...summary } = stats;
          return summary;
        }
        const deliveryPage = Math.min(job.page, Math.max(1, Math.ceil(stats.recent.length / 30)));
        return {
          ...stats,
          deliveryPage,
          activeCount: stats.active.length,
          active: stats.active.slice(0, 30),
          recent: stats.recent.slice((deliveryPage - 1) * 30, deliveryPage * 30),
        };
      }
    }
  }
  return {
    request,
    refresh: () => schedule(),
    tick: () => schedule(true),
    pollDelay: (notified = sourceNotices) => {
      if (failed || !current || historical || epoch !== confirmed) return 400;
      if (renew && source.comparable) {
        const due = current.observed + comparisonPeriod(current.value);
        return Math.max(50, Math.min(200, due - Date.now()));
      }
      if (sampleHead()) {
        // The original query sorts even for one ID. Give a large library
        // more time between probes, always measured from the full reading.
        const delay = Math.min(700, 500 + 30 * Math.floor(current.value.entries.size / 2048));
        return Math.max(50, Math.min(delay, current.observed + untrackedRepair - Date.now()));
      }
      // Keep cheap session hints frequent. Some Swamp filesystems return null even in session mode.
      if (!source.paged && (!notified || hint !== null)) return 400;
      // A notice triggers its own reconciliation. Keep repair relative to the
      // start of observation so slow reads cannot extend the freshness lease.
      if (notified) {
        const period = source.paged ? 12000 : untrackedRepair;
        return Math.max(400, Math.min(period, current.observed + period - Date.now()));
      }
      return Math.min(5000, 400 * 2 ** Math.min(4, quietPolls));
    },
    close() {
      closed = true;
      clearTimeout(expiry);
      clearTimeout(saveTimer);
      queued = undefined;
      source.close();
    },
  };
}
