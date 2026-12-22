import { mark } from "../owner_trace.ts";

/**
 * A trusted writer can repeat the highest committed sequence independently
 * of its immediate notices. Bind one instance to one producer generation.
 * Capture initial before starting the worker so its first census covers
 * that prefix. No event or heartbeat supplies a catalog revision or lease.
 */
export function catalogNotices(
  initial: number,
  latest: () => Promise<number>,
  invalidate: () => void,
) {
  if (!Number.isSafeInteger(initial) || initial < 0) throw Error("Invalid starting sequence");
  let highest = initial, reading = false, stopped = false;
  function observe(sequence: number) {
    if (
      stopped || !Number.isSafeInteger(sequence) || sequence <= highest
    ) return;
    highest = sequence;
    invalidate();
  }
  async function check() {
    if (stopped || reading) return;
    reading = true;
    try {
      let sequence;
      try {
        sequence = await latest();
      } catch {
        // An optional signal can disappear. The worker still checks Swamp
        // on its own deadline and the old reading still expires.
        return;
      }
      if (!stopped) {
        mark("hint");
        observe(sequence);
      }
    } finally {
      reading = false;
    }
  }
  const timer = setInterval(check, 200);
  return {
    observe,
    check,
    close() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
