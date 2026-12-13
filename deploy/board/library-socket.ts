import { mark, span } from "../../src/owner_trace.ts";
import { sendFrame } from "../../extensions/models/_lib/socket.ts";

/** Keep a ready connection for each of the two permitted foreground commands.
 * The accepting process reads no configuration, takes no operator lock
 * and runs no command until it receives a complete frame.
 * Never reconnect and replay after sending any portion of a command. */
export function boardTransport(path: string, now = () => performance.now()) {
  const standby = new Map<Deno.UnixConn, Promise<Uint8Array | undefined>>();
  let enabled = false, opening = false, active = 0, next = 0, second = 0, quietAfter = 0;
  let replaceAfter = 0;
  function close(socket: Deno.UnixConn) {
    standby.delete(socket);
    try {
      socket.close();
    } catch { /* closed by the service */ }
  }
  async function prepare() {
    enabled = true;
    if (opening || active || now() < next) return;
    // A long-idle process can fault its working set back in on the first
    // command. Replace at most one unused connection per minute. Keep its
    // peer ready and the old socket usable until the new connect succeeds.
    const oldest = standby.size === 2 ? standby.keys().next().value : undefined;
    if (oldest && now() < replaceAfter) return;
    // Stagger startup, but refill a consumed slot once the command has
    // finished. The longer grace period is only for optional policy reads.
    if (standby.size && now() < second) return;
    opening = true;
    try {
      const socket = await Deno.connect({ transport: "unix", path });
      if (!enabled || active) return close(socket);
      // A send may have claimed the connection while connect was pending.
      // Only an unused socket can be retired. EOF carries no command.
      if (oldest && standby.has(oldest)) close(oldest);
      const head = new Uint8Array(1024);
      const first = socket.read(head).catch(() => null).then((count) => {
        if (standby.has(socket)) {
          next = now() + 15000;
          close(socket);
        }
        return count ? head.subarray(0, count) : undefined;
      });
      standby.set(socket, first);
      second = now() + (standby.size === 1 ? 2500 : 1000);
      replaceAfter = now() + 60000;
      mark("standby");
    } catch {
      next = now() + 15000;
    } finally {
      opening = false;
    }
  }
  async function send(value: unknown, background = false) {
    active++;
    // Regular policy renewals run with no viewers. Give them their own
    // connection unless doing so would exceed systemd's four slots.
    if (!background) quietAfter = now() + 4000;
    const ready = background && active + standby.size <= 4
      ? undefined
      : standby.entries().next().value;
    if (ready) standby.delete(ready[0]);
    try {
      const socket = ready?.[0] ?? await Deno.connect({ transport: "unix", path });
      return await sendFrame(socket, value, 120000, ready?.[1]);
    } finally {
      active--;
    }
  }
  return {
    send,
    prepare,
    // Only change when an optional refresh can start. A burst cannot
    // consume the last eight seconds or extend the policy's lifetime.
    policyLead: () => now() < quietAfter ? 8000 : 12000,
    close: () => {
      enabled = false;
      for (const socket of standby.keys()) close(socket);
    },
  };
}
// The native socket admits four service instances. Keep two available for foreground commands.
export function librarySocket<Frame, Result>(send: (frame: Frame) => Promise<Result>) {
  const reads = new Map<string, Promise<Result>>();
  const waiting: (() => void)[] = [];
  let active = 0, commands = 0;

  const dispatch = async (frame: Frame) => {
    const done = span("socket");
    try {
      return await send(frame);
    } finally {
      done?.();
    }
  };
  return (frame: Frame, coalesce: boolean): Promise<Result> => {
    if (!coalesce) {
      if (commands >= 2) return Promise.reject(Error("Library command limit reached"));
      commands++;
      return dispatch(frame).finally(() => commands--);
    }

    const key = JSON.stringify(frame);
    const shared = reads.get(key);
    if (shared) {
      mark("shared", { depth: reads.size });
      return shared;
    }
    if (reads.size >= 14) return Promise.reject(Error("Library read queue is full"));
    const queued = span("queue");
    const result = new Promise<Result>((resolve, reject) => {
      const read = () => {
        active++;
        queued?.({ depth: waiting.length });
        void dispatch(frame).then(resolve, reject).finally(() => {
          active--;
          waiting.shift()?.();
        });
      };
      if (active < 2) read();
      else waiting.push(read);
    }).finally(() => reads.delete(key));
    reads.set(key, result);
    return result;
  };
}
