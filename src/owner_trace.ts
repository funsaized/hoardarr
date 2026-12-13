/** Optional aggregate timings. Never accept a route, key, predicate, frame or error as a label. */
import { AsyncLocalStorage } from "node:async_hooks";

type Stage =
  | "http"
  | "owner"
  | "serialize"
  | "queue"
  | "shared"
  | "socket"
  | "activation"
  | "standby"
  | "commit"
  | "cli"
  | "launch"
  | "page"
  | "decode"
  | "join"
  | "validate"
  | "compare"
  | "notice"
  | "catalog"
  | "policy"
  | "live"
  | "miss"
  | "hit"
  | "available"
  | "discard"
  | "write"
  | "conflict"
  | "operation"
  | "transfer"
  | "reconcile"
  | "loop"
  | "failure"
  | "inventory"
  | "target"
  | "publish"
  | "restore"
  | "save"
  | "refresh"
  | "index"
  | "history"
  | "brief"
  | "artwork"
  | "stats"
  | "agent"
  | "startup"
  | "deadline";
interface Counts {
  rows?: number;
  bytes?: number;
  children?: number;
  depth?: number;
  generation?: number;
  status?: number;
  delay?: number;
  clients?: number;
  committed?: number;
  created?: number;
}
const flag = "HOARDARR_OWNER_TRACE";
export const tracing =
  Deno.permissions.querySync({ name: "env", variable: flag }).state === "granted" &&
  Deno.env.get(flag) === "1";
const current = tracing ? new AsyncLocalStorage<string>() : null;
export function traceId() {
  return current?.getStore();
}
export function correlated<T>(id: string, run: () => T) {
  return current ? current.run(id, run) : run();
}
export function mark(stage: Stage, counts?: Counts, start = performance.now()) {
  if (!tracing) return;
  const end = performance.now();
  console.error(JSON.stringify({
    perf: 1,
    id: traceId(),
    stage,
    at: Date.now(),
    ms: Math.max(0, end - start),
    ...counts,
  }));
}
export function span(stage: Stage) {
  if (!tracing) return;
  const start = performance.now();
  return (counts?: Counts) => mark(stage, counts, start);
}
export function sampleLoop(signal?: AbortSignal) {
  if (!tracing) return;
  let last = performance.now(), max = 0, ticks = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    max = Math.max(max, now - last - 50);
    last = now;
    if (++ticks === 20) {
      mark("loop", { delay: max, bytes: Deno.memoryUsage().rss });
      ticks = max = 0;
    }
  }, 50);
  Deno.unrefTimer(timer);
  signal?.addEventListener("abort", () => clearInterval(timer), { once: true });
}

// Only the private board-to-CLI channel carries this envelope. The public frame stays strict.
export function traceEnvelope(frame: unknown) {
  const id = traceId();
  if (!id) return frame;
  const value = { trace: id, frame };
  return new TextEncoder().encode(JSON.stringify(value)).length < 32768 ? value : frame;
}
export async function traceCommand<T>(
  raw: unknown,
  run: (frame: unknown) => Promise<T>,
  activation = performance.now(),
) {
  if (
    !tracing || !raw || typeof raw !== "object" || !("trace" in raw) || !("frame" in raw) ||
    Object.keys(raw).length !== 2 || typeof raw.trace !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(raw.trace)
  ) return await run(raw);
  return await correlated(raw.trace, async () => {
    mark("activation", { delay: activation });
    const end = span("cli");
    try {
      return await run(raw.frame);
    } finally {
      end?.();
    }
  });
}
