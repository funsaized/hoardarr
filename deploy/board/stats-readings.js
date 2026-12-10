// A range owns its history. Holdings and the running queue use the newest snapshot across ranges.
export function statsReadings(load, notify, now = Date.now) {
  const cache = new Map();
  let range, shown, latest, pending, timer, failed = false, revision = 0;
  const interval = (reading) => reading.active?.length ? 5000 : 15000;

  async function refresh() {
    if (!range || pending) return;
    clearTimeout(timer);
    const key = range, version = revision, controller = new AbortController();
    pending = controller;
    try {
      const reading = await load(key, controller.signal);
      if (pending !== controller) return;
      if (reading.range !== key) throw Error("Unexpected statistics range");
      cache.set(key, { reading, version, expires: now() + interval(reading) });
      shown = reading;
      if (!latest || reading.end >= latest.end) latest = reading;
      failed = false;
    } catch {
      if (pending === controller) failed = true;
    } finally {
      if (pending === controller) {
        pending = undefined;
        timer = setTimeout(refresh, failed ? 5000 : interval(shown));
        notify();
        if (version !== revision) void refresh();
      }
    }
  }

  return {
    get shown() {
      return shown;
    },
    get latest() {
      return latest;
    },
    get failed() {
      return failed;
    },
    select(next) {
      if (next === range) return;
      clearTimeout(timer);
      pending?.abort();
      pending = undefined;
      range = next;
      failed = false;
      if (!range) return;
      const entry = cache.get(range);
      if (entry) shown = entry.reading;
      if (entry && entry.version === revision && entry.expires > now()) {
        timer = setTimeout(refresh, entry.expires - now());
      } else void refresh();
    },
    invalidate() {
      revision++;
      void refresh();
    },
  };
}
