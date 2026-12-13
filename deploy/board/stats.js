import "./night-shift-chart.js";
import { statsReadings } from "./stats-readings.js";
import { jacket } from "./artwork.js";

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
const pageOf = (s) =>
  Number.isSafeInteger(+s.deliveryPage) && s.deliveryPage > 0 && s.deliveryPage <= 50000
    ? +s.deliveryPage
    : 1;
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
  let limit = 6, feature, previousRange, chartReading, chartMetric;
  const rangeLabel = { "1h": "last hour", "24h": "last 24 hours", "7d": "last 7 days" };
  const readings = statsReadings(async (range, signal, page) => {
    const response = await fetch(
      "/api/stats?range=" + range + (page > 1 ? "&deliveryPage=" + page : ""),
      {
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      },
    );
    if (!response.ok) throw Error("Stats unavailable");
    return response.json();
  }, paint);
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
  function paint() {
    if (root.hidden) return;
    const s = state(), range = rangeOf(s), metric = metricOf(s);
    const d = readings.shown, current = readings.latest, failed = readings.failed;
    const switching = Boolean(d && d.range !== range);
    root.dataset.range = range;
    $("history-chart").setAttribute("aria-busy", String(!failed && (!d || switching)));
    root.querySelectorAll("[data-range]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.range === range))
    );
    root.querySelectorAll("[data-metric]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.metric === metric))
    );
    text(
      "stats-window",
      d
        ? switching
          ? (failed ? "Couldn’t load " : "Loading ") + range.toUpperCase() + " · Showing " +
            rangeLabel[d.range]
          : stamp.formatRange(d.start, d.end)
        : failed
        ? "Stats unavailable · reconnecting"
        : "Reading your library…",
    );
    const labels = metrics[metric];
    value("received-value", size(d?.bytes));
    value("time-value", minutes(d?.activeMs));
    value("transfers-value", metrics.transfers[1](d?.transfers));
    text("time-label", d?.partialHistory ? "Observed transfer time" : "Transfer time");
    if (chartReading !== d || chartMetric !== metric) {
      chartReading = d;
      chartMetric = metric;
      const points = (d?.buckets || []).map((b) => ({
        start: b.start,
        end: b.end,
        value: b[metric],
      }));
      const peak = Math.max(0, ...points.map((p) => p.value ?? 0));
      window.NightShiftChart.draw($("history-chart"), {
        points,
        range: d?.range ?? range,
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
    }
    const partial = d?.partialHistory && metric !== "transfers"
      ? " Gaps have no recorded samples."
      : "";
    text(
      "metric-description",
      (failed && d && !switching ? "Connection lost. Showing the last reading. " : "") + labels[2] +
        partial,
    );
    text(
      "coverage-value",
      Number.isFinite(current?.coveragePct) ? number.format(current.coveragePct) + "%" : "—",
    );
    $("coverage-fill").style.width = (current?.coveragePct ?? 0) + "%";
    text(
      "coverage-detail",
      current?.totalCopies != null
        ? current.localCopies === null
          ? "Storage unconfirmed. Coverage unknown."
          : current.localCopies + " of " + current.totalCopies + " cataloged copies on disk"
        : "Waiting for the catalog.",
    );
    text(
      "on-disk-size",
      current?.localBytes != null
        ? size(current.localBytes) + " stored locally"
        : "Stored size unavailable",
    );
    const active = current?.active || [], recent = d?.recent || [];
    const stale = failed || current?.liveStale || current?.catalogStale;
    text(
      "stats-status",
      stale
        ? "Last reading"
        : !d
        ? "Connecting"
        : active.length
        ? (current.activeCount ?? active.length) + " downloading"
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
    draw("spotlight-artwork", jacket(el, match(feature), "spotlight-image"));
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
    $("stats-all-transfers").hidden = !(current?.activeCount > active.length);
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
              jacket(el, match(r), "receipt-thumb"),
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
            el("span", { class: "receipt-arrow open-arrow", "aria-hidden": "true" }),
          ], {
            class: "receipt-row",
            "data-receipt": new Date(r.at).toISOString(),
            "data-id": r.key || r.id,
            "data-key": r.key + "@" + r.at,
          });
        })
        : tag(
          "p",
          "stats-empty",
          d?.transfers === 0
            ? "No verified deliveries in this period."
            : "Waiting for verified delivery records.",
        ),
    );
    const page = d?.deliveryPage || 1, pages = Math.ceil((d?.transfers || 0) / 30);
    $("more-deliveries").hidden = limit >= recent.length;
    $("stats-next").hidden = page >= pages;
    $("stats-previous").hidden = page <= 1;
    text("stats-page", pages > 1 ? "Page " + page + " of " + pages : "");
  }
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.range) {
      if (b.dataset.range !== rangeOf(state())) {
        navigate({ range: b.dataset.range, deliveryPage: null });
      }
    } else if (b.dataset.metric) {
      if (b.dataset.metric !== metricOf(state())) navigate({ metric: b.dataset.metric });
    } else if (b.id === "stats-all-transfers") navigate({ view: "transfers" }, { reset: true });
    else if (b.id === "stats-next" || b.id === "stats-previous") {
      const page = readings.shown?.deliveryPage || 1;
      navigate({ deliveryPage: page + (b.id === "stats-next" ? 1 : -1) });
    } else if (b.id === "more-deliveries") {
      limit += 10;
      paint();
    } else if (b.id === "request-copy" && missing()) requestCopy(missing());
    else if (b.id === "open-featured" || b.dataset.action === "stats-open") {
      const id = b.id === "open-featured" ? feature?.id : b.dataset.id;
      const r = byId(id) ||
        match(
          [...(readings.latest?.active || []), ...(readings.shown?.recent || [])].find((e) =>
            e.id === id
          ),
        );
      if (id) {
        navigate({
          view: b.dataset.receipt || r?.key ? "library" : "transfers",
          item: id,
          receipt: b.dataset.receipt,
        }, { reset: true });
      }
    }
  });
  document.addEventListener("nightshift:reading", readings.invalidate);
  function selectVisible() {
    readings.select(root.hidden || document.hidden ? null : rangeOf(state()), pageOf(state()));
  }
  document.addEventListener("visibilitychange", selectVisible);
  return (s) => {
    root.hidden = s.view !== "stats";
    selectVisible();
    if (root.hidden) return;
    if (previousRange !== rangeOf(s) + pageOf(s)) limit = 6;
    previousRange = rangeOf(s) + pageOf(s);
    paint();
  };
}
