import { artwork, dimPoster } from "./posters.mjs";
import { filmGrid, geometry } from "./layout.mjs";
import {
  filmstrip,
  frame,
  gauge,
  keycaps,
  pipeline,
  progress,
  queue,
  selected,
} from "./widgets.mjs";
import { cells, Screen, shorten, split, wrap } from "./screen.mjs";
import { opening } from "./art.mjs";
import { currentWindow } from "./shared.mjs";
import {
  canConfirm,
  currentHunt,
  events,
  findMatches,
  full,
  hidden,
  huntOrder,
  isEditor,
  liveSample,
  menu,
  mode,
  movie,
  names,
  options,
  reading,
  releases,
  rows,
  stages,
  state,
  title,
  top,
  windowCard,
} from "./model.mjs";
const active = "//7",
  edge = "edge//1",
  key = "ice",
  rule = "shadow",
  ok = "mint",
  warn = "warn";
const label = (id) => (id === "friday" ? "Friday rule" : title(id));
const pad = (s, w) => String(s).padStart(w);
function horizon(s, x, y, to, focus) {
  let span = to - x;
  s.put(x, y, "━".repeat(span), rule);
  s.put(x, y, "━━━╸ Agent ╺", focus ? "ice//4" : "edge", span);
  s.put(x + Math.floor(span / 2) - 1, y, "▀▄▀", edge);
  if (!focus && span > 45) s.put(x + 12, y, "━━━━━━", edge);
}
function chrome(s, m, g) {
  let { w, h } = s,
    { wide, small, left, right, line, bottom } = g,
    r = m.route,
    n = names[r.place],
    count = r.marks.length + " marked",
    miss = hidden(m).length;
  let live = m.shared || m.ready ? m.fresh : "Checking";
  if (m.shared && small) live = live.replace(/(\d\d:\d\d):\d\dZ$/, "$1Z");
  const dated = m.shared ? live !== "Current" : m.preset === "offline";
  for (let i = 0; i < h; i++) s.put(w - 1, i, "│", rule);
  for (const [i, c] of [..."HOARDARR"].entries()) {
    s.put(
      1 + i,
      0,
      c,
      ["chrome", "lavender", "ice", "ice", "lavender", "violet", "edge", "rose"][i] + "/sky/1",
    );
  }
  s.put(small ? 10 : 11, 0, "▀▄▀", key);
  s.put(
    small ? 15 : 18,
    0,
    m.installed
      ? (m.shared.paged ? "Paged" : m.owner ? "Library" : "Read only")
      : m.shared
      ? small
        ? m.shared.paged
          ? w - 3 - live.length < 26 ? "Paged" : "Demo Paged"
          : dated
          ? "Demo"
          : m.commands
          ? (r.place >= 2 ? "Demo  Library" : "Demo  Episode")
          : "Demo  Read only"
        : m.shared.paged
        ? "Demo  Paged · RO"
        : m.commands
        ? (r.place >= 2 ? "Demo  Library" : "Demo  Episode")
        : "Demo  Read only"
      : "Demo" + (small ? "  " + n : " 18 DEC  " + (r.place === 1 ? "21:32" : "21:30")),
    key,
  );
  let summary = miss || (wide && r.marks.length)
    ? count + "    " + miss + " hidden    "
    : r.place === 0 && m.preset === "friday" && !m.d.receipt
    ? "2 arrived   1 question   "
    : "";
  if (m.shared) {
    const p = r.window;
    summary = p && !small ? p.titles + " titles  " + p.decisions + " review  " : "";
    if (m.shared.samples.has(p?.lead?.hash) && !small) {
      const lead = m.shared.samples.get(p.lead.hash);
      const code = p.lead.title.match(/E[0-9]+$/)?.[0] || p.lead.key || "Queue";
      const pct = lead.percent + "%";
      // A catalog refresh does not expire a separately observed transfer.
      // Keep both labels visible, even when there is no room for counts.
      if (liveSample(m, lead) && (!dated || live.startsWith("Stale"))) {
        const meter = (dated ? "Live " : "") + code + " " + pct + "  ";
        summary = meter + (meter.length + summary.length + live.length <= w - 37 ? summary : "");
      }
    }
    if (wide && summary) summary += " ";
    if (summary.length + live.length > w - 37) summary = p && !small ? p.titles + " titles   " : "";
  }
  s.put(
    w - 3 - live.length - (small ? 0 : summary.length),
    0,
    (small ? "" : summary) + live,
    dated ? warn : ok,
  );
  if (wide) {
    const route = r.seed
      ? n + " / Like " + (r.seed === "m-4001" ? "The Snow Line" : title(r.seed))
      : r.strip
      ? n + " / Filmstrip"
      : n;
    s.put(44, 0, shorten(route, Math.min(right - 45, w - 49 - live.length - summary.length)), "");
    if (miss && !m.shared) {
      s.put(w - 3 - live.length - miss.toString().length - 11, 0, miss + " hidden", warn);
    }
  }
  const rich = !m.plain && !m.ascii && !m.ssh && m.color !== "mono";
  if (rich && wide) {
    // Finish the intro's horizon in the title bar.
    ["violet", "edge", "rose", "sun"].forEach((tone, i) => s.put(38 + i, 0, "╱", tone + "//1"));
    const start = w - 3 - live.length;
    s.put(start - 2, 0, "●", dated || !m.ready ? warn : ok);
    s.put(start, 0, live, dated || !m.ready ? "warn//1" : "mint//1");
  }
  s.put(0, 1, "─".repeat(right), rule);
  if (left) s.put(left - 1, 1, "┬", rule);
  s.put(left + 1, 1, " " + (wide && r.place === 1 ? "Results" : n) + " ", "//4");
  if (!wide) {
    s.put(right - count.length - 2, 1, " " + count + " ", key);
    s.put(right, 1, "─", rule);
  }
  if (left) {
    names.forEach((name, i) => {
      let y = i + 3;
      s.target(0, y, left - 1, 1, { place: i });
      if (i === r.place) s.put(0, y, "▌", edge);
      s.put(
        1,
        y,
        i + 1 + " " + name,
        m.focus === 3 && m.place === i ? active : i === r.place ? "ice/sky/4" : "",
      );
      if (rich && !(m.focus === 3 && m.place === i)) {
        if (i === r.place) {
          s.put(1, y, "" + (i + 1), "sky/edge/1");
          s.put(2, y, (" " + name).padEnd(left - 4), "chrome/dusk/1");
        } else s.put(1, y, "" + (i + 1), "lavender//1");
      }
      if (m.shared && r.window && i >= 3) {
        s.put(left - 4, y, String(i === 3 ? r.window.transfers : r.window.decisions), warn, 3);
      }
      if (!m.shared && i >= 3 && m.preset !== "empty") {
        s.put(left - 4, y, i === 3 ? "1" : String(rows(m, { place: 4, filter: "" }).length), warn);
      }
    });
    if (m.shared) {
      const p = r.window;
      s.put(1, 9, "CATALOG", key);
      if (p) {
        s.put(2, 10, p.unread + " unread", "", left - 3);
        s.put(2, 11, p.total + " results", "", left - 3);
        if (wide) {
          s.put(1, 14, "READING · UTC", key);
          s.put(2, 15, p.observedAt.slice(0, 10));
          s.put(2, 16, p.observedAt.slice(11, 19));
          s.put(2, 18, count, key);
          s.put(2, 19, miss + " hidden", miss ? warn : "");
        }
      }
    } else {
      s.put(1, 9, wide ? "COLLECTIONS" : "Collections", key);
      s.put(3, 10, wide ? "Friday" : "Snowbound");
      s.put(3, 11, wide ? "Snowbound" : "Friday");
      if (wide) {
        s.put(3, 12, "Saved     9");
        s.put(1, 14, "SOURCES", key);
        ["Store", "Guide", "Feed"].forEach((name, i) =>
          s.put(
            3,
            15 + i,
            name.padEnd(10) + ((r.sources ?? 3) > i ? (i === 2 ? "?" : "✓") : "…"),
            i === 2 ? warn : ok,
          )
        );
        [rows(m).length + " matches", count, miss + " hidden"].forEach((v, i) =>
          s.put(
            1,
            19 + i,
            v,
            !rich || !i
              ? key
              : i === 2 && miss
              ? warn
              : i === 1 && r.marks.length
              ? "mint"
              : "lavender",
          )
        );
      }
    }
  }
  if (!small && (m.shared || !(w === 80 && h === 24 && r.place === 0))) {
    const lit = !top(m) && m.focus === 0;
    const edge = lit ? "edge" : "shadow";
    s.put(left - 1, 1, "┬", edge);
    for (let y = 2; y < g.end; y++) s.put(left - 1, y, "│", edge);
    s.put(
      left + 1,
      1,
      " " + (wide && r.place === 1 ? "Results" : n) + " ",
      lit ? "sky/edge/1" : "ice",
    );
    if (r.place <= 2 && m.preset !== "empty" && !m.plain) {
      if (!wide) s.put(1, 12, r.strip ? "b List" : "b Filmstrip", "ice//1");
    }
  }
  if (rich && left) {
    const room = g.end - (wide ? 22 : 13);
    if (room >= 6) artwork(s, "sunset", 0, g.end - Math.min(room, 8), left - 1, Math.min(room, 8));
  }
  if (wide) { for (let y = 1; y < bottom; y++) s.put(right, y, "│", rule); }
  horizon(s, wide ? right + 1 : 0, line, w - 1, m.focus === 1);
  if (!small) s.put(0, bottom, "─".repeat(w - 1), rule);
  if (wide) {
    s.put(right, bottom, "┴", rule);
    if (!top(m) && !m.plain) {
      frame(
        s,
        0,
        bottom,
        w,
        h - bottom - 1,
        "Prompt",
        m.focus === 2 ? "Enter to type" : "a Ask",
        m.focus === 2,
      );
      const context = m.draft?.ed.value?.replaceAll("\n", " ") ||
        (r.marks.length
          ? "Selected · " + r.marks.map(title).join("  +  ")
          : m.shared
          ? state(m, r.id) || n
          : m.ready && movie(r.id)[1]
          ? "Mystery   /   " + movie(r.id)[3] + "    ·    " + movie(r.id)[2] + " min"
          : n);
      s.put(2, bottom + 1, "› " + shorten(context, w - 6), m.focus === 2 ? selected : "");
    }
  }
}
function comparison(s, m, x, y, width, end) {
  let r = m.route,
    [a, b] = r.marks.slice(2 * r.page, 2 * r.page + 2);
  let [l, v] = [a, b].map((id) => movie(id));
  let names = [
    "COMPARE MARKS",
    "Film",
    "Length",
    "Genre",
    "Second genre",
    "US home release",
    "Library",
    "Release estimate",
  ];
  if (m.shared) {
    names = ["COMPARE MARKS", "Title", "Year", "Catalog ID", "Status", "Delivered", "Episode", ""];
  }
  function column(id, f, n) {
    if (m.shared) {
      const row = windowCard(m.route.window, id);
      if (!row) return [n, title(id), "", "", "Not in view", "", "", ""];
      return [
        n,
        row.title,
        String(row.year || "?"),
        row.key || "?",
        state(m, id),
        row.delivered?.slice(0, 10) || "—",
        row.subtitle || "—",
        "",
      ];
    }
    return [
      n,
      f[0] || "",
      f[2] ? f[2] + " min" : "?",
      "Mystery",
      f[3] || "?",
      id === "radio" ? "2026-11-08" : "Unknown",
      id === "visitor" ? "Two matches" : f[4]?.startsWith("✓") ? "Here" : "No record",
      id === "radio" ? "2.4 GiB" : "Unknown",
    ];
  }
  let aa = column(a, l, "A"),
    bb = column(b, v, "B");
  let col = width >= 58 ? 18 : 13,
    cell = Math.floor((width - col - 2) / 2);
  names.forEach((name, i) => {
    if (y + i >= end) return;
    s.put(x, y + i, name, i ? "" : key, col);
    for (let [j, t] of [aa[i], bb[i]].entries()) {
      s.put(x + col + j * cell, y + i, pad(shorten(t, cell - 1), cell), i ? "" : key);
    }
  });
  if (b === "visitor" && y + 9 < end) {
    s.put(x, y + 9, "B needs an identity before acquisition.", "warn");
  }
  if (y + 10 < end && a === "radio") s.put(x, y + 10, "A can go ahead.");
  if (!m.plain) {
    for (let [i, id] of [a, b].entries()) {
      const columnX = x + col + i * cell,
        tone = i ? "edge" : "ice";
      s.put(columnX, y, " ".repeat(cell - 1), i ? "sky/edge" : "sky/ice");
      s.put(columnX + 1, y, i ? "B" : "A", i ? "sky/edge/1" : "sky/ice/1");
      for (let j = 1; j < 8 && y + j < end; j++) s.put(columnX, y + j, "│", tone);
      const minutes = movie(id)[2];
      if (minutes && cell >= 18) {
        gauge(s, columnX + 2, y + 2, cell - 11, minutes / 120, -1, ["shadow", "violet", tone]);
      }
    }
  }
}
function listing(s, m, g) {
  let { left, right, wide, small, end } = g,
    r = m.route,
    x = left + 3,
    y = 2,
    a = rows(m),
    width = right - x;
  const header = (str, attr = key) => {
    if (y < end) s.put(x, y++, shorten(str, width), attr, width);
  };
  if (!m.ready && m.shared) return header(m.fresh + " · no reading yet", warn);
  if (!m.ready) return header("Checking library · no reading yet", warn);
  if (m.shared && r.window && !small && r.place !== 3 && r.place !== 0 && !r.strip) {
    const p = r.window,
      at = p.ids.indexOf(r.id);
    header(
      (r.place === 0
        ? "ARRIVALS  /  QUEUE  /  REVIEW"
        : names[r.place].toUpperCase() + (r.q ? " · " + r.q : "")) +
        (at >= 0 ? "    " + (p.start + at + 1) + " / " + p.total : ""),
    );
  }
  if (r.place === 0) {
    if (m.preset === "quiet") header("Nothing new since Dec 11 · no decisions · checked 20:52");
    if (m.preset === "empty") header("No titles yet. What belongs here?");
    if (m.preset === "busy") {
      header("Since Dec 11 · 326 changes · 43 arrivals · 6 choices · 8 active");
    }
  }
  if (!m.shared && r.place === 1 && !small) {
    header(
      r.show
        ? "SHOW MARKS"
        : (r.seed
          ? "LIKE " + (r.seed === "m-4001" ? "THE SNOW LINE" : title(r.seed).toUpperCase())
          : "EXPLORE") +
          (r.refine ? "    <90 min    Stranger genres" : r.q ? " / " + r.q : ""),
    );
    if (wide && (!r.strip || r.compare || m.plain)) {
      header("Title                             Year    Min   Match");
    }
  }
  if (r.filter || r.short || r.second) header("Filter · " + r.filter + " · F Clear");
  if (!a.length && m.shared && m.fresh !== "Current") {
    return header("No current reading · " + m.fresh, warn);
  }
  if (m.shared && (r.filter || top(m)?.kind === "Filter") && !a.length) {
    return header("No matches in loaded rows · F Clear", key);
  }
  if (!a.length && m.shared && r.id) return header("No longer here · Back / Choose another", warn);
  if (!a.length) {
    return header(
      r.sources === 0 ? "Checking Store and Guide…" : "No matches · / Find   F Clear",
      warn,
    );
  }
  if (r.id && !a.includes(r.id)) {
    header(
      m.shared && r.window?.ids.includes(r.id)
        ? "Selection outside filter · F Clear"
        : "No longer here · Back / Choose another",
      warn,
    );
  }
  const classic = r.place === 0 &&
    !small &&
    (m.shared || ["friday", "offline"].includes(m.preset)) &&
    !r.sort &&
    !r.filter &&
    !m.d.receipt;
  let compare = r.compare && r.marks.length > 1;
  if (!m.plain && r.strip && !compare && a.includes(r.id) && end - y >= 4) {
    filmstrip(s, m, a, left + 1, y, right - left - 2, end - y);
    return;
  }
  if (!m.plain && r.place === 3 && !compare && !small && end - y >= 5) {
    queue(s, m, a, left, y, right - left, end);
    return;
  }
  if (compare && !wide) {
    for (let i = 2; i < (small ? s.h - 3 : end); i++) s.put(0, i, " ".repeat(s.w - 1));
    return comparison(s, m, 2, 2, s.w - 4, small ? s.h - 3 : end);
  }
  function row(id, y) {
    if (y < end) s.target(left, y, right - left, 1, { id });
    let [name, year, min] = movie(id),
      status = state(m, id);
    if (!name) name = label(id);
    let current = id === r.id;
    const focused = current && !m.focus && !top(m);
    const stripe = focused && wide && !m.plain;
    if (stripe) s.put(left, y, " ".repeat(right - left), "chrome/dusk");
    if (current) s.put(left, y, "›", stripe ? "edge/dusk/1" : focused ? edge : "ice");
    if (r.marks.includes(id)) s.put(left + 1, y, m.ascii ? "x" : "✓", key);
    let col = wide ? 34 : 33;
    if (small) {
      name = full(id);
      col = width - Math.min(18, status.length) - 1;
    }
    if (!year && id !== "visitor" && !status) col = width;
    let nameText = shorten(name, Math.max(5, col - 1));
    s.put(x, y, nameText, focused ? selected : current ? "ice//4" : "", width);
    if (!small && (year || id === "visitor")) {
      s.put(x + col, y, year || "----", stripe ? "chrome/dusk" : "");
      if (!m.shared) {
        s.put(
          x + col + 7,
          y,
          pad(min || "?", 3) + (wide || !min ? "" : "m"),
          stripe ? "chrome/dusk" : "",
        );
      }
    }
    let pos = small ? x + col : x + col + (m.shared ? 6 : wide ? 14 : 15);
    if (id === "radio" && !small && m.d.pin && !m.d.block) {
      status = ["Submitting", "↓ 64%", "↓ 99%", "100% Seed", "Copy ready", "Checking", "✓ 00:14"][
        m.d.stage
      ];
    }
    s.put(
      pos,
      y,
      shorten(status, right - pos),
      (status.startsWith("✓") ? ok : status.includes("?") ? warn : key) + (stripe ? "/dusk" : ""),
      right - pos,
    );
    if (
      m.arrival !== undefined && id === "radio" && m.now - m.arrival < 240 && m.mode !== "Still"
    ) {
      s.put(pos - 1, y, "*", ok);
    }
  }
  if (classic && !compare) {
    const groups = [
      [
        "arrived",
        m.shared
          ? "ARRIVED"
          : wide
          ? "ARRIVED SINCE FRI 11 DEC          Year   Time   Verified"
          : "ARRIVED SINCE FRI 11 DEC         Year   Time    Verified",
        ["snow", "quay"],
      ],
      ["flight", "IN FLIGHT", ["ferry"]],
      ["decision", "YOUR CALL", ["orchard"]],
      ["library", "LIBRARY", []],
    ].map(([section, heading, fixture]) => ({
      section,
      heading,
      ids: m.shared
        ? a.filter((id) => {
          const item = windowCard(r.window, id);
          return (item?.section ??
            (item?.phase === "decision" ? "decision" : item?.recent ? "arrived" : "flight")) ===
            section;
        })
        : fixture,
    })).filter((group) => group.ids.length);
    const artRows = m.shared && !m.plain && !m.ascii && end >= 26 ? 9 : 0;
    const capacity = Math.max(1, end - y - groups.length * 2 + 1 - artRows);
    const counts = groups.map(() => 0);
    for (let n = 0; n < capacity; n++) {
      const next = counts.reduce(
        (best, count, idx) =>
          count < groups[idx].ids.length && (best < 0 || count < counts[best]) ? idx : best,
        -1,
      );
      if (next < 0) break;
      counts[next]++;
    }
    for (const [i, group] of groups.entries()) {
      header(group.heading, group.section === "decision" ? warn : key);
      const start = Math.max(0, group.ids.indexOf(r.id) - counts[i] + 1);
      for (const id of group.ids.slice(start, start + counts[i])) row(id, y++);
      y++;
    }
    const stripY = Math.max(14, y + 1);
    if (end - stripY >= 8 && !m.plain && (m.shared ? !m.ascii : !m.ssh)) {
      const media = m.shared ? a.filter((id) => windowCard(r.window, id)?.key) : a;
      if (media.length) filmstrip(s, m, media, left + 1, stripY, right - left - 2, end - stripY);
    }
    if (!m.shared && end > 12) {
      const help = r.id === "ferry"
        ? "4 Queue    i Transfer details"
        : r.id === "orchard"
        ? "5 Review    i Compare sources"
        : wide
        ? "v Receipt    + More like this    - Less like this"
        : "2 new copies    v Open file    + More like this    - Less";
      s.put(x, 12, help, key, width);
      if (!m.plain) {
        keycaps(s, 12, x + (help.startsWith("2 new") ? "2 new copies    ".length : 0), right);
      }
    }
    return;
  }
  let max = compare ? end - 13 : end - (r.sources !== undefined && !small ? 1 : 0);
  let capacity = Math.max(1, max - y),
    offset = Math.max(0, a.indexOf(r.id) - capacity + 1);
  a.slice(offset, offset + capacity).forEach((id, i) => row(id, y + i));
  if (r.sources !== undefined && !small) {
    s.put(
      x,
      max,
      [
        "Checking sources",
        "Store answered · waiting for Guide",
        "2 sources answered · f Edit filters · F Clear",
        "2 sources answered · Feed timed out · f Edit",
      ][r.sources],
      key,
      width,
    );
  }
  if (compare) comparison(s, m, x, end - 11, width, end);
}
function transferEvidence(row, sample) {
  if (
    row?.evidence === "Awaiting verification" && sample && !sample.stale && !sample.seed &&
    sample.percent < 100
  ) {
    return sample.status === "paused"
      ? "Partial download · inspect before resuming"
      : "Partial download · no copy yet";
  }
  return row?.evidence;
}
function evidence(m, id) {
  if (m.shared) {
    const row = windowCard(m.route.window, id);
    if (!row) return ["No longer here · Back / Choose another"];
    return [
      transferEvidence(row, reading(m, id)),
      row.subtitle,
      row.key ? "Catalog · " + row.key : "Catalog question",
      row.delivered ? "Delivery · " + row.delivered : "",
      m.route.window ? "Read · " + m.route.window.observedAt : "",
      m.fresh + " · read only",
    ].filter(Boolean);
  }
  if (id === "snow") {
    return [
      "Friday rule · short mysteries · Fri 10:00",
      "Picked 10:03 EST · Black Ice + on Dec 4",
      "Guide · Mystery · 88 minutes · 2019",
      "Store · US home release",
      "Receipt · Fri 18:36 · 2.1 GiB simulated",
    ];
  }
  if (id === "radio") {
    return [
      "Mystery like The Snow Line, plus fantasy.",
      "Guide · 1986 · 81 min · Store US 2026-11-08",
      "You asked for short films and marked Black Ice +.",
      m.d.pin
        ? "Choice " + m.d.key + " · " + m.d.pin
        : "Pier · NORTH has 42 seeders · SOUTH saves 0.6 GiB",
      m.d.retained ? "TIDE · 384 MiB retained separately" : "",
    ];
  }
  if (id === "visitor") {
    return [
      "Two films share that title.",
      "Years differ across sources.",
      "Which did you mean?",
      "",
      "1978  ·  M. Ives   ·  78m",
      "2003  ·  R. Holt   ·  81m",
      "Leave for later",
    ];
  }
  if (id === "paper") {
    return [
      "Owner pause · Dec 17 20:01 · 384 MiB kept",
      m.d.resumed
        ? "Resumed"
        : m.now - m.checked <= 15000
        ? "VPN checked · : Resume"
        : ": Check transfer again before Resume",
    ];
  }
  if (id === "quay" && m.preset === "busy") {
    return [
      "9 episodes · 2 need numbering",
      "S01E04 · Guide conflicts with Store",
      "S01E05 · Tide Tables · aired Dec 17",
    ];
  }
  if (id === "orchard") {
    return ["Two episodes share that number.", "Guide and Store disagree · no automatic match."];
  }
  if (id === "ferry" && m.preset === "offline") {
    return [
      "Last Ferry · pause source unknown",
      "Last growth 21:04 · 384 MiB / 600 MiB",
      "Reconnecting. Resume needs a fresh check.",
    ];
  }
  if (id === "ferry") {
    return ["Last Ferry · 64% · +16 MiB in 4s", "Seen 2s ago · waiting for verification"];
  }
  if (!movie(id)[1]) {
    return [
      m.ready
        ? "I have no votes yet. Pick a genre or give me one film."
        : "Checking library · no reading yet",
    ];
  }
  return ["Guide · Mystery / " + movie(id)[3] + " · " + movie(id)[2] + " min", state(m, id)];
}
function meter(m) {
  let n = m.d.stage === 2 ? 99 : 64,
    units = Math.floor((n * 20 * 8) / 100);
  return (
    "█".repeat(units >> 3) +
    (" ▏▎▍▌▋▊▉"[units % 8] || "") +
    "░".repeat(19 - (units >> 3)) +
    " " +
    n +
    "%"
  );
}
function findPreview(s, m, g, x, y, w) {
  const ids = findMatches(m, top(m)),
    count = ids.length;
  const field = top(m);
  const label = m.shared
    ? field.ed.value.trim().length > 300
      ? "Search limit · 300 characters"
      : field.error || (m.shared.status && !count)
      ? "Search unavailable"
      : field.window?.q !== field.ed.value.trim()
      ? "Searching…"
      : field.window.total +
        (m.fresh === "Current" && currentWindow(m, field.window) ? " " : " saved ") +
        (field.window.total === 1 ? "match" : "matches")
    : count === 0
    ? "No local matches"
    : count === 1
    ? "1 local match"
    : count + " local matches";
  const art = !m.ascii && !m.plain && !m.ssh && !g.small;
  const limit = g.wide ? g.bottom : s.h - 4;

  if (!count) {
    s.put(x, y, label, warn);
    if (!m.shared || label === "0 matches") s.put(x, y + 1, "Try a title or year", key);
    return;
  }
  const step = g.wide && art ? Math.max(7, Math.min(12, Math.floor((limit - y - 1) / count))) : 1;
  const inset = art && !g.wide ? 23 : 0;
  if (inset) artwork(s, ids[0], x, y, 21, 5);
  s.put(x + inset, y, label, "ice//1");
  if (!g.small && (step > 1 || count > 1)) s.put(x + w - 15, y, "Tab Suggestions", key);
  // Keep repeated broad/narrow edits cheap on a slow link. Tab retains every match.
  const capacity = Math.min(m.ssh ? 3 : count, Math.floor((limit - y - 1) / step));
  ids.slice(0, capacity).forEach((id, i) => {
    const row = y + 1 + i * step;
    if (step > 1) {
      artwork(s, id, x, row, w, step - 3);
      s.put(x, row + step - 3, shorten(full(id), w), "//1");
      const [, , minutes, genre] = movie(id);
      s.put(
        x,
        row + step - 2,
        m.shared
          ? state(m, id, field.window)
          : minutes
          ? genre + " · " + minutes + " min"
          : "Check ID",
        minutes ? "lavender" : warn,
      );
    } else {
      const minutes = movie(id)[2];
      const runtime = m.shared
        ? windowCard(field.window, id)?.key || "—"
        : minutes
        ? minutes + " min"
        : "Check ID";
      s.put(x + inset, row, shorten(full(id), w - inset - 10), i === 0 ? "//1" : "");
      s.put(x + w - 8, row, runtime.padStart(8), minutes ? "lavender" : warn);
      if (count === 1 && !g.small && minutes) {
        s.put(x + inset, row + 1, "Mystery · " + movie(id)[3], "lavender");
        s.put(x + inset, row + 3, "Enter Search   Tab Suggestions", key);
        if (!m.plain && !m.ascii) keycaps(s, row + 3, x + inset, w + x);
      }
    }
  });
}
function desk(s, m, g) {
  const { wide, small, line, right, bottom } = g,
    d = m.d,
    id = m.route.id;
  let x = wide ? right + 2 : 1,
    y = line + 1,
    w = s.w - x - 2;
  function put(i, text, style = "") {
    if (y + i < bottom) s.put(x, y + i, shorten(text, w), style, w);
  }
  if (
    top(m)?.kind === "Find" &&
    top(m).ed.value.trim() &&
    m.ready &&
    !currentHunt(m) &&
    m.preset !== "empty"
  ) {
    return findPreview(s, m, g, x, y, w);
  }
  if (m.focus === 1) {
    let entries = events(m),
      idx = m.event || 0,
      start = Math.max(0, idx - (bottom - y) + 1);
    entries.slice(start).forEach((e, i) => put(i, e.label, i + start === idx ? active : ""));
    return;
  }
  if (wide && m.ready && !m.plain && movie(id)[1] && bottom - y >= 22) {
    const height = m.ssh ? 4 : 6;
    artwork(s, id, x, y, w, height);
    y += height + 1;
  }
  if (m.shared) {
    const p = m.route.window,
      row = windowCard(p, id);
    if (!p) {
      put(0, "Waiting for a complete reading", warn);
      return;
    }
    put(
      0,
      row
        ? full(id)
        : id
        ? "Not in this reading"
        : m.owner
        ? "a Ask · Find a film or episode"
        : m.commands
        ? "a Ask · Get Fixture S01E02"
        : "Read only · / Find",
      "ice//1",
    );
    put(1, row ? [row.key, state(m, id), row.subtitle].filter(Boolean).join(" · ") : m.fresh);
    const selectedSample = reading(m, id);
    const lead = selectedSample || (!row && m.shared.samples.get(p.lead?.hash));
    const detail = transferEvidence(row, selectedSample);
    if (detail) put(2, detail, key);
    if (lead && (!detail || bottom - y >= 5) && y + 2 < bottom) {
      const at = Math.min(4, bottom - y - 1);
      const stale = !liveSample(m, lead);
      const target = selectedSample ? row.key || row.title : p.lead.title;
      const stamp = (stale ? "Saved " : "Seen ") + lead.observedAt.slice(11, 19) + " UTC";
      if (small && m.notice) {
        // The notice occupies the row normally reserved for the target
        // and timestamp. Keep them with the value in the remaining row.
        const info = "  " + lead.percent + "%  " + stamp;
        put(at, shorten(target, w - info.length) + info, stale ? warn : key);
      } else {
        if (wide) {
          put(at - 2, target, "ice");
          put(at - 1, stamp, stale ? warn : key);
        } else {
          put(at - 1, shorten(target, w - stamp.length - 3) + "   " + stamp, stale ? warn : key);
        }
        progress(s, m, x, y + at, Math.min(w - 7, 28), lead.percent, !stale, lead.pulse);
      }
    }
    if (row?.phase === "decision" && row.subtitle) {
      wrap(row.subtitle, w).slice(0, 3).forEach((line, i) => put(2 + i, line));
    }
    if (wide) {
      put(7, m.owner ? "YOUR LIBRARY" : m.commands ? "LIBRARY FIXTURE" : "READ ONLY", key);
      put(8, m.commands ? "a Ask   M Manage   v Status" : "a Draft   / Find   i Evidence");
      put(10, p.unread + " arrivals · " + p.decisions + " review");
      put(12, "Revision  " + p.revision.slice(0, 8), "lavender");
    }
    return;
  }
  if (id === "snow" && !small && !wide && m.preset === "friday") {
    put(0, "18:36  The Snow Line  ·  Friday pick                      i Why this one?");
    put(1, "       Mystery, 88 min. You asked for short films and marked Black Ice +.");
    put(2, "       ✓ 2.1 GiB verified     v Receipt", ok);
    put(4, "21:30  Last Ferry   ████████████▊░░░░░░░ 64%    +16 MiB in 4s    seen 2s ago", key);
    if (s.w >= 80) progress(s, m, x + 20, y + 4, 20, 64, false);
    put(5, "21:29  Glass Orchard  Two episodes share that number.          5 Compare", warn);
  } else if (wide && id === "visitor") {
    [
      "21:32  THE VISITOR",
      ...evidence(m, id),
      "",
      "i Show source evidence",
      "",
      "21:32  RADIO SALT",
      "Mystery like The Snow Line,",
      "plus fantasy. You asked for",
      "something stranger this time.",
      "81 min · US release confirmed.",
      "",
      "21:31  TASTE",
      d.votes.snow ? d.votes.snow + " The Snow Line      u Undo" : "No new vote",
      "Changes future suggestions.",
      "",
      "21:32  LAST FERRY",
      "",
      "+21 MiB in 5s · seen 1s ago",
      "",
      "5 Review · 1 open case",
      "t Conversation",
    ].forEach((t, i) => put(i, t, t.startsWith("21:") ? key : ""));
    if (y + 22 < bottom) progress(s, m, x, y + 22, 20, 70, false);
  } else {
    let lines = evidence(m, id);
    if (id === "radio" && d.accepted.radio) {
      lines = [
        d.block ? "Copy failed · conflict · staging kept" : d.pin
          ? d.pin +
            " · " +
            (d.stage === 5 && d.conflict && !d.alternate ? "Checking destination" : stages[d.stage])
          : d.hold
          ? "Waiting for your choice · r Releases"
          : "Looking for a release · r Releases",
        d.block
          ? ": Retry copy"
          : d.receipt
          ? "v Receipt · " + d.receipt.bytes + " real bytes"
          : d.stage === 3
          ? "Awaiting verification"
          : d.stage === 5
          ? "Receipt pending"
          : d.stage === 4
          ? "Detach confirmed"
          : d.stage
          ? meter(m)
          : "No transfer yet",
        d.retained ? "384 MiB retained · simulated" : d.key || "NORTH recommended · SOUTH eligible",
        "i Why this one?",
      ];
    }
    if (small && id === "snow" && m.preset === "friday") {
      lines = [
        "Friday pick · short mysteries · Black Ice +",
        "Guide · 88 min · i Evidence · v Receipt",
        "Glass Orchard · 1 question",
      ];
    }
    if (!small) lines.unshift("21:32  " + full(id));
    if (wide && !m.plain && (id === "snow" || (id === "radio" && !d.accepted.radio))) {
      const snow = id === "snow";
      const details = snow
        ? [
          ["FRIDAY PICK", "sky/ice/1"],
          ["The Snow Line (2019)", "//1"],
          ["Mystery · Thriller · 88 min", "ice"],
          [""],
          ["You asked for short mysteries."],
          ["You marked Black Ice +."],
          [""],
          ["10:03   Chosen by Friday rule"],
          ["18:36   ✓ Verified · 2.1 GiB", "mint"],
          [""],
          ["i Why this one?    v Receipt", "ice"],
        ]
        : [
          [m.route.seed === "snow" ? "LIKE THE SNOW LINE" : "EXPLORE", "sky/ice/1"],
          ["Radio Salt (1986)", "//1"],
          ["Mystery · Fantasy · 81 min", "ice"],
          [""],
          ["Fantasy is its second genre."],
          ["US release · Nov 8, 2026"],
          [""],
          ["NORTH   42 seeds · 2.4 GiB"],
          ["SOUTH   Saves 0.6 GiB", "mint"],
          [""],
          ["i Evidence    r Releases", "ice"],
        ];
      const limit = bottom - y - 7;
      const compact = limit < details.length ? details.filter(([line]) => line) : details;
      compact.slice(0, limit).forEach(([text, style], i) => put(i, text, style));
    } else if (wide && id !== "radio") {
      let j = 0;
      for (let line of lines) {
        let text = "";
        for (const word of line.split(" ")) {
          if (cells(text + " " + word) > w) {
            put(j++, text);
            text = "";
          }
          text += (text ? " " : "") + word;
        }
        if (j < bottom - y - 7) put(j++, text, j === 1 ? key : "");
      }
    } else lines.forEach((t, i) => put(i, t, i === 0 ? key : ""));
    if (id === "radio" && d.pin && [1, 2].includes(d.stage)) {
      progress(s, m, x, y + (small ? 1 : 2), Math.min(28, w - 6), d.stage === 1 ? 64 : 99, true);
    }
    if (wide && bottom - y > 13 && m.ready && m.preset !== "empty" && m.preset !== "quiet") {
      let yy = bottom - 7;
      s.put(x, yy, "─".repeat(w), "shadow");
      if (id === "radio" && d.accepted.radio) {
        s.put(x, yy + 1, "DELIVERY", "ice//1");
        pipeline(s, m, x, yy + 3, w);
      } else {
        s.put(x, yy + 1, "LAST FERRY", "ice//1");
        progress(s, m, x, yy + 2, 20, 64, false);
        s.put(
          x,
          yy + 3,
          m.preset === "offline" ? "Paused · Last growth 21:04" : "+16 MiB in 4s · seen 2s ago",
        );
      }
      s.put(x, yy + 5, "t Conversation   i Evidence", "ice");
    }
  }
}
function hunt(s, m, h) {
  const d = m.d,
    b = releases[h.i],
    small = s.w < 76 || s.h < 22,
    w = s.w - 1;
  function put(y, t, role = "") {
    s.put(1, y, t, role, w - 1);
  }
  put(0, "Demo · Radio Salt (1986) / Releases · " + m.fresh, key);
  let a = huntOrder(h);
  const health = [
    "Searching…",
    "Pier answered",
    "2 of 3 sources · waiting",
    "2 of 3 sources · Coast timed out",
  ][h.sources ?? 3];
  put(
    1,
    health +
      " · " +
      a.length +
      " shown · " +
      ["policy", "size", "seeds", "source", "age"][h.sort] +
      (h.filter ? " · 2 hidden" : ""),
    warn,
  );
  if (!small) {
    put(2, "  Release                  Video     GiB  Source    S/L     Age   Decision", key);
  }
  for (let [j, i] of a.entries()) {
    let [name, video, size, source, n, l, age, result] = releases[i];
    if (h.delta && i === 1) n = 18;
    let number = "0" + (i + 1),
      tag = i === 2 ? "WEBRip" : "WEB-DL",
      seeds = n + "/" + l;
    put(
      (small ? 2 : 3) + j,
      (i === h.i ? "›" : " ") +
        (i ? " " : "*") +
        (small
          ? " " + name.padEnd(6) + " " + video + " " + size + "G " + seeds + " " + result
          : " " +
            number +
            "  " +
            (tag + " · " + name).padEnd(20) +
            video +
            "    " +
            pad(size.toFixed(1), 4) +
            "  " +
            source +
            "    " +
            pad(seeds, 5) +
            "     " +
            pad(age, 2) +
            "s   " +
            result),
      i === h.i ? selected : i > 1 ? warn : "",
    );
  }
  const releaseName = (i) => {
    const [n, v, , , , , , , hash] = releases[i];
    return (
      "Radio.Salt.1986." +
      v +
      "." +
      (i === 2 ? "WEBRip" : "WEB-DL") +
      ".DDP5.1.H264.RADIO.EDITION-" +
      n +
      " #" +
      hash
    );
  };
  if (!small) {
    for (let [j, i] of [h.pin, h.i].entries()) {
      let name = releaseName(i);
      put(8 + j, "  " + (j ? "B" : "A") + "  " + name);
      let suffix = releases[i][0] + " #" + releases[i][8];
      s.put(6 + name.length - suffix.length, 8 + j, suffix, "ice//4");
    }
    put(
      10,
      h.i === 1 && h.pin === 0
        ? "     Same 1080p · 0.6 GiB smaller · " + (h.delta ? 18 : 21) + " seeders"
        : "     " + b[7] + " · source claims only",
      key,
    );
    const roomy = s.h >= 28;
    const bars = !m.plain && s.h >= 24;
    if (bars) {
      const barWidth = Math.min(19, Math.floor((w - 51) / 2));
      const start = roomy ? 13 : 11;
      for (const [j, index] of [h.pin, h.i].entries()) {
        const [name, , size, , n] = releases[index];
        const seeds = index === 1 && h.delta ? 18 : n;
        const role = j ? "edge" : "ice",
          yy = start + j;
        s.put(1, yy, " ".repeat(w - 1));
        s.put(2, yy, j ? " B " : " A ", j ? "sky/edge/1" : "sky/ice/1");
        s.put(6, yy, name, role);
        const sizeCap = Math.max(releases[h.pin][2], b[2]);
        gauge(s, 14, yy, barWidth, size / sizeCap, -1, ["shadow", "violet", role]);
        s.put(15 + barWidth, yy, pad(size.toFixed(1), 4) + " GiB");
        gauge(
          s,
          26 + barWidth,
          yy,
          barWidth,
          seeds / 42,
          -1,
          seeds < 5 ? ["warn"] : ["shadow", "violet", role],
        );
        s.put(27 + barWidth * 2, yy, pad(seeds, 2) + " seeds", seeds < 5 ? "warn" : "");
      }
    }
    const info = roomy ? 17 : bars ? 13 : 12;
    const status = d.pin
      ? "Locked · " + d.pin
      : d.accepted.radio
      ? "Waiting for your choice · no transfer yet"
      : "Browse only · g Review Get on Radio Salt";
    if (d.partial && roomy) {
      put(info, "  In progress   05  Radio.Salt.1986.1080p.WEBRip.H264-TIDE");
      put(info + 1, "  Stalled       384 MiB simulated · last growth 19:02 · seen 2s ago");
      put(info + 2, "  Switch        Keep those bytes separately. Start B at zero.");
    } else {
      put(
        info,
        d.partial ? "  TIDE stalled · retain 384 MiB separately · start B at zero" : "  " + status,
      );
      put(info + 1, "  Seen 21:35:00 · scenario sizes simulated");
    }
    horizon(s, 0, s.h - 8, w, false);
    put(s.h - 7, "21:35  I picked NORTH for its 42 seeders. SOUTH still clears your floor of 5.");
    put(s.h - 6, "       Choosing SOUTH locks this attempt. If it stalls, I will ask.");
  } else {
    put(6, "A " + releases[h.pin][0] + " / B " + b[0] + " #" + b[8] + " · i Checks", key);
    put(
      7,
      d.partial ? "TIDE · retain 384 MiB · start at zero" : "NORTH recommended · 5 seeds minimum",
    );
    put(8, "Simulated sizes · " + b[7]);
  }
  put(
    s.h - 3,
    "a Ask about Radio Salt / " + b[0] + "     i Checks    / New hunt     f Filter",
    key,
  );
  put(s.h - 2, "Enter Preview " + (d.partial ? "switch" : "selection") + "  Esc Back");
  put(s.h - 1, "s Sort  Space Pin A  : Actions  ? Keys", key);
}
function receipt(m, id) {
  let r = m.d.receipt;
  if (id !== "radio") {
    return [full(id), "Fixture history · " + state(m, id) + " · simulated", "i Friday evidence"];
  }
  if (!r) return ["No verified copy"];
  return [
    "Radio Salt · verified Sat 00:14 · " + r.release,
    "1 file · " +
    r.bytes +
    " real test bytes · " +
    (r.release === "SOUTH" ? "1.8" : "2.4") +
    " GiB simulated",
    "Demo root · " + (m.dir || "temporary session"),
    r.path,
    "SHA-256",
    r.sha,
    "Manifest SHA-256",
    r.manifest,
    "Request " + r.key + " · i Evidence",
    m.d.retained ? "TIDE · 384 MiB retained separately (simulated)" : "",
  ];
}
function linkedSubject({ subject, parent, previous }) {
  const thread = parent || previous;
  const id = thread ? "Reply · " + thread.slice(0, 12) : "Message";
  return id + (subject ? " · " + subject : "");
}
function sheetLines(m, t) {
  const { kind, id } = t;
  if (kind === "Receipt") return receipt(m, id);
  if (kind === "Detail" || kind === "Evidence") {
    if (m.shared && !windowCard(m.route.window, id)) {
      return ["No longer here · Back / Choose another", "Saved selection · " + title(id)];
    }
    if (t.release !== undefined) {
      const [n, v, g, src, seeds, l, age, decision, hash] = releases[t.release];
      return [
        n + " #" + hash + " · " + v + " · " + g + " GiB simulated",
        src + " · " + seeds + "/" + l + " · " + age + "s · " + decision,
        t.release === 3
          ? "2160p exceeds your 1080p rule · 16.2 GiB exceeds 15 GiB"
          : "Minimum 5 seeders · source claim",
      ];
    }
    return [
      full(id),
      state(m, id),
      ...evidence(m, id),
      m.d.votes[id] ? "Vote " + m.d.votes[id] + " · u Undo" : "",
    ];
  }
  if (kind === "Preview") {
    return [
      "Review only · " +
      t.plan.ids.length +
      (t.plan.ids.length === 1 ? " title · sizes simulated" : " titles · sizes simulated") +
      (t.plan.ids.length + Number(t.plan.friday) > 8
        ? " · PgUp/Dn page " + ((t.page || 0) + 1)
        : ""),
    ];
  }
  if (kind === "Get") {
    return [
      full(id) + " · once · " + (id === "radio" ? "about 2.4 GiB simulated" : "unknown size"),
    ];
  }
  if (kind === "Rule") {
    return [
      "Like " + title(t.plan.seed) + " · starts Dec 25 · 1 weekly",
      "Suggest by default · no grant yet",
    ];
  }
  if (kind === "Identity") return ["The Visitor · Guide and Store disagree"];
  if (kind === "Hidden") {
    return [t.ids.length + " marked · " + hidden(m, t.ids).length + " hidden · review subjects"];
  }
  if (kind === "Waiting") return ["Saved · preparing choices"];
  if (kind === "Confirm") {
    return [
      ...t.lines,
      "",
      canConfirm(m, t)
        ? t.yes ? " Back    [ " + t.label + " ]" : "[ Back ]   " + t.label
        : "Enlarge for review · Esc Back",
    ];
  }
  return [];
}
function filmDetail(s, m, t) {
  const [name, year, minutes, genre] = movie(t.id);
  const width = Math.min(94, s.w - 4),
    height = Math.min(19, s.h - 6);
  const left = Math.floor((s.w - width) / 2),
    start = Math.floor((s.h - height - 1) / 2);
  const cover = Math.floor(width * 0.32),
    x = left + cover + 5,
    y = start + 2;
  const space = width - cover - 7;
  const lines = [];
  for (const line of evidence(m, t.id)) {
    let row = "";
    for (const word of line.split(" ")) {
      if (cells(row + " " + word) > space) {
        lines.push(row);
        row = "";
      }
      row += (row ? " " : "") + word;
    }
    lines.push(row);
  }
  const vote = m.d.votes[t.id];
  if (vote) lines.push("Vote " + vote);
  if (lines.length > height - 8) return false;
  for (let i = 0; i < height; i++) {
    s.put(left < 6 ? 0 : left, start + i, " ".repeat(left < 6 ? s.w : width));
  }
  frame(s, left, start, width, height, "Detail / " + names[m.route.place], "Esc Back");
  artwork(s, t.id, left + 2, y, cover, height - 5);
  const holes = " ▪ ".repeat(Math.ceil(cover / 3)).slice(0, cover);
  for (let row of [y - 1, start + height - 3]) s.put(left + 2, row, holes, "lavender/sky");
  const stamp = m.shared ? String(year) : year + "   /   " + minutes + " min";
  s.put(
    left + 2,
    start + height - 2,
    stamp.padStart(Math.floor((stamp.length + cover) / 2)).padEnd(cover),
    "ice/indigo/1",
  );
  s.put(x, y, shorten(name, space), "//1");
  s.put(x, y + 1, m.shared ? "Shared catalog" : "Mystery  ·  " + genre, "ice");
  const status = state(m, t.id).replace(/^✓ /, "✓ Verified ");
  s.put(
    x,
    y + 3,
    " " + status + " ",
    status.startsWith("✓") ? "sky/mint/1" : status.includes("?") ? "sky/warn/1" : "sky/lavender/1",
  );
  s.put(x, y + 4, "─".repeat(space), rule);
  lines.forEach((line, i) =>
    s.put(x, y + 5 + i, line, line.startsWith("Receipt") ? "mint" : "", space)
  );
  if (lines.length <= height - 10) {
    s.put(x, start + height - 2, "a Ask about " + shorten(name, space - 12), "ice");
    s.put(x, start + height - 2, "a", selected);
  }
  t.length = 1;
  return true;
}
function panel(s, m, t, g) {
  let { w, h } = s,
    short = w < 76 || h < 22,
    menuOpen = ["Actions", "Keys"].includes(t.kind);
  const entries = menuOpen ? menu(m, t) : [];
  const subject = t.id || m.route.id;
  const boxed = !short && !m.plain;
  if (
    boxed && !m.ascii && !m.ssh && t.kind === "Detail" && movie(t.id)[1] &&
    (!m.shared || windowCard(m.route.window, t.id)) && filmDetail(s, m, t)
  ) {
    return;
  }
  const palette = menuOpen && !g.wide;
  let width = boxed ? Math.min(w - 2, menuOpen ? 84 : 76) : w;
  let left = Math.floor((w - width) / 2);
  let textWidth = width - (boxed ? 6 : 5);
  const lines = menuOpen ? [] : sheetLines(m, t).flatMap((v) => wrap(v, textWidth));
  const opts = options(m, t);
  const scroll = ["Detail", "Receipt", "Evidence"].includes(t.kind);
  const maxHeight = h - 5;
  let height = boxed
    ? Math.min(maxHeight, menuOpen ? 16 : Math.max(7, lines.length + opts.length + 5))
    : h - 4;
  let start = short ? 1 : palette ? g.line : Math.max(2, Math.floor((h - 2 - height) / 2));
  let end = palette ? h - 3 : start + height;
  if (!boxed) {
    start = 1;
    end = h - 3;
  }
  if (boxed && palette) {
    left = 0;
    width = w;
  }
  const completion = t.kind === "Completion" && t.owner.kind === "Find";
  const heading = completion
    ? "Suggestions / " + (t.owner.ed.value.trim() || "Find")
    : t.kind + " / " + (menuOpen || !boxed ? names[m.route.place] + " / " : "") + full(subject);
  const x = left + (boxed ? 2 : 1);
  let y = start;
  if (boxed) {
    const clearGutter = left < 6;
    for (let j = start; j < end; j++) {
      s.put(clearGutter ? 0 : left, j, " ".repeat(clearGutter ? w : width));
    }
    const note = menuOpen
      ? entries.length ? t.i + 1 + " / " + entries.length : "0 matches"
      : t.kind === "Confirm"
      ? "Review"
      : "Esc Back";
    frame(s, left, start, width, end - start, heading, note);
    y += palette ? 1 : 2;
    end--;
  } else {
    for (let j = start; j < h; j++) s.put(0, j, " ".repeat(w - 1));
    s.put(1, y++, shorten(heading, w - 4), "ice//4");
  }
  if (menuOpen) {
    const typed = split(t.ed.value);
    const field = typed.slice(0, t.ed.pos).join("") + "▌" + typed.slice(t.ed.pos).join("");
    s.put(x, y, ": " + shorten(field, width - 8), key);
    if (!t.ed.value && boxed && t.kind === "Actions") {
      s.put(left + width - 32, y, "Tab Complete    F1 Browse keys", "lavender");
    }
    y++;
    const max = end - y;
    const offset = Math.min(
      Math.max(0, entries.length - max),
      Math.max(0, t.i - Math.floor(max / 2)),
    );
    if (boxed && entries.length > max) {
      const pos = Math.round((t.i * (max - 1)) / (entries.length - 1));
      s.put(left + width - 1, y + pos, "▌", "ice");
    }
    entries.slice(offset, offset + max).forEach((a, i) => {
      const focus = i + offset === t.i;
      const combo = a.key === " " ? "Space" : a.key || "";
      const labelSize = short ? 19 : 26;
      const detail = a.reason || a.description || "";
      const available = width - 4 - labelSize - 10;
      const style = focus ? selected : a.reason ? warn : "";
      const label = shorten(a.label, labelSize);
      s.put(x, y, " ".repeat(width - 4), style);
      s.put(x, y, (focus ? "› " : "  ") + label, style);
      if (combo) {
        s.put(x + labelSize + 2, y, combo, focus ? "sky/lavender/1" : a.reason ? warn : "ice//1");
      }
      if (available > 3) {
        s.put(
          x + labelSize + 10,
          y,
          shorten(detail, available),
          focus ? selected : a.reason ? warn : "lavender",
          available,
        );
      }
      y++;
    });
    if (!entries.length) s.put(x, y, "No match · Ctrl+U Clear", warn);
    if (t.kind === "Keys") {
      s.put(
        1,
        h - 3,
        "jk Move · Home End PgUp PgDn · ^P Ask · ^_ Undo paste · ^C twice Quit",
        key,
        w - 2,
      );
    }
  } else {
    let count = end - y;
    if (scroll) t.length = Math.max(1, lines.length - count + 1);
    let offset = scroll ? Math.min(t.i, t.length - 1) : 0;
    for (let line of lines.slice(offset, offset + count)) {
      if (boxed && t.kind === "Confirm" && line.includes("[ ")) {
        s.put(x, y, "  Back  ", !t.yes ? selected : "chrome/shadow");
        s.put(x + 10, y, "  " + t.label + "  ", t.yes ? "sky/sun/1" : "chrome/shadow");
        y++;
      } else {
        s.put(
          x,
          y++,
          line,
          line.includes("[ ") ? active : line.startsWith("✓") ? ok : "",
          textWidth,
        );
      }
    }
    if (boxed && lines.length && opts.length && end - y > opts.length) y++;
    if (scroll && t.length > 1 && boxed) {
      const n = Math.round((offset * (count - 1)) / (t.length - 1));
      s.put(left + width - 1, start + 2 + n, "▌", key);
    }
    let startIdx = Math.max(0, t.i - (end - y) + 1);
    for (let [j, name] of opts.slice(startIdx).entries()) {
      if (y >= end) break;
      let i = startIdx + j;
      if (t.kind === "Preview") {
        let mark = String.fromCharCode(65 + i);
        let details = name === "friday"
          ? "Like " + title(t.plan.seed) + " · Suggest 1 · Edit"
          : full(name) +
            " · " +
            (name === "visitor"
              ? "1978 or 2003? · Compare / Later"
              : name === "radio"
              ? "2.4 GiB · Review Get"
              : "unknown · Review Get");
        name = (name === "friday" ? "Friday " : "Once   ") + mark + "  " + details + "  #" + name;
      }
      if (t.kind === "Get" && !i) name = (t.hold ? "[x] " : "[ ] ") + name;
      s.put(
        x,
        y++,
        ((i === t.i ? "› " : "  ") + shorten(name, width - 7)).padEnd(width - 5),
        i === t.i ? selected : "",
        width - 5,
      );
    }
  }
}
const footers = {
  List: "↑↓ Move   Enter Open   Space Mark   r Releases   Tab Panes   : Actions  ? Keys",
  Places: "↑↓ Choose   Enter Open   Tab List   Esc Return   : Actions   ? Keys",
  Prompt: "Enter Ask   / Find   Tab Places   Esc List   : Actions   ? Keys",
  Agent: "↑↓ Events   Enter Subject   i Evidence   t History   a Ask   : Actions  ? Keys",
  Detail: "↑↓ Read   Enter Open   i Why   v File   r Hunt   Esc Back   : Actions  ? Keys",
  History: "↑↓ Turns  t All  Enter Linked work  a Reply  Esc Back  : Actions  ? Keys",
  Find: "Enter Search   Tab Suggestions   Esc Back   Ctrl+G Actions   F1 Keys",
  Filter: "Enter Apply   Ctrl+U Clear field   Esc Restore   Ctrl+G Actions   F1 Keys",
  Ask: "Ctrl+J New line   Enter Send for review   Esc Keep draft   ^G Actions  F1 Keys",
  Actions: "↑↓ Choose   Tab Complete   Enter Open   Esc Back   F1 Keys",
  Keys: "↑↓ Browse   / Find key   Enter Try action   Esc Back   ^G Actions",
  Confirm: "←→ Choose   Enter Confirm choice   Esc Cancel   : Actions   ? Keys",
  Preview: "↑↓ Inspect   Enter Review   Esc Back   : Actions   ? Keys",
  Get: "Tab Next   Space Toggle   Enter Preview   Esc Back   : Actions   ? Keys",
  Receipt: "↑↓ Scroll   Enter Linked item   Esc Back   : Actions   ? Keys",
};
function footer(s, m, t, g) {
  let { w, h } = s,
    r = m.route,
    k = mode(m),
    editor = isEditor(t) && !["Actions", "Keys"].includes(k);
  let text = footers[k] || "↑↓ Choose   Enter Open   Esc Back   : Actions   ? Keys";
  if (k === "Detail" && !m.ascii && !m.ssh && movie(t.id)[1] && t.length === 1) {
    const extra = t.id === "radio" && !m.d.receipt
      ? "r Releases   "
      : ["snow", "quay", "radio"].includes(t.id)
      ? "v Receipt   "
      : "";
    text = "Enter Evidence   a Ask   " + extra + "Esc Back   : Actions   ? Keys";
  }
  if (k === "List" && r.strip && !r.compare && !m.plain) {
    text = (filmGrid(m, rows(m).length).tracks === 2 ? "←→↑↓" : "←→") +
      " Browse   b List   Enter Open   Space Mark   Tab Panes   : Actions  ? Keys";
  }
  if (k === "List" && r.marks.length) {
    text = "Space Unmark   c Compare   g Review Get   x Clear marks   : Actions   ? Keys";
  }
  if (k === "List" && m.preset === "offline") {
    text = "↑↓ Browse saved   a Draft   Enter Detail   : Actions   ? Keys";
  }
  if (m.shared) {
    if (k === "List" && !r.strip) {
      text = "↑↓ Move  Enter Open  Space Mark  b Filmstrip  Tab Panes   : Actions  ? Keys";
    }
    if (k === "List" && r.marks.length) {
      text = "Space Mark   c Compare   x Clear marks   : Actions   ? Keys";
    }
    if (m.commands && k === "List") {
      text = r.place === 2
        ? "S Shows   Enter Open   r Releases   M Manage   v Status   : Actions   ? Keys"
        : "↑↓ Move   r Releases   M Manage   v Status   i Evidence   : Actions   ? Keys";
    }
    if (k === "Ask") {
      text = m.commands
        ? "Enter Send for review   Esc Keep draft   ^G Actions   F1 Keys"
        : "Read only   Esc Keep draft   ^R Subjects   ^G Actions   F1 Keys";
    }
    if (k === "Detail") text = "Enter Evidence   a Draft   Esc Back   : Actions   ? Keys";
  }
  let id = m.focus === 1 ? events(m)[m.event || 0]?.id : r.id;
  let subject = id ? "a Ask about " + full(id) : "a Ask";
  if (!t) {
    if (r.marks.length && m.focus !== 1) {
      subject = "a Ask about " +
        (r.marks.length === 1 ? title(r.marks[0]) : r.marks.length + " marked") +
        (hidden(m).length ? " · " + hidden(m).length + " hidden" : "");
    }
    if (m.draft) {
      subject = "a Resume draft · " + (m.draft.labels || m.draft.ids.map(title)).join(", ");
    }
    s.put(
      g.wide ? 2 : 1,
      h - (g.small ? 3 : g.wide ? 3 : 2),
      shorten(subject, g.small ? w - 3 : g.wide ? w - 39 : w - 26),
      m.focus === 2 ? active : "",
      w - 2,
    );
    if (!g.small) s.put(w - 23, h - (g.wide ? 3 : 2), "/ Find   f Filter", key);
    if (g.wide && r.place <= 2 && m.preset !== "empty" && !m.plain) {
      s.put(w - 37, h - 3, r.strip ? "b List" : "b Filmstrip", key);
    }
  }
  if (editor) {
    let chip = k === "Ask"
      ? "ASK   " +
        (t.ids.length > 1
          ? t.ids.length + " marked (" + (t.labels || t.ids.map(title)).join(", ") + ")"
          : full(t.ids[0])) +
        (t.seed
          ? "    Like " + (t.seed === "m-4001" ? "The Snow Line" : title(t.seed)) +
            " · this search only"
          : "") +
        "   ^R Change subjects"
      : k === "Filter"
      ? "Filter · ^R <90m " +
        (t.short ? "on" : "off") +
        " · ^J known 2nd genre " +
        (t.second ? "on" : "off")
      : "Find · blank browses suggestions";
    if (m.shared && k !== "Ask") {
      chip = k === "Filter" ? "Filter loaded rows" : "Find · title, year or episode";
    }
    if (k === "Ask" && g.small) {
      chip = "Ask · " + ((t.labels || t.ids.map(title)).join(", ") || "No subject") + "  ^R Edit";
    }

    if (k === "Ask" && t.link) chip = "Ask · " + linkedSubject(t.link) + "  ^R Edit";
    let y = g.wide ? h - 5 : h - 4;
    s.put(0, y, " ".repeat(w - 1));
    s.put(1, y++, shorten(chip, w - 3), key, w - 2);
    let a = split(t.ed.value),
      value = a.slice(0, t.ed.pos).join("") + "▌" + a.slice(t.ed.pos).join("");
    let lines = wrap(value, w - 5),
      pos = wrap(a.slice(0, t.ed.pos).join("") + "▌", w - 5).length - 1;
    let capacity = (m.plain && !g.small ? h - 1 : h - 2) - y;
    for (let i = 0; i < capacity; i++) {
      s.put(0, y + i, " ");
      s.put(
        1,
        y + i,
        ((i ? "  " : "› ") + (lines[Math.max(0, pos - capacity + 1) + i] || "")).padEnd(w),
        "",
        w - 2,
      );
    }
  }
  if (editor && !g.small && !m.plain) {
    const y = g.wide ? h - 5 : h - 4;
    const label = k === "Ask" ? "ASK" : k;
    const matches = k === "Filter" ? rows(m).length : 0;
    const note = k === "Filter"
      ? (m.shared && matches === 1 ? "1 match" : matches + " matches")
      : k === "Find"
      ? "Enter Search"
      : "^R Subjects";
    const end = h - 2;
    s.put(0, y, "╭" + "─".repeat(w - 2) + "╮", edge);
    s.put(0, end, "╰" + "─".repeat(w - 2) + "╯", edge);
    let subtitle = k === "Ask"
      ? (t.ids.length > 1
        ? t.ids.length + " marked (" + (t.labels || t.ids.map(title)).join(", ") + ")"
        : full(t.ids[0])) +
        (t.seed ? "  /  Like " + (t.seed === "m-4001" ? "The Snow Line" : title(t.seed)) : "")
      : k === "Filter"
      ? "^R <90m " + (t.short ? "on" : "off") + " · ^J 2nd genre " + (t.second ? "on" : "off")
      : t.ed.value.trim()
      ? "title or year"
      : "blank browses suggestions";
    if (k === "Ask" && t.link) subtitle = linkedSubject(t.link);
    if (m.shared && k !== "Ask") {
      subtitle = k === "Filter" ? "loaded rows" : "title, year or episode";
    }

    s.put(2, y, " " + label + " ", "sky/edge/1");
    s.put(
      5 + label.length,
      y,
      " " + shorten(subtitle, w - label.length - note.length - 13) + " ",
      "ice",
    );
    s.put(w - note.length - 4, y, " " + note + " ", "ice");
    for (let j = y + 1; j < end; j++) {
      s.put(0, j, "│", edge);
      s.put(w - 1, j, "│", edge);
    }
  }
  let y = h - 1;
  if (g.small || m.ascii) {
    let line = editor
      ? "Enter Apply   Tab More   Esc Back"
      : t
      ? "↑↓ Choose   Enter Open   Esc Back"
      : "↑↓ Move   Enter Open   Tab Panes   Esc Back";
    if (k === "List" && r.strip && !r.compare && !m.plain) {
      line = "←→ Browse   b List   Enter Open   Space Mark";
    }
    if (k === "Confirm") line = "←→ Choose   Enter Confirm   Esc Back";
    if (k === "Get") line = "Space Hold  Enter Preview  Esc Back";
    if (k === "Ask") line = "Enter Send for review  Tab More  Esc Back";
    if (k === "Find") line = "Enter Search  Tab More  Esc Back";
    if (k === "Actions" || k === "Keys") line = "↑↓ Choose  Tab Complete  Enter Open  Esc Back";
    if (k === "List" && r.strip && !r.compare && !m.plain) {
      text = (filmGrid(m, rows(m).length).tracks === 2 ? "←→↑↓" : "←→") +
        " Browse   b List   Enter Open   Space Mark   Tab Panes   : Actions  ? Keys";
    }
    if (k === "List" && r.marks.length) line = "Space Mark  c Compare  g Review Get  x Clear";
    if (m.shared && k === "List" && r.marks.length) line = "Space Mark  c Compare  x Clear";
    if (m.shared && k === "Ask") {
      line = m.commands ? "Enter Review   Esc Keep draft" : "Read only  Esc Keep draft";
    }
    if (m.ascii && !g.small) line = text.split("   :")[0].slice(0, 57);
    if (g.small) s.put(1, h - 2, shorten(line, w - 2), key, w - 2);
    text = (g.small ? "" : line + "  ") +
      (isEditor(t) ? "^G Actions   F1 Keys" : "/ Find   : All actions   ? Keys");
  }
  s.put(1, y, text, key, w - 2);
}
export function render(m) {
  let { w, h } = m,
    t = top(m);
  let s = new Screen(w, h, {
    color: m.ssh && m.color === "true" ? "256" : m.color,
    ascii: m.ascii,
    mouse: m.mouse && !m.plain && (!t || t.hunt || m.owner && t.kind === "Episode") && !m.lost &&
      !m.intro && w >= 48 && h >= 14,
    theme: t?.kind === "Theme" ? options(m, t)[t.i] : m.theme,
  });
  s.generation = m.gen;
  let g = geometry(s);
  if (w < 32 || h < 8) {
    [
      (m.shared?.paged ? "Paged · " : m.installed ? "Library · " : "Demo · ") + m.fresh,
      "Enlarge for actions",
      m.draft || isEditor(t) ? "Draft kept" : "No draft",
      "? Keys  q Quit",
      m.tinyKeys ? "Esc Back · / Find" : "",
    ].forEach((v, i) => s.put(0, i, v));
    return s;
  }
  if (t?.kind === "Ask" && m.ownerAsk && t.ids.length <= 1 && w >= 48 && h >= 14) {
    const subject = t.link?.subject || t.ids[0];
    const item = subject && windowCard(m.route.window, subject);
    const label = item?.title || t.labels?.[0] || subject;
    s.put(1, 0, label ? "Agent  ·  " + label : "Agent", active);
    const width = Math.min(w - 4, 100), lines = [];
    for (const turn of t.turns || []) {
      lines.push(["You", key], ...wrap(turn.user, width).map((line) => [line, ""]), ["", ""]);
      lines.push(
        ["Agent", edge],
        ...wrap(turn.agent || turn.status, width).map((line) => [line, ""]),
      );
      if (turn.agent && turn.status) lines.push([turn.status, rule]);
      lines.push(["", ""]);
    }
    const count = h - 8;
    t.chatScroll = Math.min(t.chatScroll || 0, Math.max(0, lines.length - count));
    const end = lines.length - t.chatScroll;
    lines.slice(Math.max(0, end - count), end).forEach(([line, role], i) =>
      s.put(2, i + 2, line, role, width)
    );
    s.put(1, h - 5, "─".repeat(w - 2), rule);
    const chars = split(t.ed.value);
    const before = chars.slice(0, t.ed.pos).join("");
    const editLines = wrap(before + "▌" + chars.slice(t.ed.pos).join(""), w - 5);
    const start = Math.max(0, wrap(before + "▌", w - 5).length - 2);
    editLines.slice(start, start + 2).forEach((line, i) =>
      s.put(1, h - 4 + i, (i ? "  " : "› ") + line)
    );
    s.put(
      1,
      h - 2,
      m.notice || t.note || (t.live ? "Agent is replying…" : "Enter sends to your agent"),
      key,
    );
    s.put(
      1,
      h - 1,
      "Esc Back   Ctrl+J New line" + (t.chatId ? "   Ctrl+T Turn   PgUp/PgDn History" : ""),
      key,
    );
    return s;
  }
  if (t?.kind === "Episode") {
    m.commands.draw(s, m, t);
    s.episode = [t.phase, t.i, !!t.yes, t.stamp, t.scroll, !!t.checked].join(":");
    return s;
  }
  // The opening covers every cell until the wipe exposes the underlying route.
  if (m.intro && !m.lost && (m.intro.still || m.now - m.intro.start < (m.ssh ? 1600 : 1440))) {
    opening(s, m, m.now - m.intro.start);
    return s;
  }
  if (t?.kind === "Hunt") hunt(s, m, t);
  else {
    chrome(s, m, g);
    listing(s, m, g);
    if (!(g.small && m.route.compare && m.route.marks.length > 1)) desk(s, m, g);
    if (t && !["Find", "Filter", "Ask"].includes(t.kind)) {
      if (!g.small && !m.plain) {
        const under = m.stack.findLast((p) => p.kind === "Hunt");
        if (under) {
          for (let i = 0; i < h; i++) s.put(0, i, " ".repeat(w));
          hunt(s, m, under);
          s.put(0, h - 2, " ".repeat(w));
          s.put(0, h - 1, " ".repeat(w));
        }
        for (let i = 1; i < h - 2; i++) {
          s.roles[i] = s.roles[i].map((role) => dimPoster(role) ?? "shadow");
        }
      }
      panel(s, m, t, g);
    }
    footer(s, m, t, g);
  }
  if (!m.plain) {
    keycaps(s, h - 1);
    if (g.small) keycaps(s, h - 2);
  }
  if (m.notice) {
    let y = h - (g.small ? 5 : isEditor(t) && g.wide ? 6 : isEditor(t) ? 5 : !t && g.wide ? 5 : 3);
    const inset = !t && g.wide && !m.plain ? 2 : 1;
    s.put(inset, y, " ".repeat(w - inset * 2));
    s.put(inset, y, shorten(m.notice, w - inset * 2), warn, w - inset * 2);
  }
  if (w < 48 || h < 14) {
    if (t?.kind === "Confirm") s.put(0, h - 3, "Enlarge for review · Esc Back".padEnd(w), warn, w);
    const badge = m.shared?.paged ? "Paged · " : m.installed ? "Library · " : "Demo · ";
    s.put(0, 0, (badge + m.fresh).padEnd(w), "ice", w);
    if (!t) {
      for (let y = 1; y < h - 1; y++) s.put(0, y, " ".repeat(w));
      if (m.shared) {
        const p = m.route.window,
          row = windowCard(p, m.route.id);
        s.put(
          1,
          1,
          shorten(
            row
              ? full(row.id)
              : p
              ? m.route.id ? "Not in this reading" : "No selection"
              : "Waiting for a reading",
            w - 2,
          ),
          active,
        );
        if (row) s.put(1, 2, shorten(state(m, row.id), w - 2), key);
        const index = p?.ids.indexOf(m.route.id);
        if (index >= 0) {
          s.put(1, 3, names[m.route.place] + "  " + (p.start + index + 1) + " / " + p.total);
        }
      } else {
        wrap(full(m.route.id) + " · " + state(m, m.route.id), w - 2)
          .slice(0, h - 4)
          .forEach((line, i) => s.put(1, i + 1, line, active));
      }
      s.put(1, h - 3, "↑↓ Move  Enter Detail  a Ask", key, w - 2);
    }
    s.put(
      0,
      h - 1,
      (isEditor(t) ? "^G Actions  F1 Keys  Esc Back" : ": Actions  ? Keys  Esc Back").padEnd(w),
      key,
      w,
    );
  }
  if (m.lost) {
    for (let y = 1; y < h; y++) s.put(0, y, " ".repeat(w - 1));
    s.put(1, 2, "Response lost · Radio Salt", warn);
    s.put(1, 3, "Disconnected · checking " + m.d.key);
    s.put(1, 5, "Enter Reattach   q Detach", key);
  } else if (m.intro) opening(s, m, m.now - m.intro.start);
  return s;
}
