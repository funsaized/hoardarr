import { z } from "npm:zod@4.5.1";
// Only the inbox worker publishes here. Swamp owns the durable conversation.
export const chatSocket = "/run/hoardarr-board/chat.sock";
const encoder = new TextEncoder();
const messageId = /^msg-[a-f0-9]{64}$/;
const maxFrame = 16384;
const Frame = z.strictObject({
  id: z.string().regex(messageId),
  phase: z.string().max(80),
  text: z.string().max(4000),
  done: z.boolean(),
});
export type ChatEvent = z.infer<typeof Frame>;

export function chatPublisher(id: string, path = chatSocket) {
  let socket: Deno.UnixConn | undefined;
  const close = () => {
    try {
      socket?.close();
    } catch { /* disconnected */ }
    socket = undefined;
  };
  return {
    async send(phase: string, text = "", done = false) {
      try {
        socket ??= await Deno.connect({ transport: "unix", path });
        text = text.slice(0, 4000);
        const encode = () => encoder.encode(JSON.stringify({ id, phase, text, done }) + "\n");
        let frame = encode();
        while (text.length && frame.length > maxFrame) {
          text = text.slice(0, Math.floor(text.length * 0.9));
          frame = encode();
        }
        if (frame.length > maxFrame) return;
        for (let pos = 0; pos < frame.length;) pos += await socket.write(frame.subarray(pos));
      } catch {
        close();
      } // Losing the dashboard cannot interrupt an agent turn.
    },
    close,
  };
}

export class ChatStreams {
  private latest = new Map<string, { event: ChatEvent; at: number }>();
  private openStreams = 0;
  private listeners = new Map<string, Set<(event: ChatEvent) => void>>();

  snapshot(id: string) {
    const saved = this.latest.get(id);
    return saved && Date.now() - saved.at < 120000 ? saved.event : null;
  }

  async receive(socket: Deno.UnixConn) {
    try {
      let buffer = "";
      for await (
        const chunk of socket.readable.pipeThrough(new TextDecoderStream("utf-8", { fatal: true }))
      ) {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end);
          if (end >= maxFrame || encoder.encode(line).length >= maxFrame) return;
          const event = Frame.parse(JSON.parse(line));
          buffer = buffer.slice(end + 1);
          this.latest.delete(event.id);
          this.latest.set(event.id, { event, at: Date.now() });
          if (this.latest.size > 32) this.latest.delete(this.latest.keys().next().value!);
          for (const send of this.listeners.get(event.id) ?? []) send(event);
        }
        if (buffer.length >= maxFrame || encoder.encode(buffer).length >= maxFrame) return;
      }
    } catch {
      /* disconnected publisher or invalid frame */
    } finally {
      try {
        socket.close();
      } catch { /* already closed */ }
    }
  }

  subscribe(id: string, headers: HeadersInit, lifetime: AbortSignal | Promise<void>) {
    if (this.openStreams >= 64) return new Response(null, { status: 503, headers });
    let cleanup = () => {};
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const listeners = this.listeners.get(id) ?? new Set<(event: ChatEvent) => void>();
        this.listeners.set(id, listeners);
        const write = (frame: string) => {
          if ((controller.desiredSize ?? 0) <= 0) {
            cleanup();
            return;
          }
          controller.enqueue(encoder.encode(frame));
        };
        const send = (event: ChatEvent) => write("data: " + JSON.stringify(event) + "\n\n");
        listeners.add(send);
        this.openStreams++;
        const heartbeat = setInterval(() => write(": connected\n\n"), 15000);
        let closed = false;
        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          if (lifetime instanceof AbortSignal) lifetime.removeEventListener("abort", cleanup);
          listeners.delete(send);
          this.openStreams--;
          if (!listeners.size) this.listeners.delete(id);
          try {
            controller.close();
          } catch { /* browser cancelled */ }
        };
        if (lifetime instanceof AbortSignal) {
          if (lifetime.aborted) return cleanup();
          lifetime.addEventListener("abort", cleanup, { once: true });
        } else {
          // Deno reports an interrupted response by rejecting completed.
          // A stream cancellation and request completion can both arrive.
          lifetime.then(cleanup, cleanup);
        }
        write("retry: 1000\n\n");
        const latest = this.snapshot(id);
        if (latest) send(latest);
      },
      cancel: () => cleanup(),
    }, { highWaterMark: 32 });
    return new Response(body, {
      headers: {
        ...headers,
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  }
}
