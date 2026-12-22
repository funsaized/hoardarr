import { z } from "npm:zod@4.5.1";
// Only the inbox worker publishes here. Swamp owns the durable conversation.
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

export const terminalChat = "/run/hoardarr-terminal/chat.sock";

export function chatPublisher(id: string, path = terminalChat) {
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
      } // Losing a viewer cannot interrupt an agent turn.
    },
    close,
  };
}

export class ChatStreams {
  private latest = new Map<string, { event: ChatEvent; at: number }>();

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
}
