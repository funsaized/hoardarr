// Run with agent-browser eval --stdin in a disposable session open on Stats at range=1h.
(async () => {
  const root = document.querySelector("#stats");
  const chart = document.querySelector("#history-chart");
  const button = (range) => root.querySelector('button[data-range="' + range + '"]');
  const busy = () => chart.getAttribute("aria-busy") === "true";
  const text = (id) => document.getElementById(id).textContent;
  const assert = (condition, message) => {
    if (!condition) throw Error(message);
  };
  const spotlight = document.getElementById("spotlight-art");
  const artwork = document.getElementById("spotlight-artwork");
  const featuredLink = document.getElementById("open-featured");
  const featuredTitle = document.getElementById("spotlight-title");
  const spotlightIntact = () =>
    [artwork, featuredLink, featuredTitle].every((node) => node && spotlight.contains(node));
  async function waitFor(predicate) {
    const deadline = performance.now() + 15000;
    while (!predicate()) {
      if (performance.now() > deadline) throw Error("Timed out waiting for a Stats reading");
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }
  assert(!root.hidden && button("1h").matches('[aria-pressed="true"]'), "Open Stats at range=1h");
  await waitFor(() => !busy() && /\d/.test(text("coverage-value")));
  assert(spotlightIntact(), "Artwork removed the featured title or its library control");
  // Freeze unrelated live notifications during the warm-cache measurement.
  const holdNotification = (event) => event.stopImmediatePropagation();
  document.addEventListener("nightshift:reading", holdNotification, true);
  const original = window.fetch;
  const held = Promise.withResolvers();
  const requested = [];
  let holdDay = true;
  window.fetch = async (...args) => {
    const url = new URL(args[0], location.href);
    if (url.pathname === "/api/stats") {
      const range = url.searchParams.get("range");
      requested.push(range);
      if (range === "24h" && holdDay) await held.promise;
    }
    return original.apply(window, args);
  };
  try {
    const svg = chart.querySelector("svg");
    const hour = text("stats-window"),
      count = text("transfers-value"),
      coverage = text("coverage-value");
    button("24h").click();
    assert(
      busy() && text("transfers-value") === count && text("coverage-value") === coverage,
      "Cold range cleared the last reading",
    );
    button("7d").click();
    await waitFor(() => !busy() && text("stats-window") !== hour);
    const week = text("stats-window");
    holdDay = false;
    held.resolve();
    button("24h").click();
    await waitFor(() => !busy() && text("stats-window") !== week);
    const day = text("stats-window");
    const countBefore = requested.length;
    for (const [range, expected] of [["1h", hour], ["7d", week], ["24h", day]]) {
      const target = button(range);
      target.focus();
      target.click();
      assert(
        document.activeElement === target && text("stats-window") === expected,
        "Warm range missed its first render or lost focus",
      );
    }
    assert(requested.length === countBefore, "Warm range started an unexpected fetch");
    assert(chart.querySelector("svg") === svg, "Chart remounted");
    assert(spotlightIntact(), "Stats refresh replaced the featured title or its library control");
    return {
      coldReadingPreserved: true,
      warmRangeFetches: 0,
      focusPreserved: true,
      chartPreserved: true,
    };
  } finally {
    holdDay = false;
    held.resolve();
    window.fetch = original;
    document.removeEventListener("nightshift:reading", holdNotification, true);
    document.dispatchEvent(new Event("nightshift:reading"));
  }
})();
