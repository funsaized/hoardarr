// Both views run against the same offline library. A stats refresh only paints committed
// readings; chart inspection, scroll position and keyboard focus stay with the visitor.
(() => {
  const api = window.NightShiftStats;
  const $ = (id) => document.getElementById(id);
  const page = $("stats");
  const library = $("library");
  const KiB = 1024, MiB = KiB * KiB, GiB = KiB * MiB;
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  const stamp = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const covers = new Set(["signal", "atlas", "violet", "orbit"]);
  const metrics = {
    bytes: {
      label: "Data received",
      format: bytes,
      note: "Bytes received during each interval, including transfers still in progress.",
    },
    transfers: {
      label: "Verified transfers",
      format: (n) => String(n),
      note: "Each file counts once when its transfer finishes verification.",
    },
    activeMs: {
      label: "Transfer time",
      format: (ms) => duration(ms),
      note: "Time with at least one transfer receiving data. Overlapping transfers count once.",
    },
  };
  let range = "24h", metric = "bytes", limit = 4, lastRows = "", lastQueue = "";
  let lastSnapshot, featured, requestTarget, previousView;
  let focusCopy = false;
  let pendingAnswer = false;
  let frame = 0;
  function bytes(value) {
    if (!Number.isFinite(value)) return "—";
    const [divisor, unit] = value >= GiB
      ? [GiB, "GiB"]
      : value >= MiB
      ? [MiB, "MiB"]
      : value >= KiB
      ? [KiB, "KiB"]
      : [1, "B"];
    return number.format(value / divisor) + " " + unit;
  }
  function duration(ms) {
    if (!Number.isFinite(ms)) return "—";
    return ms > 0 && ms < 60000
      ? number.format(ms / 1000) + " s"
      : number.format(ms / 60000) + " min";
  }
  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }
  function artwork(el, id) {
    const art = covers.has(id) ? id : "custom";
    if (el.dataset.art === art) return;
    if (el.dataset.art) el.classList.remove("art-" + el.dataset.art);
    el.dataset.art = art;
    el.classList.add("art-" + art);
  }
  function element(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function setReading(node, value) {
    if (node.dataset.value === value) return;
    const first = !node.dataset.value;
    node.dataset.value = value;
    const [magnitude, unit] = value.split(" ");
    node.replaceChildren(document.createTextNode(magnitude));
    if (unit) node.append(" ", element("small", "metric-unit", unit));
    if (!first && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      node.animate([{ opacity: .7 }, { opacity: 1 }], { duration: 180 });
    }
  }

  function renderDeliveries(snap) {
    const rows = snap.recent.slice(0, limit);
    setText(
      $("receipts-tally"),
      snap.transfers === 1 ? "1 transfer" : snap.transfers + " transfers",
    );
    $("more-deliveries").hidden = snap.recent.length <= limit;
    const key = JSON.stringify(rows);
    if (lastRows === key) return;
    lastRows = key;
    const list = $("stats-deliveries");
    const focusedAt = list.contains(document.activeElement)
      ? document.activeElement.dataset.receipt
      : null;
    list.replaceChildren(...rows.map((r) => {
      const row = element("button", "receipt-row");
      row.type = "button";
      row.dataset.receipt = [r.id, r.index, r.at].join("-");
      const identity = element("span", "receipt-identity"), thumb = element("i", "receipt-thumb");
      artwork(thumb, r.id);
      thumb.setAttribute("aria-hidden", "true");
      const caption = element("span", "receipt-caption");
      caption.append(
        element("strong", "", r.title),
        element(
          "small",
          "",
          r.episode ? [r.episode, r.episodeTitle].filter(Boolean).join(" · ") : "Movie",
        ),
      );
      identity.append(thumb, caption);
      const t = element("time", "receipt-time", stamp.format(r.at));
      t.dateTime = new Date(r.at).toISOString();
      const compactTime = t.cloneNode(true);
      compactTime.className = "receipt-compact-time";
      caption.append(compactTime);
      const arrow = element("span", "receipt-arrow", "↗");
      arrow.setAttribute("aria-hidden", "true");
      row.append(
        identity,
        element("span", "receipt-bytes", bytes(r.bytes)),
        element("span", "receipt-duration", duration(r.activeMs)),
        t,
        arrow,
      );
      row.addEventListener("click", () => openCopy(r));
      return row;
    }));
    if (!rows.length) {
      list.append(element("p", "stats-empty", "No verified deliveries in this period."));
    }
    if (focusedAt) {
      Array.from(list.children).find((row) => row.dataset.receipt === focusedAt)?.focus({
        preventScroll: true,
      });
    }
  }
  function renderQueue(snap) {
    const active = snap.active, next = snap.next;
    featured = active[0] || snap.recent[0] || next;
    $("open-featured").hidden = !featured;
    setText(
      $("spotlight-heading"),
      active.length
        ? "Transferring now"
        : snap.recent.length
        ? "Latest delivery"
        : next
        ? "Missing copy"
        : "Transfer queue",
    );
    setText($("spotlight-title"), featured?.title || "All quiet");
    setText(
      $("spotlight-sub"),
      featured
        ? [
          featured.episode,
          featured.episodeTitle || (featured.kind === "movie" ? "Movie" : "Series"),
        ].filter(Boolean).join(" · ")
        : "",
    );
    artwork($("spotlight-art"), featured?.id);
    const status = $("stats-status");
    setText(status, active.length ? active.length + " active" : "Idle");
    status.classList.toggle("is-active", Boolean(active.length));
    const queue = $("stats-queue"),
      key = JSON.stringify(active.map((r) => [r.id, r.index, r.title, r.episode]));
    if (key !== lastQueue) {
      lastQueue = key;
      queue.replaceChildren(...active.map((r) => {
        const block = element("div", "transfer-line");
        const label = element("div", "transfer-line-head"),
          subject = element(
            "button",
            "transfer-link",
            r.title + (r.episode ? " · " + r.episode : ""),
          );
        subject.type = "button";
        subject.addEventListener("click", () => openCopy(r));
        label.append(subject, element("span", "transfer-percent"));
        const bar = element("progress", "transfer-progress");
        bar.max = 100;
        bar.setAttribute("aria-label", "Transfer progress for " + subject.textContent);
        block.append(label, bar, element("p", "transfer-caption"));
        return block;
      }));
    }
    active.forEach((r, i) => {
      const block = queue.children[i],
        pct = Number.isFinite(r.percent) ? Math.round(r.percent) : null;
      const labels = { queued: "Queued", verifying: "Verifying", downloading: "Receiving" };
      setText(
        block.querySelector(".transfer-percent"),
        pct === null ? (labels[r.phase] || "Pending") : pct + "%",
      );
      const bar = block.querySelector("progress");
      if (pct !== null) bar.value = pct;
      else bar.removeAttribute("value");
      setText(
        block.querySelector(".transfer-caption"),
        bytes(r.bytes) + " of " + bytes(r.totalBytes) + " · " + (labels[r.phase] || "Pending"),
      );
    });
    requestTarget = next;
    const showRequest = !active.length && Boolean(next);
    $("stats-request").hidden = !showRequest;
    if (showRequest) {
      const target = [next.title, next.episode].filter(Boolean).join(" · ");
      setText($("request-target"), target);
      $("request-copy").setAttribute("aria-label", "Request " + target);
    }
  }
  function paint() {
    if (page.hidden || document.hidden) return;
    const snap = api.snapshot(range);
    lastSnapshot = snap;
    setText(
      $("stats-window"),
      stamp.format(snap.start) + " — " +
        (new Date(snap.start).toDateString() === new Date(snap.end).toDateString()
          ? clock.format(snap.end)
          : stamp.format(snap.end)),
    );
    setReading($("received-value"), bytes(snap.bytes));
    setReading($("transfers-value"), String(snap.transfers));
    const missingDuration = snap.hasUnknownTime && !snap.activeMs;
    setText($("time-label"), snap.hasUnknownTime ? "Known transfer time" : "Transfer time");
    setReading($("time-value"), missingDuration ? "—" : duration(snap.activeMs));
    const points = snap.buckets.map((b) => ({ start: b.start, end: b.end, value: b[metric] }));
    const opts = metrics[metric];
    const peak = Math.max(0, ...points.map((p) => p.value));
    const unitStep = metric === "bytes"
      ? peak >= GiB ? GiB : peak >= MiB ? MiB : peak >= KiB ? KiB : 1
      : metric === "activeMs"
      ? (peak >= 60000 ? 60000 : 1000)
      : 1;
    const showTimeGap = metric === "activeMs" && missingDuration;
    $("history-chart").hidden = showTimeGap;
    $("unmeasured-time").hidden = !showTimeGap;
    if (!showTimeGap) {
      window.NightShiftChart.draw($("history-chart"), {
        points,
        range,
        label: opts.label,
        formatValue: opts.format,
        bars: metric === "transfers",
        unitStep,
        minimumStep: metric === "transfers" ? 1 : 0,
      });
    }
    setText(
      $("metric-description"),
      opts.note +
        (metric === "activeMs" && snap.hasUnknownTime
          ? " Older receipts with unknown duration are excluded."
          : "") +
        (snap.partialHistory ? " Only retained records are shown." : ""),
    );
    const coverage = Number.isFinite(snap.coveragePct)
      ? number.format(snap.coveragePct) + "%"
      : "—";
    setText($("coverage-value"), coverage);
    $("coverage-fill").style.width = (snap.coveragePct ?? 0) + "%";
    setText(
      $("coverage-detail"),
      snap.localCopies + " of " + snap.totalCopies + " cataloged copies on disk",
    );
    setText($("on-disk-size"), bytes(snap.localBytes) + " stored locally");
    renderQueue(snap);
    renderDeliveries(snap);
  }
  function schedulePaint() {
    if (page.hidden || frame || document.hidden) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  }
  function openCopy(row) {
    if (!row || !api.open(row.id, row.index)) return;
    focusCopy = true;
    location.hash = "library";
  }
  function setFilters() {
    page.querySelectorAll("[data-metric]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.metric === metric))
    );
    page.querySelectorAll("[data-range]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.range === range))
    );
  }
  function saveFilters() {
    $("stats-reply").hidden = true;
    const params = new URLSearchParams();
    if (range !== "24h") params.set("range", range);
    if (metric !== "bytes") params.set("metric", metric);
    history.replaceState(null, "", params.size ? "#stats?" + params : "#stats");
    setFilters();
    paint();
  }
  function route() {
    const [dest, query] = location.hash.slice(1).split("?"), showing = dest === "stats";
    const wasHidden = page.hidden;
    page.hidden = !showing;
    library.hidden = showing;
    document.body.classList.toggle("in-stats", showing);
    document.querySelector(".skip").href = showing ? "#stats-heading" : "#feature-title";
    const currentNav = showing ? "stats" : dest === "activity-section" ? "activity" : "library";
    document.querySelectorAll("[data-view]").forEach((a) => {
      if (a.dataset.view === currentNav) {
        a.setAttribute("aria-current", "page");
      } else a.removeAttribute("aria-current");
    });
    document.title = showing ? "Library stats · Night Shift" : "Night Shift · Hoardarr";
    if (showing) {
      if ($("stats-reply").dataset.view !== location.hash) $("stats-reply").hidden = true;
      const params = new URLSearchParams(query);
      const nextRange = params.get("range"), nextMetric = params.get("metric");
      const validatedRange = ["1h", "24h", "7d"].includes(nextRange) ? nextRange : "24h";
      if (range !== validatedRange) limit = 4;
      range = validatedRange;
      metric = Object.hasOwn(metrics, nextMetric) ? nextMetric : "bytes";
      setFilters();
      paint();
      if (wasHidden) {
        window.scrollTo(0, 0);
        if (previousView !== undefined) $("stats-heading").focus({ preventScroll: true });
      }
    } else if (previousView === "stats") {
      $("stats-reply").hidden = true;
      if (dest === "activity-section" || dest === "collection") $(dest).scrollIntoView();
      else window.scrollTo(0, 0);
      if (focusCopy) {
        $("feature-title").focus({ preventScroll: true });
        focusCopy = false;
      }
    }
    previousView = showing ? "stats" : "library";
  }
  page.querySelectorAll("[data-metric]").forEach((b) =>
    b.addEventListener("click", () => {
      metric = b.dataset.metric;
      saveFilters();
    })
  );
  page.querySelectorAll("[data-range]").forEach((b) =>
    b.addEventListener("click", () => {
      range = b.dataset.range;
      limit = 4;
      saveFilters();
    })
  );
  $("more-deliveries").addEventListener("click", () => {
    limit += 8;
    paint();
  });
  $("open-featured").addEventListener("click", () => openCopy(featured));
  document.querySelector(".skip").addEventListener("click", (event) => {
    event.preventDefault();
    $(page.hidden ? "feature-title" : "stats-heading").focus();
  });
  $("request-copy").addEventListener("click", () => {
    const target = requestTarget;
    if (target && api.request(target.id, target.index)) {
      $("receipt-status").textContent = "Requested " +
        [target.title, target.episode].filter(Boolean).join(" · ");
      paint();
      $("stats-queue").querySelector("button")?.focus({ preventScroll: true });
    }
  });
  document.addEventListener("nightshift:terminal", () => {
    if (!page.hidden) {
      history.pushState(null, "", "#library");
      route();
    }
  });
  document.addEventListener("nightshift:stats", schedulePaint);
  document.addEventListener("nightshift:showstats", () => {
    pendingAnswer = true;
  });
  document.addEventListener("nightshift:changed", ({ detail }) => {
    if (!pendingAnswer) return;
    pendingAnswer = false;
    setText($("stats-reply-time"), "Terminal · " + clock.format(Date.now()));
    setText($("stats-reply-text"), detail.reply);
    $("stats-reply").dataset.view = location.hash;
    $("stats-reply").hidden = false;
  });
  document.addEventListener("visibilitychange", schedulePaint);
  window.addEventListener("hashchange", route);
  window.addEventListener("pageshow", route);
  // Update window boundaries when browsing an otherwise idle appliance.
  setInterval(() => {
    if (!page.hidden && lastSnapshot) schedulePaint();
  }, 60000);
  route();
})();
