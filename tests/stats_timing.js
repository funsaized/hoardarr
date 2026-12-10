// Run with agent-browser eval --stdin after opening the fixture at ?view=stats&range=1h.
(async () => {
  const value = document.getElementById("transfers-value");
  const root = document.getElementById("stats");
  const button = (range) => root.querySelector('button[data-range="' + range + '"]');
  const waitFor = async (condition) => {
    const deadline = performance.now() + 6000;
    while (!condition()) {
      if (performance.now() >= deadline) throw Error("Stats fixture did not settle");
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  };
  await waitFor(() => value.textContent === "1");
  const requests = [];
  const realFetch = window.fetch;
  const hold = (event) => event.stopImmediatePropagation();
  document.addEventListener("nightshift:reading", hold, true);
  window.fetch = (...args) => {
    const url = new URL(args[0], location.href);
    if (url.pathname === "/api/stats") requests.push(url.searchParams.get("range"));
    return realFetch(...args);
  };
  try {
    const stats = [];
    const counts = { "1h": "1", "24h": "4", "7d": "9" };
    for (const range of ["24h", "7d", "1h", "24h", "7d", "1h", "7d"]) {
      const control = button(range);
      const prior = requests.length;
      control.focus();
      const start = performance.now();
      control.click();
      const immediate = value.textContent;
      const retained = /^\d+$/.test(immediate);
      const focus = document.activeElement === control;
      await waitFor(() => value.textContent === counts[range]);
      stats.push({
        range,
        freshMs: Math.round((performance.now() - start) * 10) / 10,
        retained,
        focus,
        fetches: requests.length - prior,
      });
    }
    return stats;
  } finally {
    window.fetch = realFetch;
    document.removeEventListener("nightshift:reading", hold, true);
  }
})();
