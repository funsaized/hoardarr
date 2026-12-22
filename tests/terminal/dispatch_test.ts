import { deepStrictEqual, rejects } from "node:assert/strict";
import { dispatch } from "../../src/owner/dispatch.ts";

function stream(...chunks: string[]) {
  const out = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (const value of chunks) c.enqueue(out.encode(value));
      c.close();
    },
  });
}

Deno.test("a spare can close idle. Read and write headers are separate from the reviewed payload", async () => {
  deepStrictEqual(await dispatch(stream()), undefined);
  const revision = crypto.randomUUID(),
    frame = { op: "messages.put", revision: crypto.randomUUID(), input: { text: "one\ntwo" } };
  const body = JSON.stringify(frame);
  for (const current of ["", revision, "unavailable"]) {
    deepStrictEqual(
      await dispatch(stream(current.slice(0, 5), current.slice(5) + "\n", body, "\n")),
      { revision: current, frame },
    );
  }
  deepStrictEqual(await dispatch(stream(revision, "\n", '"' + "x".repeat(32765) + '"\n')), {
    revision,
    frame: "x".repeat(32765),
  });
});
Deno.test("bad dispatches fail before any command can acquire the gate", async () => {
  for (
    const text of [
      "{}\n",
      "\n",
      "missing\n{}\n",
      "\n{}\n{}\n",
      "\n{}",
      '\n"' + "x".repeat(32766) + '"\n',
      "a".repeat(37) + "\n{}\n",
      crypto.randomUUID() + '\n"' + "é".repeat(16383) + '"\n',
    ]
  ) {
    await rejects(dispatch(stream(text)));
  }
});
