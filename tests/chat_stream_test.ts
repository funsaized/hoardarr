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
