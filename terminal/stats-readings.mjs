// A range owns its history. Holdings and the running queue use the newest snapshot across ranges.
export function statsReadings(load, notify, now = Date.now) {
  const cache = new Map();
  let range, page = 1, shown, latest, pending, timer, failed = false, revision = 0;
  const interval = (reading) => reading.active?.length ? 5000 : 15000;

  async function refresh() {
    if (!range || pending) return;
    clearTimeout(timer);
    const key = range, version = revision, controller = new AbortController();
    pending = controller;
    try {
      const reading = await load(key, controller.signal, page);
      if (pending !== controller) return;
      if (reading.range !== key) throw Error("Unexpected statistics range");
      cache.set(key, { reading, version, page, expires: now() + interval(reading) });
      shown = reading;
      if (!latest || reading.end >= latest.end) latest = reading;
      failed = false;
    } catch {
      if (pending === controller) {
        failed = true;
        const entry = cache.get(key);
        if (entry) entry.expires = 0;
      }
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
    get loading() {
      return !!pending;
    },
    reset() {
      this.select(null);
      cache.clear();
      shown = latest = undefined;
      failed = false;
    },
    get shown() {
      return shown;
    },
    get latest() {
      return latest;
    },
    get failed() {
      return failed;
    },
    select(next, deliveryPage = 1) {
      if (next === range && page === deliveryPage) return;
      page = deliveryPage;
      clearTimeout(timer);
      pending?.abort();
      pending = undefined;
      range = next;
      failed = false;
      if (!range) return;
      const cached = cache.get(range);
      const entry = cached?.page === page ? cached : null;
      if (entry) shown = entry.reading;
      if (entry && entry.version === revision && entry.expires > now()) {
        timer = setTimeout(refresh, entry.expires - now());
      } else void refresh();
    },
    retry() {
      if (!pending && range) {
        failed = false;
        void refresh();
      }
    },
    invalidate() {
      revision++;
      void refresh();
    },
  };
}
