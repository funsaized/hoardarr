/** Advance one fixture message to its last eligible attempt, before a real claim failure. */
import { strict as assert } from "node:assert";
import { maxTurnFailures, Message } from "../../extensions/models/_lib/inbox.ts";
import { jsonCommand } from "../../src/swamp.ts";
import { batch, extension } from "../owner_perf/seed.ts";
import { storageFixture } from "./storage_fixture.ts";

const { repo } = await storageFixture();
const { results } = await jsonCommand<{ results: unknown[] }>([
  "data",
  "query",
  'modelName=="requests" && specName=="message"',
  "--select",
  "content",
], repo);
assert.equal(results.length, 1);
const message = Message.parse(results[0]);
assert.equal(message.input.text, "Inspect the retry policy");
assert.equal(message.actor, "terminal-owner");
assert(!message.reply && !message.claim && !message.requestId && !message.retryHold);
const file = repo + "/extensions/models/seed_last_attempt.ts";
const guard = crypto.randomUUID();
await Deno.writeTextFile(file, extension("@funsaized/hoardarr/requests", repo, guard), {
  createNew: true,
  mode: 0o600,
});
try {
  await batch(repo, "requests", guard, [
    ["message", message.id, Message.parse({ ...message, retries: maxTurnFailures - 1 })],
  ]);
} finally {
  await Deno.remove(file);
}
