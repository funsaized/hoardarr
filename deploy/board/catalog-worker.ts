// Isolate source decoding, validation, sorting and checkpoint I/O from HTTP and SSE.
import { QuerySession } from "../../src/query_session.ts";
import { correlated, sampleLoop } from "../../src/owner_trace.ts";
import { catalogEngine, type Job } from "./catalog-engine.ts";
import { type Binding, identity } from "./catalog-state.ts";

export type Start = { path?: string; repo?: string; binding?: Binding };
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
    model = catalogEngine({
      path,
      binding: binding ? () => Promise.resolve(binding) : identity,
      source: new QuerySession(repo),
      publish: (kind) => endpoint.postMessage({ notice: kind }),
    });
    sampleLoop();
    const tick = async () => {
      await model.tick();
      setTimeout(tick, 400);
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
