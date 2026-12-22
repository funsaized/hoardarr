import assert from "node:assert/strict";
import { commands } from "../../terminal/owner.mjs";
import { ask, freshDecisions, input, start, top } from "../../terminal/model.mjs";
import { render } from "../../terminal/view.mjs";

Deno.test("native Enter streams a turn and links the next Enter to the same conversation", async () => {
  const root = await Deno.makeTempDir();
  try {
    using listener = Deno.listen({ transport: "unix", path: root + "/command.sock" });
    const m = start(freshDecisions("friday"), { motion: "Skip" });
    Object.assign(m, {
      ready: true,
      intro: null,
      owner: true,
      installed: true,
      ownerAsk: true,
      ownerCommands: true,
      shared: { evidence: 1, samples: new Map() },
      w: 110,
      h: 30,
    });
    m.route.window = {
      ids: [],
      items: [],
      observedAt: new Date().toISOString(),
      freshness: "current",
      evidence: 1,
      revision: "r1",
    };
    m.commands = commands(m, root + "/view.sock", "test", () => {}, () => {});
    m.commands.bind("installation", 1);
    const answer = async (op, get) => {
      using socket = await listener.accept();
      const buffer = new Uint8Array(32768);
      let n = 0;
      while (!n || buffer[n - 1] !== 10) n += await socket.read(buffer.subarray(n));
      const frame = JSON.parse(new TextDecoder().decode(buffer.subarray(0, n)));
      assert.equal(frame.op, op);
      await socket.write(new TextEncoder().encode(JSON.stringify(get(frame)) + "\n"));
    };
    const id = "msg-" + "a".repeat(64);
    ask(m, undefined, { subject: "m-123" });
    const chat = top(m);
    for (const [i, text] of ["Is it here?", "What about the other copy?"].entries()) {
      input(m, { key: "Paste", text });
      input(m, { key: "Enter" });
      assert.equal(top(m).phase, "sending");
      await answer("messages.put", (frame) => {
        assert.deepEqual(frame.input, {
          text,
          subject: "m-123",
          askAgent: true,
          ...(i ? { parent: id } : {}),
        });
        return { key: frame.key, state: "complete", result: { id } };
      });
      for (let n = 0; n < 50 && top(m) !== chat; ++n) await new Promise((r) => setTimeout(r, 5));
      assert.equal(top(m), chat);
      assert.equal(chat.ed.value, "");
      const preview = chat.live();
      await answer(
        "messages.progress",
        () => ({ event: { text: "Checking copies", phase: "Writing" } }),
      );
      await preview;
      assert.match(render(m).text(), /Checking copies/);
      const final = chat.live();
      await answer("messages.progress", () => ({ event: { done: true } }));
      await answer(
        "messages.get",
        () => ({ state: "question", reply: { kind: "question", text: "Which copy?" } }),
      );
      await final;
      assert.match(render(m).text(), /Which copy\?/);
      assert.equal(chat.live, undefined);
      assert.equal(chat.turns.length, i + 1);
    }
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
