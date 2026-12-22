import type { Job, Notice } from "./catalog-engine.ts";
import type { Start } from "./catalog-worker.ts";
import { traceId } from "../owner_trace.ts";

export function catalogClient(
  start: Start,
  publish: (kind: Notice) => void,
  signal?: AbortSignal,
  revoke?: () => void,
) {
  let worker: Worker | undefined, counter = 0, restarts = 0;
  const waiting = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const reads = new Map<string, Promise<unknown>>();
  let serial = 0;
  function stop() {
    worker?.terminate();
    worker = undefined;
    for (const { reject, timer } of waiting.values()) {
      clearTimeout(timer);
      reject(Error("Reading worker stopped"));
    }
    waiting.clear();
    reads.clear();
  }
  function launch() {
    if (signal?.aborted) return;
    const next = new Worker(new URL("./catalog-worker.ts", import.meta.url).href, {
      type: "module",
    });
    worker = next;
    next.onmessage = ({ data }) => {
      if (next !== worker) return;
      if (data.revoke) {
        serial++;
        revoke?.();
        return;
      }
      if (data.notice) {
        serial++;
        restarts = 0;
        publish(data.notice);
        return;
      }
      const target = waiting.get(data.id);
      if (!target) return;
      waiting.delete(data.id);
      clearTimeout(target.timer);
      if (data.failed) target.reject(Error("Reading unavailable"));
      else target.resolve(data.value);
    };
    next.onerror = (e) => {
      e.preventDefault();
      if (next !== worker) return;
      stop();
      revoke?.();
      publish("catalog");
      setTimeout(launch, Math.min(30000, 500 * 2 ** Math.min(restarts++, 6)));
    };
    next.postMessage({ start });
  }
  signal?.addEventListener("abort", stop, { once: true });
  launch();
  const request = (job: Job) => {
    if (!worker) return Promise.reject(Error("Catalog worker unavailable"));
    const priority = job.kind === "invalidate";
    if (priority) serial++;
    // This endpoint has a single authenticated owner. Include the
    // whole request, including policy/live revisions, and fence writes.
    const key = priority ? null : serial + "-" + JSON.stringify(job);
    const shared = key && reads.get(key);
    if (shared) return shared;
    if (waiting.size >= (priority ? 68 : 64)) return Promise.reject(Error("Reading queue full"));
    const id = ++counter;
    const result = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(Error("Reading timed out"));
      }, 65000);
      waiting.set(id, { resolve, reject, timer });
      worker!.postMessage({ id, trace: traceId(), job });
    }).finally(() => {
      if (key && reads.get(key) === result) reads.delete(key);
    });
    if (key) reads.set(key, result);
    return result;
  };
  return {
    request,
    invalidate: (reason: Extract<Job, { kind: "invalidate" }>["reason"]) => {
      void request({ kind: "invalidate", reason }).catch(() => {
        // If the worker cannot receive the fence, it cannot serve the old generation.
        if (worker) {
          stop();
          revoke?.();
          launch();
        }
      });
    },
  };
}
