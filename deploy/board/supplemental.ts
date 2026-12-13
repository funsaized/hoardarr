/** A separate bounded queue for read-only work that must never hold up a commit
 * or an inventory. Entries are scoped to the one private board principal. */
import { QuerySession } from "../../src/query_session.ts";
import { sampleHistory, SampleQuery } from "../../src/owner_snapshot.ts";
import { span } from "../../src/owner_trace.ts";
import { problem } from "../../src/library_contract.ts";
import { identity } from "./catalog-binding.ts";
import { itemFeed } from "./feed.ts";
import type { Start } from "./catalog-worker.ts";

export function supplemental(start: Start, signal?: AbortSignal) {
  const session = new QuerySession(start.repo, 8000);
  const binding = () => start.binding ? Promise.resolve(start.binding) : identity();
  let pending = Promise.resolve(), depth = 0, last = "";
  signal?.addEventListener("abort", () => session.close(), { once: true });
  async function request<T>(run: () => Promise<T>, expected?: string): Promise<T> {
    if (depth >= 16) throw Error("Supplemental queue full");
    const queued = span("queue");
    const before = pending;
    const next = Promise.withResolvers<void>();
    pending = next.promise;
    const at = Date.now();
    depth++;
    try {
      await before;
      queued?.({ depth });
      if (signal?.aborted || Date.now() - at > 8000) throw Error("Expired optional read");
      const owner = await binding(), key = JSON.stringify(owner);
      if (expected && key !== expected) throw Error("Stale history");
      if (last !== key) {
        session.close();
        session.bind(owner.datastore);
        last = key;
      }
      const result = await run();
      if (key !== JSON.stringify(await binding())) throw Error("Stale response");
      return result;
    } finally {
      depth--;
      next.resolve();
    }
  }
  return {
    async images(digests: string[]) {
      const done = span("artwork");
      const result = await request(() =>
        session.query(
          'modelName=="artwork" && specName=="image" && name in ' +
            JSON.stringify(digests.map((d) => "image-" + d)),
          "attributes",
          digests.length + 1,
        )
      );
      done?.({ rows: result.length });
      return result;
    },
    async events(key: string) {
      const owner = JSON.stringify(await binding());
      return await itemFeed(
        key,
        (predicate, select, limit) =>
          request(() => session.recent(predicate, select, limit), owner),
        owner,
      );
    },
    async samples(input: unknown) {
      const parsed = SampleQuery.safeParse(input);
      if (!parsed.success) return problem("invalid", "operations");
      const { subject } = parsed.data;
      const name = "transfer-health-" + (subject.startsWith("m-") ? "movie-" : "episode-") +
        subject.slice(2);
      const rows = await request(() =>
        session.recent(
          'version >= 0 && modelName == "pipeline" && specName == "transferObservation" && name == ' +
            JSON.stringify(name),
          "attributes",
          30,
        )
      );
      return sampleHistory(subject, rows);
    },
  };
}
