import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { statsReadings } from "../terminal/stats-readings.mjs";

function harness() {
  type Reading = { range: string; end: number; active: object[] };
  const loads: {
    key: string;
    signal: AbortSignal;
    resolve(reading: Reading): void;
    reject(error: Error): void;
  }[] = [];
  let now = 100;
  const state = statsReadings(
    (key: string, signal: AbortSignal) => {
      const task = Promise.withResolvers<Reading>();
      loads.push({ key, signal, ...task });
      return task.promise;
    },
    () => {},
    () => now,
  );
  async function finish(i: number) {
    loads[i].resolve({ range: loads[i].key, end: ++now, active: [] });
    await Promise.resolve();
  }
  return { loads, state, finish, advance: (ms: number) => now += ms };
}

Deno.test("Stats keeps the visible range during a cold switch and serves warm ranges immediately", async () => {
  const { state, loads, finish, advance } = harness();
  try {
    state.select("1h");
    await finish(0);
    const hour = state.shown;
    state.select("24h");
    equal(state.shown, hour);
    state.select("7d");
    ok(loads[1].signal.aborted);
    await finish(1);
    equal(state.shown, hour);
    await finish(2);
    const week = state.shown;
    state.select("1h");
    equal(state.shown, hour);
    equal(state.latest, week);
    state.select("7d");
    equal(state.shown, week);
    deepStrictEqual(loads.map((r) => r.key), ["1h", "24h", "7d"]);
    advance(16000);
    state.select("1h");
    equal(state.shown, hour);
    equal(loads[3].key, "1h");
  } finally {
    state.select(null);
  }
});

Deno.test("Stats reconciles overlapping live events, errors and hiding the statistics panel", async () => {
  const { state, loads, finish } = harness();
  try {
    state.select("24h");
    state.invalidate();
    state.invalidate();
    equal(loads.length, 1);
    await finish(0);
    equal(loads.length, 2);
    await finish(1);
    const day = state.shown;
    state.select("7d");
    loads[2].reject(Error("Unavailable"));
    await Promise.resolve();
    ok(state.failed);
    equal(state.shown, day);
    state.invalidate();
    await finish(3);
    equal(state.shown.range, "7d");
    equal(state.failed, false);
    state.select("24h");
    equal(state.shown, day);
    equal(loads.length, 5);
    state.select(null);
    ok(loads[4].signal.aborted);
    await finish(4);
    state.invalidate();
    equal(loads.length, 5);
    state.select("24h");
    equal(loads.length, 6);
  } finally {
    state.select(null);
  }
});
