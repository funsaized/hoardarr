import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { chatPublisher, ChatStreams } from "../../src/chat_stream.ts";
import { temporary } from "../helpers.ts";

const message = (n: number) => "msg-" + n.toString(16).padStart(64, "0");

// Test the private publisher, independent of the HTTP event stream. The
// client asks for the last update again after each detach.
Deno.test("reconnecting to a Pi turn preserves its preview and never mixes message IDs", () =>
  temporary(async (directory) => {
    const hub = new ChatStreams(), path = directory + "/chat.sock";
    using listener = Deno.listen({ transport: "unix", path });
    async function publish(n: number, text: string, done = false) {
      const connected = listener.accept().then((socket) => hub.receive(socket));
      const sender = chatPublisher(message(n), path);
      try {
        await sender.send(done ? "Finished" : "Writing", text, done);
      } finally {
        sender.close();
      }
      await connected;
    }
    await publish(1, "First");
    equal(hub.snapshot(message(2)), null);
    const first = { id: message(1), phase: "Writing", text: "First", done: false };
    deepStrictEqual(hub.snapshot(message(1)), first);
    await publish(2, "Another turn");
    deepStrictEqual(hub.snapshot(message(1)), first);
    await publish(1, "First and last.");
    deepStrictEqual(hub.snapshot(message(1)), { ...first, text: "First and last." });
    await publish(1, "", true);
    deepStrictEqual(hub.snapshot(message(1)), {
      ...first,
      text: "",
      phase: "Finished",
      done: true,
    });
    // The most recently updated message survives when the 33rd arrives.
    for (let n = 3; n <= 33; n++) await publish(n, "Next");
    equal(hub.snapshot(message(2)), null);
    ok(hub.snapshot(message(1))?.done);
    await publish(34, "Next");
    equal(hub.snapshot(message(1)), null);
    equal(hub.snapshot(message(34))?.text, "Next");
    const now = Date.now;
    try {
      const stale = now() + 120000;
      Date.now = () => stale;
      equal(hub.snapshot(message(34)), null);
    } finally {
      Date.now = now;
    }
  }));

Deno.test("split UTF-8 and a disconnected Pi worker keep only the last complete progress event", () =>
  temporary(async (directory) => {
    const hub = new ChatStreams(), path = directory + "/chat.sock";
    using listener = Deno.listen({ transport: "unix", path });
    const id = message(1);
    const frame = { id, phase: "Reading", text: "白夜", done: false };
    const wire = (row: unknown) => new TextEncoder().encode(JSON.stringify(row) + "\n");
    async function send(...frames: Uint8Array[]) {
      const reading = listener.accept().then((socket) => hub.receive(socket));
      const client = await Deno.connect({ transport: "unix", path });
      try {
        for (const bytes of frames) {
          let written = 0;
          while (written < bytes.length) written += await client.write(bytes.subarray(written));
        }
      } finally {
        client.close();
      }
      await reading;
    }
    const bytes = wire(frame);
    const cut = bytes.indexOf(0xe7) + 1;
    ok(cut > 0);
    await send(bytes.subarray(0, cut), bytes.subarray(cut));
    deepStrictEqual(hub.snapshot(id), frame);
    const done = { ...frame, done: true, text: "" };
    for (
      const invalid of [
        wire({ ...done, id: [id] }),
        wire({ ...done, extra: "local" }),
        wire({ ...done, text: "b".repeat(4001) }),
        wire({ ...done, text: "\0".repeat(2900) }),
        wire(done).subarray(0, -1),
        Uint8Array.of(0xff, 10),
      ]
    ) {
      await send(invalid);
      deepStrictEqual(hub.snapshot(id), frame);
    }
    await send(wire(done));
    deepStrictEqual(hub.snapshot(id), done);
  }));
