/** Integration of the board, worker and real read-only Swamp CLI on a separate local demo. */
import { strict as assert } from "node:assert";
import { boardHandler, catalog } from "../../deploy/board/service.ts";
import { ChatStreams } from "../../src/chat_stream.ts";
import { boardSocketCall } from "../../src/library_api.ts";
import { readConfig } from "../../src/config.ts";
import { briefId, progress, session, transferId } from "./seed.ts";
const [repo, folder, mode] = Deno.args;
const config = await readConfig(repo + "/hoardarr.yaml");
assert(
  config.profile === "demo" && !config.guest &&
    Object.values(config.providers).every((p) => ["local", "fixture"].includes(p)),
);
const origin = "http://127.0.0.1:9184";
const path = folder + "/worker-state";
const controller = new AbortController();
const start = performance.now();
const handler = await boardHandler({
  signal: controller.signal,
  origin,
  chats: new ChatStreams(),
  stream: () => new Response(),
  command: () => Promise.reject(),
  model: { repo, path, binding: { installation: session, generation: repo, uid: Deno.uid()! } },
  catalog: () => catalog(repo),
  downloads: () =>
    Promise.resolve(
      progress.map((n, i) => ({
        id: transferId(i + 1),
        title: "North Quay",
        progress: n,
        bytes: n * 1e7,
        total: 1e9,
        state: n === 100 ? "seeding" : "downloading",
        seed: n === 100,
      })),
    ),
  library: (frame) => boardSocketCall(repo, config, frame),
});
const read = async (op = "owner.read", input: object = {}, early = false) => {
  const a = performance.now();
  const r = await handler(
    new Request(origin + "/api/library", {
      method: "POST",
      headers: { Host: "127.0.0.1:9184", Origin: origin, Prefer: early ? "wait=0" : "" },
      body: JSON.stringify({ version: 1, op, input }),
    }),
  );
  const result = await r.json();
  const elapsed = performance.now() - a;
  console.log(JSON.stringify({
    op,
    status: r.status,
    elapsed,
    at: performance.now() - start,
    summary: result?.summary,
    stale: result?.catalog?.stale,
    refreshing: result?.catalog?.refreshing,
    enabled: result?.detail?.work.actions.filter((a: { disabled?: string }) => !a.disabled).length,
  }));
  assert(r.ok);
  return result;
};
try {
  if (mode === "restore") assert((await read("owner.read", {}, true)).catalog.stale);
  const first = await read();
  assert(!first.catalog.stale && first.rules && !first.rules.stale);
  await read("owner.read", { item: "m-1", receipt: "latest" });
  await read("briefs.get", { id: briefId });
  await read("messages.list");
  await read("files.get", { subject: "m-1" });
  if (mode === "ack") {
    const [{ manifest, verifiedAt }] = await read("files.get", { subject: "m-2" });
    const opened = { receipts: [{ subject: "m-2", manifest, verifiedAt }] };
    const saved = await read("arrivals.ack", opened);
    assert(saved.seen.includes("m-2@" + verifiedAt));
    const now = await read("owner.read", { item: "m-2", receipt: verifiedAt });
    assert(!now.detail.selectedReceipt.unread);
    assert.deepEqual(await read("arrivals.ack", opened), saved);
  }
  if (mode === "write") {
    const key = crypto.randomUUID();
    const command = { key, text: "A note for tomorrow " + key };
    const saved = await read("messages.put", command);
    const current = await read();
    assert.notEqual(current.catalog.revision, first.catalog.revision);
    assert((await read("messages.list")).some((m: { id: string }) => m.id === saved.id));
    assert.equal((await read("messages.put", command)).id, saved.id);
  }
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert((await Deno.stat(path)).size > 0);
} finally {
  controller.abort();
}
