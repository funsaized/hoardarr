import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { checkpointMeter, transferHistory } from "../../src/owner/meter.ts";
import { temporary } from "../helpers.ts";
import { fileURLToPath } from "node:url";

const sample = (
  downloadedBytes: number,
) => [{ id: "private-hash", status: "downloading", downloadedBytes }];
const end = Date.now() - 60_000, start = end - 3000;
const initial = JSON.stringify({
  version: 1,
  slots: [[start - 9000, start - 6000, 1201, 3000, 3000, 3000]],
});

Deno.test("only an admitted meter flushes. A fresh session starts without a counter baseline", () =>
  temporary(async (root) => {
    const file = root + "/meter";
    await Deno.writeTextFile(file, initial, { mode: 0o600 });
    const shadow = await transferHistory(file);
    shadow.meter.observe(start, "private-session", sample(7));
    shadow.meter.observe(end, "private-session", sample(100));
    await shadow.close();
    equal(await Deno.readTextFile(file), initial);
    let open = false, attempts = 0;
    const history = await transferHistory(file, async (save) => {
      attempts++;
      if (!open) throw Error("admissions paused");
      await save();
    });
    history.meter.observe(start, "session-a", sample(5));
    history.meter.observe(end, "session-a", sample(68));
    await Promise.all([history.flush(), history.flush()]);
    equal(attempts, 1);
    ok(!history.available);
    equal(await Deno.readTextFile(file), initial);
    open = true;
    await history.close();
    ok(history.available);
    equal((await Deno.stat(file)).mode! & 0o777, 0o600);
    const text = await Deno.readTextFile(file);
    ok(!text.includes("private-hash") && !text.includes("session-a"));
    const reopened = await transferHistory(file);
    reopened.meter.observe(end + 3000, "session-a", sample(888));
    const bucket = reopened.meter.readings(start - 10000, end + 6000, 1).buckets[0];
    deepStrictEqual([bucket.bytes, bucket.activeMs, bucket.measuredMs], [1264, 6000, 6000]);
  }));

Deno.test("missing daemon interval and changes of session cannot add counter deltas", async () => {
  const { meter } = await transferHistory();
  meter.observe(start, "session-a", sample(50));
  meter.observe(start + 1, undefined, []);
  meter.observe(start + 2, "session-a", sample(80));
  meter.observe(start + 3, "session-b", sample(100));
  meter.observe(start + 4, "session-b", sample(102));
  const slot = meter.readings(start, end, 1).buckets[0];
  deepStrictEqual([slot.bytes, slot.activeMs, slot.measuredMs], [2, 1, 1]);
});

Deno.test("unreadable or ambiguous readings stay intact and cannot authorize a later replacement", () =>
  temporary(async (root) => {
    const file = root + "/meter";
    for (
      const saved of [
        "{partial",
        JSON.stringify({ version: 1, slots: [[1, 8, 1, 1, 1, 1], [2, 9, 1, 1, 1, 1]] }),
        JSON.stringify({ version: 1, slots: [[end, end + 100000, 1, 1, 1, 1]] }),
      ]
    ) {
      await Deno.writeTextFile(file, saved);
      let asks = 0;
      const history = await transferHistory(file, async () => {
        asks++;
      });
      ok(!history.available);
      history.meter.observe(start, "one", sample(50));
      history.meter.observe(end, "one", sample(100));
      await history.close();
      equal(asks, 0);
      equal(await Deno.readTextFile(file), saved);
    }
    await Deno.writeTextFile(file, initial);
    await Deno.symlink(file, file + ".new");
    const log = await transferHistory(file, (save) => save());
    log.meter.observe(start, "one", sample(10));
    log.meter.observe(end, "one", sample(20));
    await log.close();
    ok(!log.available);
    equal(await Deno.readTextFile(file), initial);
    equal(await Deno.readLink(file + ".new"), file);
  }));

Deno.test("maintenance fences the checkpoint under the existing read-only guard", () =>
  temporary(async (repo) => {
    const folder = repo + "/.hoardarr",
      guard = folder + "/lease.guard",
      admission = folder + "/admission.json";
    await Deno.mkdir(folder);
    const file = repo + "/meter";
    const history = await transferHistory(file, (save) => checkpointMeter(repo, save));
    history.meter.observe(start, "one", sample(10));
    history.meter.observe(end, "one", sample(20));
    await history.flush();
    ok(!history.available);
    equal(Array.from(Deno.readDirSync(folder)).length, 0);
    await Deno.writeTextFile(guard, "", { mode: 0o400 });
    await Deno.writeTextFile(admission, JSON.stringify({ inhibited: false, reason: "ready" }));
    {
      using held = await Deno.open(guard);
      await held.lock(true);
      await history.flush();
      ok(!history.available);
    }
    await Deno.writeTextFile(admission, JSON.stringify({ inhibited: true, reason: "maintenance" }));
    await history.flush();
    ok(!history.available);
    ok(!Array.from(Deno.readDirSync(repo)).some((e) => e.name.startsWith("meter")));
    await Deno.writeTextFile(admission, JSON.stringify({ inhibited: false, reason: "ready" }));
    await history.close();
    ok(history.available);
    equal(await Deno.readTextFile(guard), "");
    ok((await Deno.stat(file)).isFile);
  }));

Deno.test("a meter changed after restore is never replaced", () =>
  temporary(async (repo) => {
    const file = repo + "/meter";
    await Deno.writeTextFile(file, initial);
    const history = await transferHistory(file, (save) => save());
    history.meter.observe(start, "one", sample(10));
    history.meter.observe(end, "one", sample(20));
    await Deno.writeTextFile(file, initial + "\n");
    await history.close();
    ok(!history.available);
    equal(await Deno.readTextFile(file), initial + "\n");
  }));

Deno.test("two writable checkpoint paths suffice without write access to ownership", () =>
  temporary(async (directory) => {
    const repo = await Deno.realPath(directory);
    const guard = repo + "/.hoardarr/lease.guard";
    const admission = repo + "/.hoardarr/admission.json";
    const file = repo + "/history.transfers";
    await Deno.mkdir(repo + "/.hoardarr");
    await Deno.writeTextFile(guard, "");
    await Deno.writeTextFile(file, initial, { mode: 0o600 });
    for (const state of ["observer", "inhibited", "enabled"]) {
      const gate = JSON.stringify({ inhibited: state === "inhibited", reason: "qualification" });
      await Deno.writeTextFile(admission, gate);
      const { success, stderr } = await new Deno.Command(Deno.execPath(), {
        args: [
          "run",
          "--cached-only",
          "--frozen",
          "--no-prompt",
          "--allow-read",
          "--allow-env",
          "--allow-sys=uid,gid",
          ...(state === "observer" ? [] : [`--allow-write=${file},${file}.new`]),
          fileURLToPath(new URL("./meter_probe.ts", import.meta.url)),
          repo,
          state,
        ],
      }).output();
      ok(success, new TextDecoder().decode(stderr));
      equal(await Deno.readTextFile(admission), gate);
      equal(await Deno.readTextFile(guard), "");
      ok(!Array.from(Deno.readDirSync(repo)).some((e) => e.name.endsWith(".new")));
      const saved = await Deno.readTextFile(file);
      if (state !== "enabled") {
        equal(saved, initial);
      } else {
        const slots = JSON.parse(saved).slots as number[][];
        equal(slots.reduce((total, slot) => total + slot[2], 0), 1264);
        equal((await Deno.stat(file)).mode! & 0o777, 0o600);
      }
    }
  }));
