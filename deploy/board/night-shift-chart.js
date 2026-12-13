// Each mark spans one measured time bucket. The enclosing figure owns the units.
(() => {
  const charts = new WeakMap();
  const svgNS = "http://www.w3.org/2000/svg";
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const dayAndTime = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  const day = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric" });
  const times = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const preciseTimes = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
  let chartCount = 0;

  function element(name, attrs = {}, content) {
    const el = document.createElementNS(svgNS, name);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    if (content !== undefined) el.textContent = content;
    return el;
  }

  function mount(host) {
    const id = "ns-activity-chart-" + ++chartCount;
    const control = document.createElement("div");
    control.className = "ns-plot";
    control.tabIndex = 0;
    control.setAttribute("role", "slider");
    const svg = element("svg", { "aria-hidden": "true" });
    const defs = element("defs");
    const fill = element("linearGradient", {
      id: id + "-fill",
      x2: 0,
      y2: 1,
      gradientUnits: "objectBoundingBox",
    });
    fill.append(
      element("stop", { offset: "0%", "stop-color": "var(--hot)", "stop-opacity": ".46" }),
      element("stop", { offset: "100%", "stop-color": "var(--hot)", "stop-opacity": ".055" }),
    );
    defs.append(fill);
    const grid = element("g");
    const area = element("path", { fill: "url(#" + id + "-fill)" });
    const line = element("path", { class: "plot-trace" });
    const bars = element("g", { class: "plot-bars" });
    const ink = element("g");
    ink.append(area, line, bars);
    const cursor = element("g");
    const hairline = element("line", {
      stroke: "var(--muted)",
      "stroke-dasharray": "3 4",
      opacity: ".67",
    });
    const ring = element("circle", {
      r: 5,
      fill: "var(--panel)",
      stroke: "var(--hot)",
      "stroke-width": 2,
    });
    cursor.append(hairline, ring);
    svg.append(defs, grid, ink, cursor);
    const tooltip = document.createElement("div");
    tooltip.className = "plot-tip";
    tooltip.setAttribute("aria-hidden", "true");
    tooltip.hidden = true;
    const reading = document.createElement("strong");
    const period = document.createElement("span");
    tooltip.append(reading, period);
    control.append(svg, tooltip);
    host.replaceChildren(control);

    let options, bounds, selected = 0, inspecting = false, lastRange;
    function activePoint() {
      return options.points[selected];
    }
    function intervalCaption(point) {
      const fmt = options.range === "1h" ? preciseTimes : times;
      return fmt.formatRange(point.start, point.end);
    }
    function inspectPoint() {
      if (!bounds) return;
      const point = activePoint();
      const x = bounds.x((point.start + point.end) / 2);
      const y = bounds.y(point.value);
      control.setAttribute("aria-valuemax", options.points.length - 1);
      control.setAttribute("aria-valuenow", selected);
      const value = Number.isFinite(point.value)
        ? options.formatValue(point.value)
        : "No observation";
      const interval = intervalCaption(point);
      control.setAttribute("aria-valuetext", value + ", " + interval);
      for (const [key, v] of Object.entries({ x1: x, x2: x, y1: bounds.top, y2: bounds.bottom })) {
        hairline.setAttribute(key, v);
      }
      ring.setAttribute("cx", x);
      ring.setAttribute("cy", y);
      ring.setAttribute("r", inspecting ? 5 : 3.5);
      ring.style.display =
        Number.isFinite(point.value) && (inspecting || (!options.bars && point.value > 0))
          ? ""
          : "none";
      hairline.style.display = inspecting ? "" : "none";
      tooltip.hidden = !inspecting;
      if (!inspecting) return;
      reading.textContent = value;
      period.textContent = interval;
      const tipWidth = tooltip.offsetWidth, tipHeight = tooltip.offsetHeight;
      tooltip.style.left = Math.max(2, Math.min(bounds.width - tipWidth - 2, x - tipWidth / 2)) +
        "px";
      tooltip.style.top = (y - tipHeight - 13 > 0 ? y - tipHeight - 13 : y + 12) + "px";
    }
    function paint() {
      if (!options) return;
      const width = Math.floor(host.getBoundingClientRect().width);
      if (width < 1) return; // A hidden Stats view repaints when ResizeObserver sees its width.
      const compact = width < 520;
      const height = compact ? 177 : 213;
      const top = 15, bottom = height - 28;
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.setAttribute("height", height);
      const { points, formatValue } = options;
      if (!points.some((p) => Number.isFinite(p.value))) {
        bounds = null;
        grid.replaceChildren();
        ink.style.display = "none";
        cursor.style.display = "none";
        tooltip.hidden = true;
        control.tabIndex = -1;
        control.setAttribute("role", "img");
        for (
          const name of [
            "aria-keyshortcuts",
            "aria-valuemax",
            "aria-valuenow",
            "aria-valuetext",
            "aria-valuemin",
          ]
        ) control.removeAttribute(name);
        control.setAttribute("aria-label", "No transfer observations in this range");
        grid.append(
          element("text", { class: "tick-label", x: 4, y: bottom - 12 }, "No observations"),
        );
        return;
      }
      ink.style.display = "";
      cursor.style.display = "";
      control.tabIndex = 0;
      control.setAttribute("role", "slider");
      control.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight Home End");
      control.setAttribute("aria-label", options.label + " by time interval");
      control.setAttribute("aria-valuemin", "0");
      let peak = points.findIndex((p) => Number.isFinite(p.value));
      for (let i = 1; i < points.length; i++) if (points[i].value > points[peak].value) peak = i;
      if (!inspecting) selected = peak;
      selected = Math.max(0, Math.min(selected, points.length - 1));
      const max = points[peak].value;
      const unit = options.unitStep || 1;
      const approx = Math.max(max / 3 / unit, Number.EPSILON);
      const magnitude = 10 ** Math.floor(Math.log10(approx));
      const niceStep = max
        ? [1, 2, 2.5, 5, 10].find((n) => n * magnitude >= approx - Number.EPSILON * magnitude) *
          magnitude * unit
        : unit;
      const quantum = options.minimumStep || 0;
      const step = quantum ? Math.max(1, Math.ceil(niceStep / quantum)) * quantum : niceStep;
      const ceiling = Math.max(1, Math.ceil(max / step)) * step;
      const tickFormat = options.tickFormat || formatValue;
      const axisWidth = Math.max(
        35,
        Math.max(tickFormat(ceiling).length, tickFormat(step).length) * 6.6 + 7,
      );
      const left = 4, right = Math.max(left + 1, width - axisWidth - 8);
      const start = points[0].start, end = points.at(-1).end;
      const x = (t) => left + (t - start) / Math.max(1, end - start) * (right - left);
      const y = (v) => bottom - (v / ceiling) * (bottom - top);
      bounds = { x, y, top, bottom, width, left, right, start, end };
      const design = [];
      for (let i = 0; i <= Math.round(ceiling / step); i++) {
        const value = i * step, cy = y(value);
        design.push(
          element("line", {
            class: i ? "plot-rule" : "plot-axis",
            x1: left,
            x2: right,
            y1: cy,
            y2: cy,
            "stroke-dasharray": i ? "2 5" : "none",
          }),
          element("text", { class: "tick-label", x: right + 7, y: cy + 3 }, tickFormat(value)),
        );
      }
      const tickCount = width < 350 ? 2 : compact ? 3 : 5;
      for (let i = 0; i < tickCount; i++) {
        const time = start + (end - start) * i / (tickCount - 1);
        const cx = x(time);
        const isEdge = i === 0 || i === tickCount - 1;
        const timeFormat = options.range === "7d"
          ? day
          : isEdge && options.range === "24h"
          ? dayAndTime
          : clock;
        design.push(
          element("text", {
            class: "tick-label",
            x: cx,
            y: height - 5,
            "text-anchor": i === 0 ? "start" : i === tickCount - 1 ? "end" : "middle",
          }, timeFormat.format(time)),
        );
      }
      for (let i = 0; i < points.length; i++) {
        if (points.length > 45 && i % 2) continue;
        const cx = x(points[i].start);
        design.push(
          element("line", { class: "plot-axis", x1: cx, x2: cx, y1: bottom + 3, y2: bottom + 6 }),
        );
      }
      grid.replaceChildren(...design);
      line.style.display = area.style.display = options.bars ? "none" : "";
      bars.style.display = options.bars ? "" : "none";
      if (options.bars) {
        bars.replaceChildren(
          ...points.filter((p) => Number.isFinite(p.value)).map((point) => {
            const width = x(point.end) - x(point.start);
            const gap = Math.min(5, width * .24);
            const top = y(point.value);
            return element("rect", {
              x: x(point.start) + gap / 2,
              y: top,
              width: width - gap,
              height: bottom - top,
            });
          }),
        );
      } else {
        // Break the trace where no counters were sampled, including restarts and outages.
        let trace = "", fill = "", first = 0, last = 0, segment = "";
        for (const p of points) {
          if (Number.isFinite(p.value)) {
            if (!segment) first = x(p.start);
            last = x(p.end);
            segment += (segment ? "L" : "M") + x(p.start) + " " + y(p.value) + "H" + last;
          } else if (segment) {
            trace += segment;
            fill += segment + "V" + bottom + "H" + first + "Z";
            segment = "";
          }
        }
        line.setAttribute("d", trace + segment);
        area.setAttribute("d", fill + (segment ? segment + "V" + bottom + "H" + first + "Z" : ""));
      }
      inspectPoint();
    }
    function trackPointer(e) {
      if (!bounds) return;
      const rect = svg.getBoundingClientRect();
      const t = bounds.start +
        (e.clientX - rect.left - bounds.left) / (bounds.right - bounds.left) *
          (bounds.end - bounds.start);
      const i = options.points.findIndex((p) => t < p.end);
      selected = i < 0 ? options.points.length - 1 : i;
      inspecting = true;
      inspectPoint();
    }
    control.addEventListener("pointermove", trackPointer);
    control.addEventListener("pointerdown", trackPointer);
    control.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "touch" || control.matches(":focus-visible")) return;
      inspecting = false;
      paint();
    });
    control.addEventListener("focus", () => {
      inspecting = true;
      inspectPoint();
    });
    control.addEventListener("blur", () => {
      inspecting = false;
      paint();
    });
    control.addEventListener("keydown", (e) => {
      if (!bounds) return;
      const last = options.points.length - 1;
      switch (e.key) {
        case "ArrowLeft":
        case "ArrowDown":
          selected--;
          break;
        case "ArrowRight":
        case "ArrowUp":
          selected++;
          break;
        case "Home":
          selected = 0;
          break;
        case "End":
          selected = last;
          break;
        default:
          return;
      }
      e.preventDefault();
      inspecting = true;
      selected = Math.max(0, Math.min(last, selected));
      inspectPoint();
    });
    new ResizeObserver(paint).observe(host);
    let outgoing;
    return (next) => {
      const changed = lastRange !== next.range || options?.label !== next.label;
      if (changed) {
        outgoing?.remove();
        outgoing = null;
        ink.getAnimations().forEach((a) => a.cancel());
        if (bounds && !reducedMotion.matches && !document.hidden) {
          const previous = ink.cloneNode(true);
          ink.before(previous);
          outgoing = previous;
          const fade = previous.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: 150,
            easing: "ease-out",
            fill: "forwards",
          });
          fade.onfinish = () => previous.remove();
        }
        inspecting = control.matches(":focus-visible");
        selected = 0;
      }
      options = next;
      paint();
      if (changed && lastRange && !reducedMotion.matches && !document.hidden && ink.animate) {
        ink.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
      }
      lastRange = next.range;
    };
  }

  window.NightShiftChart = {
    draw(host, options) {
      if (!charts.has(host)) charts.set(host, mount(host));
      charts.get(host)(options);
    },
  };
})();
