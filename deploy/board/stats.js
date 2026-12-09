import "./night-shift-chart.js";
import { stock } from "./night-shift.js";

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const stamp = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const GiB = 1024 ** 3;
function size(v) {
  if (!Number.isFinite(v)) return "—";
  const u = Math.min(4, Math.floor(Math.log(Math.max(1, v)) / Math.log(1024)));
  return number.format(v / 1024 ** u) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][u];
}
function minutes(v) {
  if (!Number.isFinite(v)) return "—";
  return v && v < 60000 ? number.format(v / 1000) + " s" : number.format(v / 60000) + " min";
}
const metrics = {
  bytes: ["Data received", size, "Received bytes measured from downloader counters."],
  transfers: [
    "Verified transfers",
    (n) => Number.isFinite(n) ? String(n) : "—",
    "Files that finished verification in each interval.",
  ],
  activeMs: [
    "Transfer time",
    minutes,
    "Time with observed download progress. Simultaneous transfers count once.",
  ],
};
const rangeOf = (s) => ["1h", "24h", "7d"].includes(s.range) ? s.range : "24h";
const metricOf = (s) => Object.hasOwn(metrics, s.metric) ? s.metric : "bytes";
function text(id, value) {
  const el = $(id);
  if (el.textContent !== value) el.textContent = value;
}
function value(id, reading) {
  const el = $(id);
  if (el.dataset.reading === reading) return;
  el.dataset.reading = reading;
  const [amount, unit] = reading.split(" ");
  el.replaceChildren(amount);
  if (unit) {
    const s = document.createElement("small");
    s.className = "metric-unit";
    s.textContent = unit;
    el.append(" ", s);
  }
}
export function statsView(
  { navigate, state, byKey, byId, owner, requestCopy, missing, el, tag, draw, btn },
) {
  let data, loading, timer, failed = false, limit = 6, feature, previousRange;
  const root = $("stats");
  const match = (row) => row && (byKey(row.key) || byId(row.id));
  const heading = (row) => {
    const r = match(row);
    return r?.show || row?.title || "All quiet";
  };
  const description = (row) => {
    const r = match(row);
    return r?.show
      ? [r.title?.split(" · ").at(-1), r.episodeTitle].filter(Boolean).join(" · ")
      : row?.episodeTitle || "";
  };
  const art = (row) => {
    const r = match(row);
    return stock(
      r?.seriesKey || r?.showId && "series:" + r.showId || r?.key || row?.key || row?.id,
    );
  };
  function paint() {
    if (root.hidden) return;
    const s = state(), range = rangeOf(s), metric = metricOf(s);
    const d = data?.range === range ? data : null;
    root.querySelectorAll("[data-range]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.range === range))
    );
    root.querySelectorAll("[data-metric]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.metric === metric))
    );
    text(
      "stats-window",
      d
        ? stamp.formatRange(d.start, d.end)
        : failed
        ? "Stats unavailable · reconnecting"
        : "Reading your library…",
    );
    const labels = metrics[metric];
    value("received-value", size(d?.bytes));
    value("time-value", minutes(d?.activeMs));
    value("transfers-value", metrics.transfers[1](d?.transfers));
    text("time-label", d?.partialHistory ? "Observed transfer time" : "Transfer time");
    const readings = (d?.buckets || []).map((b) => ({
      start: b.start,
      end: b.end,
      value: b[metric],
    }));
    const peak = Math.max(0, ...readings.map((p) => p.value ?? 0));
    window.NightShiftChart.draw($("history-chart"), {
      points: readings,
      range,
      label: labels[0],
      formatValue: labels[1],
      bars: metric === "transfers",
      unitStep: metric === "bytes"
        ? peak >= GiB ? GiB : peak >= 1048576 ? 1048576 : peak >= 1024 ? 1024 : 1
        : metric === "activeMs"
        ? peak >= 60000 ? 60000 : 1000
        : 1,
      minimumStep: metric === "transfers" ? 1 : 0,
    });
    const partial = d?.partialHistory && metric !== "transfers"
      ? " Gaps have no recorded samples."
      : "";
    text(
      "metric-description",
      (failed ? "Connection lost. Showing the last reading. " : "") + labels[2] + partial,
    );
    text(
      "coverage-value",
      Number.isFinite(d?.coveragePct) ? number.format(d.coveragePct) + "%" : "—",
    );
    $("coverage-fill").style.width = (d?.coveragePct ?? 0) + "%";
    text(
      "coverage-detail",
      d?.totalCopies != null
        ? d.localCopies + " of " + d.totalCopies + " cataloged copies on disk"
        : "Waiting for the catalog.",
    );
    text(
      "on-disk-size",
      d?.localBytes != null ? size(d.localBytes) + " stored locally" : "Stored size unavailable",
    );
    const active = d?.active || [], recent = d?.recent || [];
    const stale = failed || d?.liveStale || d?.catalogStale;
    text(
      "stats-status",
      stale
        ? "Last reading"
        : !d
        ? "Connecting"
        : active.length
        ? active.length + " active"
        : "Idle",
    );
    $("stats-status").classList.toggle("is-active", Boolean(active.length && !stale));
    feature = active[0] || recent[0] || null;
    text(
      "spotlight-heading",
      active.length ? "Transferring now" : recent.length ? "Latest delivery" : "Transfer queue",
    );
    text("spotlight-title", heading(feature));
    text("spotlight-sub", description(feature));
    $("spotlight-art").className = "spotlight-jacket art-" + art(feature);
    $("open-featured").hidden = !feature;
    draw(
      "stats-queue",
      active.map((r) =>
        el(
          "div",
          { class: "transfer-line", "data-key": r.id },
          tag(
            "div",
            "transfer-line-head",
            btn("stats-open", r.title, { "data-id": r.id, class: "transfer-link" }),
            tag(
              "span",
              "transfer-percent",
              r.percent != null ? number.format(r.percent) + "%" : "—",
            ),
          ),
          el("progress", {
            class: "transfer-progress",
            max: 100,
            value: r.percent,
            "aria-label": r.title + " transfer progress",
          }),
          tag(
            "p",
            "transfer-caption",
            [
              r.phase,
              r.bytes != null
                ? size(r.bytes) + (r.totalBytes != null ? " of " + size(r.totalBytes) : "")
                : "",
            ].filter(Boolean).join(" · "),
          ),
        )
      ),
    );
    const next = missing();
    $("stats-request").hidden = !owner() || !next || active.length > 0 || !d;
    text("request-target", next?.title || "");
    text(
      "receipts-tally",
      d?.transfers != null ? String(d.transfers) + " verified" : "Awaiting catalog",
    );
    const verifiedBytes = d?.verifiedBytes;
    text(
      "stats-footnote",
      Number.isFinite(verifiedBytes)
        ? size(verifiedBytes) + " in verified deliveries · Times shown in your local time."
        : "Times shown in your local time.",
    );
    draw(
      "stats-deliveries",
      recent.length
        ? recent.slice(0, limit).map((r) => {
          const time = stamp.format(r.at);
          return btn("stats-open", [
            tag(
              "span",
              "receipt-identity",
              tag("i", "receipt-thumb art-" + art(r)),
              tag(
                "span",
                "receipt-caption",
                tag("strong", "", heading(r)),
                tag("small", "", description(r) || "Movie"),
                tag("time", "receipt-compact-time", time),
              ),
            ),
            tag("span", "receipt-bytes", size(r.bytes)),
            tag("span", "receipt-duration", minutes(r.activeMs)),
            tag("time", "receipt-time", time),
            el("span", { class: "receipt-arrow", "aria-hidden": "true" }, "↗"),
          ], { class: "receipt-row", "data-id": r.id, "data-key": r.key + "@" + r.at });
        })
        : tag(
          "p",
          "stats-empty",
          d?.transfers === 0
            ? "No verified deliveries in this period."
            : "Waiting for verified delivery records.",
        ),
    );
    $("more-deliveries").hidden = limit >= recent.length;
  }
  async function refresh() {
    if (root.hidden || document.hidden) return;
    const range = rangeOf(state());
    if (loading?.range === range) return;
    loading?.controller.abort();
    clearTimeout(timer);
    const controller = new AbortController();
    loading = { range, controller };
    try {
      const response = await fetch("/api/stats?range=" + range, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      if (controller.signal.aborted || result.range !== range) return;
      data = result;
      failed = false;
    } catch {
      if (!controller.signal.aborted) failed = true;
    } finally {
      if (loading?.controller === controller) {
        loading = null;
        paint();
        timer = setTimeout(refresh, failed || data?.active?.length ? 5000 : 15000);
      }
    }
  }
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.range) navigate({ range: b.dataset.range });
    else if (b.dataset.metric) navigate({ metric: b.dataset.metric });
    else if (b.id === "more-deliveries") {
      limit += 10;
      paint();
    } else if (b.id === "request-copy" && missing()) requestCopy(missing());
    else if (b.id === "open-featured" || b.dataset.action === "stats-open") {
      const id = b.id === "open-featured" ? feature?.id : b.dataset.id;
      const r = byId(id) || match([...data.active, ...data.recent].find((e) => e.id === id));
      if (r) navigate({ view: r.key ? "library" : "transfers", item: r.id }, { reset: true });
    }
  });
  document.addEventListener("nightshift:reading", refresh);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refresh();
  });
  return (s) => {
    const entering = root.hidden && s.view === "stats";
    root.hidden = s.view !== "stats";
    if (root.hidden) {
      clearTimeout(timer);
      loading?.controller.abort();
      loading = null;
      return;
    }
    if (previousRange !== rangeOf(s)) {
      limit = 6;
      previousRange = rangeOf(s);
      void refresh();
    } else if (entering) void refresh();
    paint();
  };
}
