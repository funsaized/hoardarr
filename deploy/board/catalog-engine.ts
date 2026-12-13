import { reconcile, type Snapshot, type Source, weeklyFor } from "./catalog-model.ts";
import type { Policy } from "../../src/board_policy.ts";
import { boardLibrary } from "./catalog-library.ts";
import { type Binding, type Checkpoint, checkpoint, type Historical } from "./catalog-state.ts";
import { mark, span } from "../../src/owner_trace.ts";
import { ownerView, prepareOwnerView } from "../../src/owner_view.ts";
import { indexStats, libraryStats, type measured, type StatsRange } from "./stats.ts";

type View = Parameters<typeof ownerView>;
type Stats = Parameters<typeof libraryStats>;
export type Job =
  | {
    kind: "owner";
    downloads: unknown;
    rules: View[2];
    weekly?: Policy["weekly"];
    live: View[4];
    input: unknown;
    commands: View[7];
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
  source: Source & { close: () => void };
  path?: string;
  binding: () => Promise<Binding>;
  publish: (kind: Notice) => void;
};
type Installed = Checkpoint & { library: ReturnType<typeof boardLibrary> };

const validity = 20000;
function expired(observed: number) {
  const elapsed = Date.now() - observed;
  return elapsed < 0 || elapsed >= validity;
}

// This actor is the only mutation point. Commit serials fence late reads. A
// second pass reuses already decoded resources even after a long rebuild.
export function catalogEngine({ source, path, binding, publish }: Options) {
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
  let policy: View[2] = null;
  let saving = false, queued: Checkpoint | undefined;
  let saveBy = 0, saveTimer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  // A hung hint or a slow inventory cannot drive the next periodic tick.
  // Revoke eligibility on time even if the library has no other events.
  function watchExpiry(observed: number) {
    clearTimeout(expiry);
    expiry = setTimeout(() => {
      if (closed || current?.observed !== observed || failed) return;
      if (!expired(observed)) return watchExpiry(observed);
      shared = true;
      publish("catalog");
      void schedule();
    }, Math.max(0, observed + validity - Date.now()));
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
          current = { ...previous, library: boardLibrary(previous.value.entries) };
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
  async function refresh(checkOnly: boolean) {
    await ready;
    const same = await sameInstallation();
    if (closed) return;
    if (
      same && checkOnly && current && epoch === confirmed && !failed &&
      !expired(current.observed) && Date.now() - current.observed < 13000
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
        if (token === hint && age >= 0 && age < (token === null ? 1100 : 13000)) return;
        if (token !== hint) {
          checkingHint = true;
          ++epoch;
        }
      }
    }
    for (let i = 0; i < 4 && !closed; i++) {
      const retried = !!staged;
      const result = await reconcile(source, staged ?? current?.value, () => epoch);
      const { generation } = result;
      if (!await sameInstallation()) continue;
      if (generation !== epoch || expired(result.observed)) {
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
      const library = dirty ? boardLibrary(value.entries) : previous.library;
      if (dirty) {
        const indexed = span("index");
        prepareOwnerView(value.source, policy);
        indexed?.({ rows: value.source.rows.length });
      }
      if (expired(observed)) {
        staged = value;
        mark("discard", { generation });
        continue;
      }
      // No await between the generation check, validation and publication.
      current = {
        value,
        observed,
        changed: dirty ? observed : previous.changed,
        revision: dirty ? crypto.randomUUID() : previous.revision,
        library,
      };
      const announce = dirty || failed || shared || historical || epoch !== confirmed;
      hint = result.hint;
      checkingHint = false;
      confirmed = generation;
      nextHint = 0;
      staged = undefined;
      historical = failed = shared = false;
      watchExpiry(observed);
      failures = retryAt = 0;
      mark("publish", { generation, rows: value.entries.size });
      if (announce) {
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
      return;
    }
    throw Error("Catalog changed during publication");
  }
  function schedule(checkOnly = false) {
    if (pending) return pending;
    if (closed || Date.now() < retryAt) return Promise.resolve();
    pending = refresh(checkOnly).catch(() => {
      const first = !failed;
      failed = true;
      checkingHint = false;
      retryAt = Date.now() + Math.min(15000, 500 * 2 ** Math.min(5, failures++));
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
    const due = !current || historical || failed || epoch !== confirmed ||
      expired(current.observed);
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
    const late = expired(observed);
    const stale = historical || failed || epoch !== confirmed || late && !pending;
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
    const latest = job.kind === "owner" && !!job.input && typeof job.input === "object" &&
      "receipt" in job.input && job.input.receipt === "latest";
    const preview = job.kind === "owner" && job.available && !latest;
    if (job.kind === "owner") {
      policy = job.rules;
      // No cached policy, live data, actions or HTTP responses. Recompute
      // this board-only view from the validated historical catalog, using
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
          true,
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
    close() {
      closed = true;
      clearTimeout(expiry);
      clearTimeout(saveTimer);
      queued = undefined;
      source.close();
    },
  };
}
