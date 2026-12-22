/** Exercise the two-file checkpoint permission in a new, non-interactive process. */
import { equal, notEqual, ok, rejects } from "node:assert/strict";
import { checkpointMeter, transferHistory } from "../../src/owner/meter.ts";

const [repo, state] = Deno.args;
ok(repo && ["enabled", "inhibited", "observer"].includes(state));
const file = repo + "/history.transfers";
// With --no-prompt the query can still report "prompt". Check the open itself.
notEqual((await Deno.permissions.query({ name: "write", path: repo })).state, "granted");
for (const path of [repo + "/.hoardarr/lease.guard", repo + "/.hoardarr/admission.json"]) {
  await rejects(
    async () => (await Deno.open(path, { write: true })).close(),
    Deno.errors.NotCapable,
  );
}
const history = await transferHistory(
  file,
  state === "observer" ? undefined : (save) => checkpointMeter(repo, save),
);
ok(history.available);
const now = Date.now();
for (const [at, bytes] of [[now - 2000, 10], [now, 73]]) {
  history.meter.observe(at, "session", [
    { id: "private-hash", status: "downloading", downloadedBytes: bytes },
  ]);
}
await history.close();
equal(history.available, state !== "inhibited");
