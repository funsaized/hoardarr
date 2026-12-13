// Timing starts before input. The independent verification command is intentionally run
// after the browser returns. Its cost is separate, the record creation precedes commit.
const assert = require("node:assert/strict");
const { clockWindow } = require("./bridge.cjs");
function track(page, label, pending, writer, timeout) {
  return page.evaluate(({ label, pending, writer, timeout }) => {
    const visible = () => {
      if (
        !perf.current || perf.reading.pending !== pending ||
        document.querySelector("#results").inert
      ) return false;
      if (!writer) {
        const b = document.querySelector('[data-key^="go-ask-"]');
        return perf.today && b && b.textContent === "Pending conversations · " + pending &&
          !b.disabled && b.getClientRects().length;
      }
      const turn = document.querySelector(".turn");
      return turn && turn.getClientRects().length &&
        turn.querySelector("h2")?.textContent === label &&
        turn.querySelector("strong")?.textContent.includes("Message saved") &&
        !document.querySelector("#ask button[type=submit]").disabled;
    };
    perf.actionTrace = undefined;
    perf.action = perf.frame(visible, timeout).then((paint) => {
      if (paint) perf.actionTrace = perf.reading.trace;
      return paint;
    });
    if (writer) {
      perf.arm = true;
      const says = (s) => document.getElementById("notice").textContent.includes(s);
      perf.feedback = perf.frame(() => !perf.arm && says("Saving"), timeout);
      perf.accepted = perf.frame(() => !perf.arm && says("Message saved"), timeout);
    }
  }, { label, pending, writer, timeout });
}
async function changes(
  { mode, condition, n, timeout, prepared, control, at, log, random, wait, baseline },
) {
  const actor = mode === "agent" ? "adapter.local" : "operator";
  const board = mode === "save";
  const paced = process.env.PERF_PACED === "1";
  const observe = paced ? 8500 : timeout;
  let scheduled;
  let pending = (await control.call("census")).pending;
  let a, b;
  const release = async () => {
    await Promise.all([a?.close(), b?.close()]);
    a = b = undefined;
  };
  try {
    for (let index = 0; index < n; index++) {
      const trial = { index, op: mode, observe };
      try {
        b ??= await prepared("", undefined, condition === "healthy");
        if (board) a ??= await prepared("", undefined, condition === "healthy");
        if (paced) {
          scheduled ??= at();
          trial.scheduled = scheduled + random() * 720;
          scheduled += 10000;
          await wait(Math.max(0, trial.scheduled - at()));
        } else await wait(Math.floor(random() * 820));
        const clock = await control.clock();
        pending++;
        const label = "Note " + crypto.randomUUID();
        await track(b.page, label, pending, false, observe);
        let proof, first;
        trial.started = at();
        if (board) {
          const page = a.page;
          await page.locator("#ask textarea").fill(label);
          const button = page.locator("#ask button[type=submit]");
          assert(await button.isEnabled());
          await track(page, label, pending, true, observe);
          const saved = page.waitForResponse((r) =>
            r.url().endsWith("/api/library") &&
            r.request().postDataJSON()?.op === "messages.put", { timeout });
          await (page.viewportSize().width <= 820 ? button.tap() : button.click());
          const response = await saved, returned = at();
          trial.status = response.status();
          trial.trace = response.headers()["x-astra-trace"];
          assert.equal(trial.status, 200);
          const input = response.request().postDataJSON().input;
          assert.equal(input.text, label);
          assert(!input.previous && !input.parent && !input.subject);
          const savedMessage = await response.json();
          assert(
            savedMessage.actor === "board" && savedMessage.text === label &&
              savedMessage.state === "saved",
          );
          const verification = control.call("verify", {
            label,
            key: input.key,
            trace: trial.trace,
          });
          const result = await page.evaluate(async () => ({
            start: performance.timeOrigin + perf.start,
            feedback: await perf.feedback,
            accepted: await perf.accepted,
            paint: await perf.action,
            trace: perf.actionTrace,
          }));
          trial.started = result.start;
          trial.pending = result.feedback && result.feedback - result.start;
          trial.accepted = result.accepted && result.accepted - result.start;
          trial.durable = returned - result.start;
          first = result.paint;
          trial.writerTrace = result.trace;
          proof = await verification;
        } else {
          proof = await control.call(mode === "workflow" ? "job" : "external", { label, actor });
          trial.writer = proof.completed - proof.started;
        }
        const reader = await b.page.evaluate(async () => ({
          paint: await perf.action,
          trace: perf.actionTrace,
        }));
        const second = reader.paint;
        trial.readerTrace = reader.trace;
        Object.assign(trial, clockWindow(clock, await control.clock()));
        const earliest = (proof.commit ?? proof.created) + trial.clockOffset;
        trial.created = proof.created + trial.clockOffset;
        trial.committedAt = proof.commit;
        trial.commit = proof.commit ? earliest : undefined;
        if (board && proof.commit) trial.onDisk = earliest + trial.clockSpan - trial.started;
        trial.conservative = !proof.commit;
        if (!baseline && process.env.PERF_VARIANT !== "pilot") {
          assert(proof.commit && proof.commit >= proof.created);
        }
        trial.proofMs = proof.verified - proof.created;
        trial.version = proof.version;
        if (board) trial.writerPaint = first && first - earliest;
        trial.readerPaint = second && second - earliest;
        if (!second || (board && (!first || !trial.pending || !trial.accepted))) {
          trial.error = "timeout";
        } else {
          trial.ms = Math.max(second, first || 0) - earliest;
          trial.completion = Math.max(second, first || 0) - trial.started;
          assert(trial.ms >= -trial.errorBound);
        }
        log(trial);
        if (board && paced) {
          // The next input is a new conversation, never a reply to the last
          // one. The global composer stays available even during a scan.
          await a.page.goBack({ waitUntil: "commit" });
          assert(!new URL(a.page.url()).searchParams.has("message"));
        } else if (board) {
          const context = a;
          a = undefined;
          await context.close();
        }
      } catch (e) {
        log({
          ...trial,
          error: e.name,
          line: e.stack?.match(/(?:bridge|write).cjs:(\d+)/)?.[1],
          elapsed: at() - trial.started,
          second: await b?.page.evaluate(() => ({
            pending: perf.reading.pending,
            today: !!perf.today,
            current: !!perf.current,
          })).catch(() => null),
        });
        await release();
        // A real write must be inspected before another attempt.
        break;
      }
    }
    if (paced && pending !== undefined) {
      const census = await control.call("census");
      log({ op: "proof", ...census, ...(census.pending === pending ? {} : { error: "count" }) });
    }
  } finally {
    await release();
  }
}
module.exports = { changes };
