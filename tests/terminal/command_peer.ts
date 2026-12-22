// Private stdin from the credential-checking broker. One frame per process.
import { terminalCall } from "../../src/owner/commands.ts";
import { TerminalFrame } from "../../src/library_contract.ts";
import { storageFixture } from "./storage_fixture.ts";
import { commandLimit, replyLimit } from "../../src/owner/protocol.ts";
const { repo } = await storageFixture();
const bytes = new Uint8Array(commandLimit + 1);
let n = 0;
while (n < bytes.length) {
  const size = await Deno.stdin.read(bytes.subarray(n));
  if (size === null) break;
  n += size;
}
let key;
try {
  if (n > commandLimit) throw Error();
  const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, n)));
  const parsed = TerminalFrame.safeParse(raw);
  if (!parsed.success) throw Error();
  key = parsed.data.key;
  const reply = await terminalCall(repo, "terminal-owner", Deno.args[0] === "enabled", parsed.data);
  const encoded = JSON.stringify(reply);
  if (new TextEncoder().encode(encoded).length >= replyLimit) throw Error();
  console.log(encoded);
} catch {
  console.log(JSON.stringify({ v: 2, key, state: key ? "unknown" : "denied" }));
}
