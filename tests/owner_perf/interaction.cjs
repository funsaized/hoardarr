// Injected into a new context before any application code. Observe only rendered state, real
// trusted input and public responses. An animation frame between two successful checks must
// actually pass. Never count a previous view just because its DOM was left in place.
function interaction() {
  const q = (selector) => document.querySelector(selector);
  const active = (selector) => {
    const node = q(selector);
    return node && !node.closest("[inert],[hidden]") && node.getClientRects().length > 0;
  };
  const title = (label) => active("#results h1") && q("#results h1").textContent === label;
  const url = (k) => new URLSearchParams(location.search).get(k);
  const results = () => active("#results .record");
  const tests = {
    library: () => title("Library") && results() && !url("q"),
    shelf: () => tests.library() && active('[data-key="filter-shelf"][aria-pressed="true"]'),
    all: () => tests.library() && active('[data-key="filter-all"][aria-pressed="true"]'),
    next: () => tests.shelf() && url("page") === "2" && perf.reading.page === 2,
    previous: () => tests.shelf() && perf.reading.page === 1,
    search: (id) =>
      title("Library") && results() &&
      [...document.querySelectorAll("#results .record strong")].some((t) =>
        t.textContent === "Archive " + id
      ) &&
      url("q") === "Archive " + id && q('[data-key="query"]').value === "Archive " + id,
    clear: () => tests.all() && !q('[data-key="query"]').value,
    detail: (id) =>
      url("item") === perf.selected?.id && perf.selected?.key === "m-" + id &&
      active("#inspector .detail-head h2") &&
      q("#inspector .detail-head h2").textContent === "Archive " + id,
    back: (id) => tests.search(id) && !url("item") && !active("#inspector"),
    forward: (id) => tests.detail(id),
    repeat: (id) => tests.detail(id),
    activity: () => title("Deliveries") && results() && active('[data-key="nav-transfers"]'),
    transfers: () =>
      title("Transfers") && active("#results progress") &&
      perf.matches(document.querySelectorAll("#results progress")) &&
      document.querySelectorAll("#results .record").length === 6,
    today: () => perf.today && active(".decision button"),
    discover: () =>
      active("#brief-panel .brief-pick h3") &&
      document.querySelectorAll("#brief-panel .brief-pick").length === 3 &&
      q("#brief-panel").textContent.includes("The Silent Wharf"),
    ask: () =>
      title("Ask") && active('[data-key^="msg-"]') &&
      document.querySelectorAll('[data-key^="msg-"]').length >= 20,
    stats: () => active('#history-chart [role="slider"]') && active(".receipt-row"),
    files: (id) =>
      active("#selected-receipt") && perf.selected?.key === id.subject &&
      url("receipt") === id.at &&
      q("#selected-receipt").textContent.includes("Evening.mkv") &&
      q("#selected-receipt").textContent.includes(id.sha) &&
      q("#selected-receipt").textContent.includes(id.manifest),
  };
  globalThis.beginInteraction = ({ op, id, timeout, ready }) => {
    const serial = perf.serial, tasks = perf.tasks.length, shift = perf.shift;
    perf.checkInput = ready;
    perf.readyAtInput = false;
    perf.arm = true;
    const measure = async () => {
      let first, detail, frame = 0, gap = 0;
      let last = performance.now();
      const start = performance.now();
      while (performance.now() - start < timeout) {
        const now = await new Promise(requestAnimationFrame);
        gap = Math.max(gap, now - last);
        last = now;
        frame++;
        if (perf.arm || perf.serial <= serial || !tests[op](id)) {
          detail = undefined;
          continue;
        }
        if (detail) {
          first ??= performance.now() - perf.start;
          if (perf.current && detail.current) {
            return {
              ms: performance.now() - perf.start,
              first,
              reads: perf.serial - serial,
              hidden: document.hidden,
              frame,
              gap,
              issued: performance.timeOrigin + perf.start,
              response: perf.reading.at - perf.start,
              trace: perf.reading.trace,
              tasks: perf.tasks.slice(tasks),
              shift: perf.shift - shift,
            };
          }
        }
        detail = { current: perf.current };
      }
      return {
        error: "timeout",
        first,
        ms: performance.now() - (perf.arm ? start : perf.start),
        hit: !!tests[op](id),
        input: !perf.arm,
        reads: perf.serial - serial,
        health: perf.summary(),
      };
    };
    const result = measure();
    perf.result = ready
      ? result.then((row) => ({ ...row, readyAtInput: perf.readyAtInput }))
      : result;
  };
}
module.exports = { interaction };
