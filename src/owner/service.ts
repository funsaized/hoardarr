import { catalogClient } from "./catalog-client.ts";
import { mark, span } from "../owner_trace.ts";
import type { Start } from "./catalog-worker.ts";
import {
  encode,
  nextSamples,
  type Reply,
  type Request,
  requests,
  Sample,
  Window,
} from "./protocol.ts";

type Read = Extract<Request, { op: "read" }>;
type Slot = { read: Read; previous?: Window; running?: boolean; dirty?: boolean };
type Change = "catalog" | "invalidated" | "live";
export async function serve(
  root: string,
  start: Start & { binding: { installation: string; generation: string; uid: number } },
  ownerCommands?: boolean,
  ownerAsk?: boolean,
) {
  const directory = await Deno.lstat(root);
  if (
    !directory.isDirectory || directory.uid !== Deno.uid() || directory.mode === null ||
    (directory.mode & 0o777) !== 0o700 ||
    await Deno.realPath(root) !== root || start.binding.uid !== directory.uid
  ) throw Error("Expected a private owner directory");
  const path = root + "/read.sock";
  // An exclusive lock protects an active listener from a second launch, even after a crash.
  const lock = await Deno.open(root + "/listener.lock", { create: true, write: true, mode: 0o600 });
  if (!lock.tryLock(true)) {
    lock.close();
    throw Error("Already running");
  }
  try {
    const old = await Deno.lstat(path);
    if (!old.isSocket || old.uid !== Deno.uid()) throw Error("Unexpected socket path");
    await Deno.remove(path);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
  const listener = Deno.listen({ transport: "unix", path });
  await Deno.chmod(path, 0o600);
  const boot = crypto.randomUUID(), controller = new AbortController();
  mark("startup");
  const peers = new Set<ReturnType<typeof peer>>();
  let seq = 0;
  const ring: { seq: number; kind: Change }[] = [];
  let samples: Sample[] = [];
  function publish(kind: Change) {
    if (kind === "invalidated") mark("revoke");
    ring.push({ seq: ++seq, kind });
    if (ring.length > 512) ring.shift();
    for (const client of peers) client.notify(kind);
  }
  const worker = catalogClient(
    { ...start, renew: true },
    () => publish("catalog"),
    controller.signal,
    () => publish("invalidated"),
  );
  function peer(conn: Deno.UnixConn) {
    let closed = false, subscribed = false, writing = false, ack = seq, sent = seq;
    const slots = new Map<string, Slot>(), queue: Uint8Array[] = [];
    const handshake = setTimeout(close, 5000);
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(handshake);
      slots.clear();
      queue.length = 0;
      peers.delete(client);
      try {
        conn.close();
      } catch { /* EOF */ }
    }
    async function drain() {
      writing = true;
      try {
        while (queue.length) {
          const bytes = queue[0];
          const flushed = span("socket");
          for (let n = 0; n < bytes.length;) n += await conn.write(bytes.subarray(n));
          flushed?.({ bytes: bytes.length });
          queue.shift();
        }
      } catch {
        close();
      } finally {
        writing = false;
      }
    }
    function send(frame: Reply) {
      if (closed) return;
      if (queue.length >= 64 || seq - ack > 64) {
        mark("overflow", { depth: Math.max(queue.length, seq - ack), clients: peers.size });
        return close();
      }
      sent = seq;
      const encoded = span("serialize");
      const bytes = encode(frame);
      encoded?.({ bytes: bytes.length });
      queue.push(bytes);
      if (!writing) void drain();
    }
    const stamp = () => ({ v: 2 as const, boot, throughSeq: seq });
    async function refresh(slot: Slot) {
      if (slot.running) {
        slot.dirty = true;
        return;
      }
      slot.running = true;
      const { queryId, query, consistency } = slot.read;
      const active = () => slots.get(queryId) === slot;
      try {
        const response = await worker.request({
          kind: "window",
          query,
          available: consistency === "available",
        });
        // Never stamp a superseded page with a newer catalog watermark.
        // A live-only notice can be folded into the outstanding page.
        if (!active() || slot.dirty) return;
        const value = Window.parse(response);
        const observed = Date.parse(value.observedAt);
        const at = Date.now(), age = at - observed;
        if (age < 0 || age >= 20000) {
          if (consistency === "strict") throw Error("Reading expired in transit");
          if (value.freshness === "current") value.freshness = "stale";
        }
        const old = slot.previous;
        if (
          old && old.revision === value.revision && old.observedAt === value.observedAt &&
          old.freshness === value.freshness
        ) return;
        // Keep the proof of a current reply separate from socket timing.
        // No query text, identities, payloads or credentials enter the trace.
        if (value.freshness === "current") mark("evidence", { observed, generation: seq, at });
        if (old) {
          const { items, previous, next, ...meta } = value;
          const all = [...previous, ...items, ...next];
          const before = new Map(
            [...old.previous, ...old.items, ...old.next].map((r) => [r.id, JSON.stringify(r)]),
          );
          send({
            ...stamp(),
            kind: "delta",
            queryId,
            base: old.revision,
            ...meta,
            order: all.map((r) => r.id),
            items: all.filter((r) => before.get(r.id) !== JSON.stringify(r)),
          });
        } else send({ ...stamp(), kind: "page", queryId, ...value, samples });
        slot.previous = value;
      } catch {
        if (active() && !slot.dirty) {
          // Invalidate the delta base so even an identical successful retry
          // clears the subscriber's unavailable state.
          slot.previous = undefined;
          send({ ...stamp(), kind: "unavailable", queryId });
        }
      } finally {
        slot.running = false;
        if (active() && slot.dirty) {
          slot.dirty = false;
          void refresh(slot);
        }
      }
    }
    async function receive() {
      try {
        for await (const req of requests(conn.readable)) {
          if (req.op === "subscribe" && !subscribed) {
            clearTimeout(handshake);
            subscribed = true;
            mark("subscribe", { clients: peers.size });
            ack = seq;
            const cursor = req.resume;
            const reset = !cursor || cursor.boot !== boot || cursor.seq > seq ||
              cursor.seq < (ring[0]?.seq ?? 1) - 1;
            send({
              ...stamp(),
              kind: "ready",
              reader: start.reader ?? "session",
              ownerCommands,
              ownerAsk,
              installation: start.binding.installation,
              generation: start.binding.generation,
              reset,
            });
          } else if (!subscribed) break;
          else if (req.op === "read") {
            if (slots.has(req.queryId) || slots.size >= 2) break;
            const slot = { read: req };
            slots.set(req.queryId, slot);
            void refresh(slot);
          } else if (req.op === "cancel") slots.delete(req.queryId);
          else if (req.op === "ack" && req.boot === boot && req.seq >= ack && req.seq <= sent) {
            ack = req.seq;
          } else break;
        }
      } catch {
        /* Invalid frames are never echoed. */
      } finally {
        close();
      }
    }
    const client = {
      close,
      receive,
      heartbeat() {
        if (subscribed) send({ ...stamp(), kind: "heartbeat" });
      },
      notify(kind: Change) {
        if (!subscribed) return;
        if (kind === "live") send({ ...stamp(), kind, samples });
        else if (kind === "invalidated") {
          // Retire in-flight replies immediately. The worker announces the
          // replacement (or failure) after reconciling the new generation.
          for (const slot of slots.values()) {
            if (slot.running) slot.dirty = true;
            if (slot.previous) slot.previous.freshness = "stale";
          }
          send({ ...stamp(), kind: "catalog", invalidated: true });
        } else {
          // Account for this sequence even when live samples race a slow page.
          send({ ...stamp(), kind: "catalog" });
          for (const slot of slots.values()) void refresh(slot);
        }
      },
    };
    return client;
  }
  const beat = setInterval(() => {
    for (const p of peers) p.heartbeat();
  }, 15000);
  const done = (async () => {
    for await (const conn of listener) {
      if (peers.size >= 32) {
        conn.close();
        continue;
      }
      const p = peer(conn);
      peers.add(p);
      void p.receive();
    }
  })();
  let noticeQueued = false;
  return {
    done,
    // Trusted in-process projections. The read socket keeps its narrow protocol.
    project: worker.request,
    // Trusted source adapter only. Never expose invalidation on the read socket.
    // A notice carries no rows or revision and can only revoke a prior reading.
    catalogChanged() {
      if (!start.sourceNotices || noticeQueued || controller.signal.aborted) return;
      noticeQueued = true;
      queueMicrotask(() => {
        noticeQueued = false;
        if (controller.signal.aborted) return;
        mark("notice", { clients: peers.size });
        worker.invalidate("write");
        publish("invalidated");
      });
    },
    observe(values: Sample[]) {
      const updated = nextSamples(samples, values);
      if (samples === updated) return;
      samples = updated;
      mark("transfer", { rows: samples.length, clients: peers.size });
      publish("live");
    },
    close() {
      if (controller.signal.aborted) return;
      clearInterval(beat);
      for (const p of peers) p.close();
      controller.abort();
      listener.close();
      lock.close();
    },
  };
}
