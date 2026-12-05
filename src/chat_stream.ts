// Only the inbox worker publishes here. Swamp owns the durable conversation.
export const chatSocket = "/run/hoardarr-board/chat.sock";
const encoder = new TextEncoder();
const messageId = /^msg-[a-f0-9]{64}$/;
export type ChatEvent = { id: string; phase: string; text: string; done: boolean };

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
        const frame = encoder.encode(JSON.stringify({ id, phase, text, done }) + "\n");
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
  private listeners = new Map<string, Set<(event: ChatEvent) => void>>();

  snapshot(id: string) {
    const saved = this.latest.get(id);
    return saved && Date.now() - saved.at < 120000 ? saved.event : null;
  }

  async receive(socket: Deno.UnixConn) {
    try {
      let buffer = "";
      for await (const chunk of socket.readable.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          if (end > 16384) return;
          const event: ChatEvent = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          if (
            !messageId.test(event.id) || typeof event.text !== "string" ||
            event.text.length > 4000 || typeof event.phase !== "string" ||
            event.phase.length > 80 || typeof event.done !== "boolean"
          ) return;
          this.latest.delete(event.id);
          this.latest.set(event.id, { event, at: Date.now() });
          if (this.latest.size > 32) this.latest.delete(this.latest.keys().next().value!);
          for (const send of this.listeners.get(event.id) ?? []) send(event);
        }
        if (buffer.length > 16384) return;
      }
    } catch {
      /* disconnected publisher or invalid frame */
    } finally {
      try {
        socket.close();
      } catch { /* already closed */ }
    }
  }

  subscribe(id: string, headers: HeadersInit, signal: AbortSignal) {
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
        const heartbeat = setInterval(() => write(": connected\n\n"), 15000);
        let closed = false;
        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          signal.removeEventListener("abort", cleanup);
          listeners.delete(send);
          if (!listeners.size) this.listeners.delete(id);
          try {
            controller.close();
          } catch { /* browser cancelled */ }
        };
        if (signal.aborted) return cleanup();
        signal.addEventListener("abort", cleanup, { once: true });
        write("retry: 1000\n\n");
        const latest = this.snapshot(id);
        if (latest) send(latest);
      },
      cancel: () => cleanup(),
    }, { highWaterMark: 256 });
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
