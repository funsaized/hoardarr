/** The operator has already verified the isolated layer/inventory before passing the SSH config. */
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const assert = require("node:assert/strict");
// A guest can step its wall clock between a commit and paint. Use the
// earliest translation for guest-to-host waits and the latest for the
// reverse direction. Keep both calibrations, including their round trips.
function clockWindow(before, after) {
  const clockSamples = [before, after];
  const clockOffset = Math.min(...clockSamples.map((c) => c.offset - c.error));
  const upper = Math.max(...clockSamples.map((c) => c.offset + c.error));
  return {
    clockSamples,
    clockOffset,
    clockSpan: upper - clockOffset,
    errorBound: Math.max(before.error, after.error),
  };
}

function bridge(size) {
  const { PERF_GUEST: guest, PERF_CONFIG: config, PERF_PROJECT: project } = process.env;
  assert([500, 5000].includes(size));
  assert(/^lima-devvm-p[a-z0-9]+-[a-f0-9]{14}$/.test(guest));
  assert(/^\/[a-zA-Z0-9_./-]+\/dist\/p[a-z0-9]+$/.test(project));
  const child = spawn("ssh", [
    "-T",
    "-o",
    "ForwardAgent=no",
    "-o",
    "BatchMode=yes",
    "-F",
    config,
    guest,
    "cd '" + project + "' && python3 -u tests/owner_perf/control.py " + size,
  ], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function run(op, options) {
    child.stdin.write(JSON.stringify({ op, ...options }) + "\n");
    const { value, done } = await lines.next();
    if (done) throw Error("Guest control closed");
    const reply = JSON.parse(value);
    if (reply.error) throw Error(reply.error);
    return reply;
  }
  let queue = Promise.resolve();
  const call = (...args) => queue = queue.then(() => run(...args));
  async function clock() {
    let best = Infinity, offset = 0;
    for (let i = 0; i < 12; i++) {
      const a = performance.timeOrigin + performance.now();
      const r = await call("clock");
      const b = performance.timeOrigin + performance.now();
      if (b - a < best) {
        best = b - a;
        offset = (a + b) / 2 - r.time;
      }
    }
    return { offset, error: best / 2 };
  }
  return { clock, call, end: () => child.stdin.end() };
}
module.exports = { bridge, clockWindow };
