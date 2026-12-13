const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const { clockWindow } = require("./bridge.cjs");
const hash = (s) => createHash("sha256").update(s).digest("hex");
// Open one real unread arrival, then measure repeated new-context file
// views via Activity. Require both content hashes and the pinned timestamp.
async function files(
  { mode, width, n, control, cap, size, prepared, step, nav, timeout, at, log, baseline },
) {
  const series = mode === "receipt";
  const ack = mode === "ack" || series;
  assert.equal(cap, Math.floor(size * .536) - (ack ? 0 : 1));
  if (series) assert(!baseline && n === 100 && (width === 1440 || width === 390));
  else if (ack) assert.equal(n, 1);
  const epoch = Number(readFileSync(process.env.PERF_PROJECT + "/epoch", "utf8"));
  const offset = series && width === 390 ? 100 : 0;
  if (series) assert.equal((await control.call("marks", { count: offset })).marks, offset);
  else log({ op: "receipt", ...await control.call("receipt", { acknowledged: !ack }) });
  let visits = n;
  for (let index = 0; index < visits; index++) {
    const number = series ? offset + index + 1 : 1;
    const unread = cap - number + 1;
    const title = number === 1 ? "白夜 · A Quiet Winter" : "Archive " + number;
    const sha = hash(JSON.stringify([number])), manifest = hash(sha + "  Evening.mkv\n");
    const id = {
      subject: "m-" + number,
      sha,
      manifest,
      at: new Date(epoch - number * 60000).toISOString(),
    };
    let ctx;
    try {
      ctx = await prepared("", undefined, ack, unread);
      const { page } = ctx;
      const receipt = page.locator(ack ? ".arrivals .record" : "#results .record")
        .filter({ has: page.getByText(title, { exact: true }) }).first();
      const requests = [];
      const clock = series && await control.clock();
      page.on("request", (r) => {
        if (
          r.url().endsWith("/api/library") && r.method() === "POST" &&
          r.postDataJSON()?.op === "arrivals.ack"
        ) {
          requests.push({ input: r.postDataJSON().input, at: at() });
        }
      });
      if (!ack && !await step(ctx, { index }, "activity", nav("activity"))) {
        // The manifest input did not take place. Keep the Activity failure.
        if (baseline && visits < Math.ceil(n * 1.2)) visits++;
        continue;
      }
      const saved = ack
        ? page.waitForResponse((r) =>
          r.url().endsWith("/api/library") &&
          r.request().postDataJSON().op === "arrivals.ack", { timeout })
          .then((result) => ({ result, finish: at() })).catch(() => null)
        : null;
      if (!await step(ctx, { index }, "files", receipt, id)) {
        if (ack) break;
        continue;
      }
      if (ack) {
        const response = await saved;
        assert(response && response.result.ok());
        const { result, finish } = response;
        assert.equal(requests.length, 1);
        const receipts = requests[0].input.receipts;
        assert.equal(receipts.length, 1);
        assert(receipts[0].subject === id.subject && receipts[0].verifiedAt === id.at);
        if (!baseline) assert.equal(receipts[0].manifest, manifest);
        const start = await page.evaluate(() => performance.timeOrigin + perf.start);
        const proof = series
          ? await control.call("marks", { count: number })
          : await control.call("receipt", { acknowledged: true });
        const timing = series && clockWindow(clock, await control.clock());
        await page.waitForFunction(
          (cap) => perf.current && perf.reading.unread === cap - 1,
          unread,
          {
            timeout,
          },
        );
        assert.equal(requests.length, 1);
        log({
          op: mode,
          index,
          started: start,
          trigger: requests[0].at - start,
          durable: finish - start,
          ...proof,
          ...(series && {
            ...timing,
            status: result.status(),
            createdAt: proof.created,
            created: proof.created + timing.clockOffset,
            verified: proof.verified + timing.clockOffset,
          }),
          trace: result.headers()["x-astra-trace"],
        });
      } else assert.equal(requests.length, 0);
    } catch (e) {
      log({
        index,
        op: "receipt-proof",
        error: e.name,
        line: e.stack?.match(/files.cjs:(\d+)/)?.[1],
      });
      if (ack) break;
      if (baseline && visits < Math.ceil(n * 1.2)) visits++;
    } finally {
      await ctx?.close();
    }
  }
  if (series) assert.equal((await control.call("marks", { count: offset + n })).marks, offset + n);
  else log({ op: "confirmed-mark", ...await control.call("receipt", { acknowledged: true }) });
}
module.exports = { files };
