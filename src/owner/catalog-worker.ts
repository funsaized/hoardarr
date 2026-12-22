// Isolate source decoding, validation, sorting and checkpoint I/O from terminal I/O.
import { pagedSource } from "./paged-source.ts";
import { QuerySession } from "../query_session.ts";
import { correlated, mark, sampleLoop } from "../owner_trace.ts";
import { catalogEngine, type Job } from "./catalog-engine.ts";
import { type Binding, identity } from "./catalog-state.ts";

export type Start = {
  reader?: "paged" | "session";
  // A trusted launcher can use a pinned query-only companion independently
  // of the official Swamp selected for the rest of the installation.
  sessionExecutable?: string;
  // The embedding process delivers commit notices via catalogClient.invalidate.
  // Periodic checks still repair missing notices and renew the reading.
  sourceNotices?: boolean;
  renew?: boolean;
  path?: string;
  repo?: string;
  binding?: Binding;
  installed?: { native: boolean };
};
type Input = { id: number; trace?: string; job: Job } | { start: Start };
const endpoint = globalThis as unknown as {
  postMessage: (value: unknown) => void;
  onmessage: (event: MessageEvent<Input>) => void;
};
let model: ReturnType<typeof catalogEngine>;
endpoint.onmessage = ({ data }) => {
  if ("start" in data) {
    const { path, repo, binding } = data.start;
    if (model) throw Error("Catalog already open");
    mark("worker");
    const paged = data.start.reader === "paged";
    if (paged && (!repo || !binding || binding.datastore || data.start.sessionExecutable)) {
      throw Error("Expected an explicit demo repository");
    }
    const installed = data.start.installed;
    const verify = installed && repo && binding ? import("./installed-binding.ts") : null;
    model = catalogEngine({
      path,
      renew: data.start.renew,
      sourceNotices: data.start.sourceNotices,
      binding: verify && installed && repo && binding
        ? async () => (await verify).confirmBinding(repo, installed.native, binding)
        : binding
        ? () => Promise.resolve(binding)
        : identity,
      source: paged
        ? pagedSource(repo!)
        : new QuerySession(repo, 60000, data.start.sessionExecutable),
      revoke: () => endpoint.postMessage({ revoke: true }),
      publish: (kind) => endpoint.postMessage({ notice: kind }),
    });
    sampleLoop();
    // Unhinted processes can be expensive. Poll quickly after a change,
    // back off on repeated identical reads and avoid overlapping polls.
    const tick = async () => {
      await model.tick();
      setTimeout(tick, model.pollDelay());
    };
    void tick();
    return;
  }
  const { id, trace, job } = data;
  const run = () => model.request(job);
  const task = trace ? correlated(trace, run) : run();
  void task.then(
    (value) => endpoint.postMessage({ id, value }),
    () => endpoint.postMessage({ id, failed: true }),
  );
};
