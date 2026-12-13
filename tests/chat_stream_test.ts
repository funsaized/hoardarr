import { chatPublisher, ChatStreams } from "../src/chat_stream.ts";
import { assert } from "./helpers.ts";

Deno.test("Pi updates reach the subscribed browser in order, replay after reconnect, and stay scoped to the message", async () => {
  const directory = await Deno.makeTempDir();
  const path = directory + "/chat.sock";
  const listener = Deno.listen({ transport: "unix", path });
  const hub = new ChatStreams();
  const id = "msg-" + "a".repeat(64), other = "msg-" + "b".repeat(64);
  const publisher = chatPublisher(id, path);
  const stop = new AbortController();
  const open = () =>
    hub.subscribe(id, {}, stop.signal).body!.pipeThrough(new TextDecoderStream()).getReader();
  const browser = open();
  const connected = listener.accept().then((socket) => hub.receive(socket));
  try {
    await browser.read(); // SSE connection preamble
    await publisher.send("Writing a reply", "First");
    assert((await browser.read()).value?.includes('"text":"First"'));
    assert(hub.snapshot(other) === null);
    await browser.cancel();
    const resumed = open();
    await resumed.read();
    assert((await resumed.read()).value?.includes('"text":"First"'));
    await publisher.send("Writing a reply", "First and last.");
    assert((await resumed.read()).value?.includes('"text":"First and last."'));
    await publisher.send("Turn finished", "", true);
    assert((await resumed.read()).value?.includes('"done":true'));
    stop.abort();
    assert((await resumed.read()).done);
  } finally {
    stop.abort();
    publisher.close();
    listener.close();
    await connected;
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("reply frames reject extra fields and oversized byte sequences and bound listeners", async () => {
  const id = "msg-" + "c".repeat(64);
  const hub = new ChatStreams();
  const frame = { id, phase: "Reading", text: "One", done: false };
  const directory = await Deno.makeTempDir();
  const path = directory + "/chat.sock";
  const listener = Deno.listen({ transport: "unix", path });
  try {
    for (
      const value of [{ ...frame, id: [id] }, { ...frame, providerSecret: "never" }, {
        ...frame,
        text: "b".repeat(4001),
      }, { ...frame, text: "\u0000".repeat(2900) }]
    ) {
      const reading = listener.accept().then((socket) => hub.receive(socket));
      const client = await Deno.connect({ transport: "unix", path });
      const frameBytes = new TextEncoder().encode(JSON.stringify(value) + "\n");
      await client.write(frameBytes);
      client.close();
      await reading;
      assert(hub.snapshot(id) === null);
    }
    const joins = Array.from({ length: 64 }, () => new AbortController());
    for (const stop of joins) assert(hub.subscribe(id, {}, stop.signal).ok);
    assert(hub.subscribe(id, {}, joins[0].signal).status === 503);
    for (const stop of joins) stop.abort();
    const stop = new AbortController();
    assert(hub.subscribe(id, {}, stop.signal).ok);
    stop.abort();
  } finally {
    listener.close();
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("closing a reply stream and its HTTP request releases one listener", async () => {
  const hub = new ChatStreams(), id = "msg-" + "b".repeat(64);
  for (let i = 0; i < 70; i++) {
    const finish = Promise.withResolvers<void>();
    const response = hub.subscribe(id, {}, finish.promise);
    assert(response.ok);
    await response.body!.cancel();
    if (i % 2) finish.resolve();
    else finish.reject(Error("Disconnected"));
    await Promise.resolve();
  }
  const stop = new AbortController();
  for (let i = 0; i < 64; i++) assert(hub.subscribe(id, {}, stop.signal).ok);
  assert(hub.subscribe(id, {}, stop.signal).status === 503);
  stop.abort();
});
