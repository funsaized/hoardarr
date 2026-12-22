import { filmGrid } from "./layout.mjs";
const installed = typeof Deno !== "undefined" &&
  Deno.args.some((arg) => arg === "--installed" || arg === "--owner");
const films = installed
  ? {}
  : (await import("../tests/terminal/fixtures/friday.json", { with: { type: "json" } })).default;
import { edit, editor } from "./input.mjs";
export const names = ["Tonight", "Explore", "Library", "Queue", "Review"];
// Stop painting a live label one local frame before its source expires.
// This leaves time to finish a partial write and send the dated frame.
export const paintReserve = 40;
export const liveDisplay = 4000 - paintReserve;
// A backwards wall-clock adjustment must not buy another interval of
// Current. Keep a local, monotonic bound as well as the source timestamp.
export function sourceAge(time, since) {
  const age = Date.now() - time;
  if (age < 0) return Infinity;
  return since === undefined ? age : Math.max(age, performance.now() - since);
}
export function liveSample(m, sample) {
  return !m.shared.status && sourceAge(sample.time, sample.since) < liveDisplay;
}
// The PTY has one model. Keep the name lookup used by the artwork and chips
// bounded, including off-page marks and the parked draft.
const cards = new Map();
export const forgetCards = () => cards.clear();
export const card = (id) => cards.get(id);
export function remember(items, m) {
  for (const row of items) {
    cards.delete(row.id);
    cards.set(row.id, row);
  }
  if (cards.size <= 360) return;
  const keep = new Set([
    m.route.id,
    ...m.route.marks,
    ...(m.draft?.ids || []),
    ...m.stack.flatMap((t) => t.ids || []),
    ...(m.route.window?.ids || []),
    ...items.map((x) => x.id),
  ]);
  for (const id of cards.keys()) if (!keep.has(id) && cards.size > 360) cards.delete(id);
}
// The name cache can outlive a deletion, a page or an entire revision.
// Keep its labels for local marks and drafts. Only a row or an explicit
// pin from the displayed reading can supply a status or a transfer hash.
export function windowCard(page, id) {
  if (!id) return;
  return page?.pin?.id === id ? page.pin : page?.items?.find((row) => row.id === id);
}
export function reading(m, id, page = m.route.window) {
  const sample = m.shared?.samples.get(windowCard(page, id)?.hash);
  if (!sample) return;
  return { ...sample, stale: !liveSample(m, sample) };
}
export const title = (id) =>
  card(id)?.title ?? (id === "friday" ? "Friday rule" : films[id]?.[0] || "No selection");
export const full = (id) => title(id) + (movie(id)[1] ? " (" + movie(id)[1] + ")" : "");
export const movie = (id) =>
  cards.has(id) ? [card(id).title, card(id).year, null, null, card(id).label] : films[id] || [];
export const sample = "something weirder, under 90 minutes";
export const request = "get these, and bring me one surprise like this every Friday";
const suggestions = Object.keys(films).slice(4, 16);
const library = ["snow", "quay", "wed", "white"];
export const releases = [
  ["NORTH", "1080p", 2.4, "Pier", 42, 7, 12, "Agent pick", "81fa"],
  ["SOUTH", "1080p", 1.8, "Pier", 21, 3, 12, "Eligible", "20bc"],
  ["CLOUD", "1080p", 2, "Beam", 2, "?", 9, "<5 seeds", "37ea"],
  ["NORTH", "2160p", 16.2, "Beam", 6, 1, 9, "2 failures", "842e"],
];
export const stages = [
  "Waiting for submission",
  "↓ 64% receiving",
  "↓ 99% receiving",
  "100% · Seeding",
  "Seed stopped · Ready to copy",
  "Published · checking",
  "✓ Verified 00:14",
];
export function freshDecisions(preset = "friday") {
  return {
    preset,
    rev: 0,
    votes: {},
    choices: {},
    accepted: {},
    stage: 0,
    plans: [],
    threads: [],
    pref: "First",
  };
}
export function start(d, opts = {}) {
  const m = {
    d,
    preset: d.preset,
    now: 0,
    readyAt: opts.delay ?? 550,
    ready: false,
    fresh: d.preset === "offline" ? "Saved 32s ago" : "Live",
    route: route(0),
    focus: 0,
    stack: [],
    history: [],
    gen: 0,
    notice: "",
    w: 80,
    h: 24,
    ssh: opts.ssh,
    mode: opts.motion || d.pref,
    beat: opts.beat ?? 1700,
    nextStage: Infinity,
    theme: "inherit",
    ascii: opts.ascii,
    mouse: opts.mouse,
    color: opts.color || "256",
  };
  if (!opts.resume && m.mode !== "Skip" && (d.rev === 0 || ["Always", "Still"].includes(m.mode))) {
    m.intro = { start: 0, still: m.mode === "Still" };
  }
  if (d.pending || d.pin || d.accepted.radio) {
    m.intro = null;
    m.route = route(3, "radio");
    m.readyAt = 0;
  } else if (d.plans.length) {
    m.route = route(4);
    m.readyAt = 0;
  }
  if (d.pending) m.lost = true;
  if (d.preparing) m.turn = { plan: d.preparing, due: 650, wait: null };
  return m;
}
function route(place, id) {
  return { place, id, strip: place === 2, marks: [], filter: "", sort: 0, compare: false, page: 0 };
}
export const top = (m) => m.stack.at(-1);
export const sheet = (m, kind, data = {}) => m.stack.push({ kind, i: 0, ...data });
const pop = (m) => m.stack.pop();
const changed = (m) => (m.dirty = true);
export function go(m, place, id) {
  if (m.owner) {
    const active = m.stack.findLast((s) => s.kind === "Ask" && s.ed.value);
    if (active) m.draft = active;
  }
  if (m.history.length < 50) m.history.push(m.route);
  m.route = route(place, id);
  m.focus = 0;
  m.stack = [];
  m.gen++;
  anchor(m);
}
function runSearch(m, q = "", seed, refine = false) {
  go(m, 1);
  if (m.shared) {
    m.route.q = q;
    if (m.commands && m.seed) m.route.seed = m.seed;
    m.route.sort = 1;
    return;
  }
  Object.assign(m.route, { q, seed, refine, gen: m.gen, since: m.now, sources: 0, id: undefined });
}
export function results(m, r = m.route) {
  if (!m.ready) return [];
  let d = m.d,
    extra = d.receipt ? ["radio"] : [];
  if (r.show) return r.show;
  if (m.shared) return r.window?.ids || [];
  if (m.preset === "empty") {
    return r.place === 0 ? ["find", "browse", "taste"] : r.place === 1 ? ["check", "sample"] : [];
  }
  switch (r.place) {
    case 0:
      return m.preset === "quiet" ? [...extra, ...library] : [
        ...extra,
        "snow",
        "quay",
        "ferry",
        "orchard",
        ...(m.preset === "busy" ? suggestions : []),
      ];
    case 1: {
      const all = r.q
        ? [...suggestions, ...library, "ferry", "orchard", "amber", "tide"]
        : suggestions;
      if (r.sources === 0) return [];
      return all.filter(
        (id, i) =>
          (r.sources !== 1 || i < 6) &&
          full(id)
            .toLowerCase()
            .includes(r.q?.toLowerCase() || "") &&
          (!r.refine || !movie(id)[2] || movie(id)[2] < 90),
      );
    }
    case 2:
      return [...extra, ...library];
    case 3:
      return [...Object.keys(d.accepted), "ferry", "tide", "glass", "clock", "paper", "amber"];
    case 4:
      return [
        ...new Set([
          ...d.plans.flatMap((p) => p.ids).filter((id) => !d.choices[id]),
          ...(!d.choices.friday && d.plans.some((p) => p.friday) ? ["friday"] : []),
          ...(m.preset === "quiet" ? [] : ["orchard"]),
        ]),
      ];
  }
}
export function rows(m, r = m.route) {
  const filter = top(m)?.kind === "Filter" ? top(m) : null;
  const f = (filter ? filter.ed.value : r.filter).toLowerCase();
  let a = results(m, r).filter((id) => full(id).toLowerCase().includes(f));
  if (
    r.place === 3 && r.window?.pin?.recent && r.window.pin.id === r.id &&
    full(r.id).toLowerCase().includes(f) && !a.includes(r.id)
  ) {
    a.splice(Math.min(r.queueLine ?? 0, a.length), 0, r.id);
  }
  if (filter?.short ?? r.short) a = a.filter((id) => !movie(id)[2] || movie(id)[2] < 90);
  if (filter?.second ?? r.second) a = a.filter((id) => movie(id)[3] && movie(id)[3] !== "Unknown");
  if (r.sort && !m.shared) {
    a.sort((x, y) =>
      r.sort === 1 ? title(x).localeCompare(title(y)) : (movie(x)[2] || 0) - (movie(y)[2] || 0)
    );
  }
  return a;
}
// Local completion uses the same title set and matching as a submitted
// search, without starting the source clock or changing the current route.
export function findMatches(m, owner) {
  if (owner?.kind !== "Find" || currentHunt(m) || m.preset === "empty") return [];
  if (m.shared) {
    return owner.window?.q === owner.ed.value.trim() ? owner.window.ids.slice(0, 30) : [];
  }
  return results(m, { place: 1, q: owner.ed.value.trim() });
}
function anchor(m) {
  if (!m.route.id) m.route.id = rows(m)[0];
}
export const hidden = (m, ids = m.route.marks) => ids.filter((id) => !rows(m).includes(id));
export function state(m, id, page = m.route.window) {
  if (m.shared) {
    const row = windowCard(page, id);
    if (!row) return id ? "Not in this reading" : "";
    if (row.recent) {
      if (m.route.activeOnly && page.pin?.id === id) return "Now in Recent · Enter follow";
      return m.route.place === 3
        ? "Verified " + row.delivered.slice(11, 16) + " · Recent"
        : row.label;
    }
    if (
      row.delivered ||
      ["Ready to copy", "Copy failed", "Published · checking", "Seed stopped", "Selected"].includes(
        row.label,
      )
    ) return row.label;
    const sample = reading(m, id, page);
    if (
      ["Pending", "Probing", "Isolated", "Owner pause", "Paused", "Admitted", "Resumed"].includes(
        row.label,
      )
    ) return row.label;
    if (sample && !sample.stale && sample.status === "paused") {
      return sample.seed ? "Seed paused" : "Paused · origin unknown";
    }
    if (sample && !sample.stale && sample.percent === 100 && row.label === "Seeding") {
      return "100% · Seeding";
    }
    if (sample) {
      return (
        sample.percent +
        "%" +
        (sample.stale ? " saved" : sample.percent === 100 ? " · unverified" : " received")
      );
    }
    return row.label;
  }
  let d = m.d;
  if (id === "radio") {
    if (d.block) return "Copy conflict";
    if (d.receipt) return "✓ 00:14";
    if (d.pin) return stages[d.stage];
    if (d.partial) return "TIDE stalled";
    if (d.accepted.radio) return d.hold ? "Held · r" : "Accepted";
  }
  if (id === "visitor" && d.accepted.visitor) return d.accepted.visitor + " accepted";
  if (d.accepted[id]) return "Accepted";
  if (m.route.place === 3) {
    if (id === "paper") return d.resumed ? "Resumed" : "Owner pause";
    if (id === "glass") return "Verifying";
    if (id === "clock") return "Admitted";
    if (id === "ferry" && m.preset === "offline") return "64%  Paused";
  }
  if (id === "quay" && m.preset === "busy") return "9 eps · 2 need numbering";
  if (id === "friday") return "Edit";
  return movie(id)[4] || "";
}
export const subjects = (m) =>
  m.route.marks.length ? [...m.route.marks] : m.route.id ? [m.route.id] : [];
export function tick(m, now) {
  m.now = now;
  if (m.intro && !m.intro.persistent && now - m.intro.start >= (m.intro.still ? 400 : 1920)) {
    m.intro = null;
  }
  if (m.shared) return;
  if (!m.ready && now >= m.readyAt) {
    m.ready = true;
    anchor(m);
  }
  const r = m.route;
  if (r.gen === m.gen && r.sources !== undefined) {
    for (const [i, ms] of [120, 450, 2000].entries()) {
      if (now - r.since >= ms) source(m, r.gen, i + 1);
    }
  }
  for (let s of m.stack) {
    if (s.kind === "Hunt" && s.since !== undefined) {
      s.sources = [120, 450, 2000].filter((ms) => now - s.since >= ms).length;
    }
  }
  if (m.turn && !m.d.preparing) m.turn = null;
  if (m.turn && now >= m.turn.due) {
    const p = m.turn;
    m.turn = null;
    m.d.plans.push(p.plan);
    delete m.d.preparing;
    changed(m);
    m.notice = p.plan.ids.length + Number(p.plan.friday) + " choices ready · 5 Review";
    if (top(m) === p.wait) {
      pop(m);
      sheet(m, "Preview", { plan: p.plan });
    }
  }
  if (m.lost || m.preset === "offline") return;
  let d = m.d;
  if (d.pin && !d.block && !d.receipt && !m.publish) {
    if (!Number.isFinite(m.nextStage)) m.nextStage = now + m.beat;
    if (now >= m.nextStage) {
      m.nextStage = now + m.beat;
      if (d.stage < 5) {
        d.stage++;
        if (d.stage === 1 || d.stage === 2) m.pulse = now;
        changed(m);
      } else m.publish = true;
    }
  }
}
export function source(m, generation, count) {
  const r = m.route;
  if (r.gen !== generation || m.gen !== generation || count <= r.sources) return;
  r.sources = count;
  anchor(m);
}
export function published(m, receipt) {
  m.publish = false;
  if (receipt && receipt.id === "radio" && receipt.key === m.d.key && receipt.release === m.d.pin) {
    Object.assign(m.d, { receipt, stage: 6 });
    m.arrival = m.now;
    m.notice = "Radio Salt verified · v Receipt";
  } else {
    m.d.block = true;
    m.notice = "Copy conflict · staging kept · : Retry copy";
  }
  changed(m);
}
export function back(m) {
  let s = pop(m);
  if (s) {
    if (s.kind === "Ask") m.draft = m.commands && !s.ed.value ? null : s;
    if (s.kind === "Confirm") s.yes = false;
    return;
  }
  if (m.focus) {
    m.focus = 0;
    return;
  }
  if (m.route.compare) {
    m.route.compare = false;
    return;
  }
  if (m.history.length) {
    m.route = m.history.pop();
    if (m.route.sources !== undefined) m.route.gen = ++m.gen;
    anchor(m);
  }
}
const select = (m) => (m.focus === 1 ? events(m)[m.event || 0]?.id : m.route.id);
export function events(m) {
  if (m.shared) return rows(m).map((id) => ({ id, label: title(id) + " · " + state(m, id) }));
  return [
    { id: m.route.id, label: "Selected · " + title(m.route.id) },
    ...m.d.threads.slice().reverse(),
    { id: "ferry", label: "Last Ferry · 64%" },
    { id: "orchard", label: "Glass Orchard · match" },
  ].filter((x) => x.id);
}
// A reply is still a private Ask draft. Its target survives navigation and
// session restore independently of the current catalog page.
export function draftLink(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { subject, parent, previous } = value;
  const message = (id) => typeof id === "string" && /^msg-[a-f0-9]{64}$/.test(id);
  if (
    (subject !== undefined &&
      (typeof subject !== "string" || !/^[a-zA-Z0-9._:-]{1,160}$/.test(subject))) ||
    (parent !== undefined && !message(parent)) ||
    (previous !== undefined && !message(previous)) ||
    (parent && previous) || !(parent || previous || subject)
  ) return;
  return { subject, parent, previous };
}
export function ask(m, id, link) {
  if (m.draft && (!id || m.owner)) {
    m.stack.push(m.draft);
    m.draft = null;
    if (link) m.notice = "Draft resumed · original subject kept";
    return;
  }
  if (link) {
    const target = m.owner && draftLink(link);
    if (!target) return m.notice = "Check the subject before asking";
    return sheet(m, "Ask", { ids: [], ed: editor(), link: target, gen: m.gen });
  }
  let ids = id ? [id] : subjects(m);
  sheet(m, "Ask", {
    ids,
    ed: editor(),
    seed: m.route.seed,
    gen: m.gen,
    ...m.commands
      ? {
        labels: ids.map(title),
        query: m.route.q,
        filter: m.route.filter,
        short: m.route.short || m.route.refinement,
        second: m.route.second || m.route.refinement,
      }
      : {},
  });
}
function confirm(m, label, lines, action, data = {}) {
  sheet(m, "Confirm", { label, lines, action, rev: m.d.rev, yes: false, ...data });
}
export function canConfirm(m, s) {
  return (
    m.w >= 48 &&
    m.h >= 14 &&
    m.h >= 7 + s.lines.reduce((n, line) => n + Math.ceil(line.length / (m.w - 5)), 0)
  );
}
export function huntOrder(s) {
  let a = [0, 1, 2, 3].filter(
    (i) => s.sources !== 0 && (s.sources !== 1 || i < 2) && (!s.filter || i < 2),
  );
  const col = [0, 2, 4, 3, 6][s.sort];
  return !s.sort
    ? a
    : a.sort((i, j) =>
      col === 3
        ? releases[i][3].localeCompare(releases[j][3])
        : (releases[i][col] - releases[j][col]) * (col === 4 ? -1 : 1)
    );
}
export function currentHunt(m) {
  return m.stack.findLast((s) => s.kind === "Hunt");
}
function reviewRelease(m, h) {
  const d = m.d,
    i = h.i,
    b = releases[i];
  if (!huntOrder(h).includes(i)) return (m.notice = "Waiting for sources");
  if (i > 1) {
    return (m.notice = i === 2
      ? "Rejected · 2 seeders below 5"
      : "2160p exceeds 1080p · 16.2 GiB exceeds 15 GiB");
  }
  if (!d.accepted.radio) return (m.notice = "Review Get first · g on Radio Salt");
  if (d.pin) return (m.notice = "Already locked · " + d.pin);
  if (m.preset === "offline") return (m.notice = "Offline · fresh check required");
  if (h.stale || m.now - h.seen >= 300000) {
    h.stale = false;
    h.seen = m.now;
    h.delta = true;
    return (m.notice = "Refreshed · SOUTH 21 → 18 seeders · review again");
  }
  confirm(
    m,
    "Use " + b[0] + " once",
    [
      "Radio Salt (1986) · " + (d.partial ? "TIDE" : "NORTH") + " → " + b[0] + " #" + b[8],
      "Pier 21:35 · " + b[2] + " GiB simulated · reserve 4 GiB",
      "2 attempts left · 1 request · 1080p",
      d.partial ? "Retain 384 MiB separately · start at zero" : "No transfer yet · ask if stalled",
    ],
    "pin",
    { id: "radio", h, i },
  );
}
function commit(m, s) {
  if (!canConfirm(m, s)) return (m.notice = "Enlarge for review");
  if (!s.yes) return back(m);
  s.yes = false;
  if (s.rev !== m.d.rev || m.preset === "offline") {
    pop(m);
    return (m.notice = "Changed or offline · review again");
  }
  let d = m.d;
  if (s.action === "pin") {
    const { h, i } = s;
    if (h.stale || m.now - h.seen >= 300000) {
      pop(m);
      return reviewRelease(m, h);
    }
    if (d.pin) return;
    d.pin = releases[i][0];
    d.retained = !!d.partial;
    d.key = "K" + (d.rev + 1) + "-" + releases[i][8];
    go(m, 3, "radio");
    m.notice = d.pin + " locked · waiting for submission";
    if (d.drop) {
      d.pending = d.key;
      m.lost = true;
    }
  } else if (s.action === "resume") {
    if (m.now - m.checked > 15000) {
      pop(m);
      return (m.notice = "Guard expired · check again");
    }
    d.resumed = true;
    pop(m);
    m.notice = "Paper Machines resumed · 384 MiB kept";
  } else if (s.action === "retry") {
    d.alternate = true;
    d.block = false;
    m.publish = true;
    pop(m);
  } else {
    if (d.choices[s.id]) return (m.notice = "Already decided · 5 Review");
    d.choices[s.id] = s.label;
    if (s.action === "get") {
      d.accepted[s.id] = s.year || true;
      if (s.id === "radio") d.hold = s.hold;
      go(m, 3, s.id);
      m.notice = title(s.id) + " accepted · " + (s.hold ? "r Choose release" : "waiting for a run");
    } else {
      m.stack = [];
      go(m, 4);
      m.notice = s.label + " · Demo only";
    }
  }
  changed(m);
}
function review(m, id, plan) {
  if (m.d.choices[id]) return (m.notice = "Already decided · " + m.d.choices[id]);
  if (id === "friday") return sheet(m, "Rule", { id, plan, acquire: false });
  if (id === "visitor") return sheet(m, "Identity", { id, plan });
  if (!suggestions.includes(id) || library.includes(id)) {
    return (m.notice = "Already held or unavailable");
  }
  sheet(m, "Get", { id, hold: false });
}
function batch(m, ids) {
  if (!ids.length) return (m.notice = "No target yet");
  if (hidden(m, ids).length) return sheet(m, "Hidden", { ids });
  const plan = { ids, seed: m.route.seed, friday: false };
  sheet(m, "Preview", { plan, page: 0 });
}
function savePlan(m, plan) {
  if (m.turn) return (m.notice = "Preparing choices · wait");
  sheet(m, "Waiting");
  m.d.preparing = plan;
  changed(m);
  m.turn = { due: m.now + 650, plan, wait: top(m) };
  m.notice = "Saved · " + plan.ids.length + " marked · preparing choices";
}
function submit(m, s) {
  let q = s.ed.value.trim();
  if (m.commands && s.kind === "Ask") {
    if (hidden(m, s.ids).length) return sheet(m, "Hidden", { ids: s.ids });
    if (!m.installed && q === sample && s.seed === "m-4001") {
      pop(m);
      return m.commands.desk("refine", m.route.id);
    }
    return m.commands.ask(s.ed.value, s);
  }
  if (m.shared && s.kind === "Ask") return (m.notice = "Read-only · Esc keeps your draft");
  if (m.shared && q.length > 300) return (m.notice = "Search limit · 300 characters");
  if (s.kind === "Filter") {
    pop(m);
    Object.assign(m.route, { filter: q, short: s.short, second: s.second, refine: s.short });
    anchor(m);
    return;
  }
  if (s.kind === "Find") {
    pop(m);
    let h = currentHunt(m);
    if (h) {
      Object.assign(h, {
        since: m.now,
        seen: m.now,
        sources: 0,
        i: 0,
        filter: false,
        sort: 0,
        delta: false,
      });
      return;
    }
    runSearch(m, q);
    if (m.shared && s.window?.q === q) {
      m.route.window = s.window;
      m.route.id = s.window.ids[0];
    }
    return;
  }
  if (!q) return (m.notice = "Type a request or Ctrl+G for samples");
  if (m.preset === "offline" || !m.ready) {
    return (m.notice = "Draft only · waiting for current reading");
  }
  if (s.gen !== m.gen || hidden(m, s.ids).length) return sheet(m, "Hidden", { ids: s.ids });
  if (m.turn) return (m.notice = "Still preparing choices · keep this draft");
  if (q !== sample && q !== request) {
    return (m.notice = "Demo understands the sample request · Open actions");
  }
  if (q === request && !s.ids.length) return (m.notice = "Attach a title · Ctrl+R");
  pop(m);
  m.d.threads.push({ id: s.ids[0] || "snow", label: q, ids: s.ids });
  changed(m);
  if (q === sample) {
    runSearch(m, "", s.seed || s.ids[0] || "snow", true);
    m.notice = "This search · Mystery + another genre · 89 min max · f Edit";
  } else savePlan(m, { ids: s.ids, seed: s.seed || s.ids[0], friday: true });
}
function open(m, id) {
  if (m.owner) return m.commands.open(id);
  if (id === "find") return execute(m, "find");
  if (id === "sample") return (m.reset = "friday");
  if (id === "check") return (m.notice = "No storefront access in Demo");
  if (id === "browse") return runSearch(m);
  if (id === "taste") return ask(m);
  if (!m.shared && m.route.place === 4 && id && id !== "orchard") {
    const plan = m.d.plans.find((p) => p.ids.includes(id) || (id === "friday" && p.friday));
    return review(m, id, plan);
  }
  if (id && !rows(m).includes(id) && m.focus === 0) {
    return (m.notice = "No longer here · Back / Choose another");
  }
  if (id) sheet(m, "Detail", { id });
}
const curatorActions = [
  ["plan", "Saved decisions", "P"],
  ["friday", "Friday permissions", "G"],
  ["taste", "Taste and votes", "T"],
  ["legacy", "Review existing authority", "L"],
  ["lineup", "Different lineup", "D"],
];
function blocked(m, action) {
  if (m.owner && (action.startsWith("owner.") || action === "history")) return;
  if (
    m.installed &&
    [
      "reset",
      "drop",
      "conflict",
      "partial",
      "sample",
      "phrase",
      "stale",
      "resume",
      "retry",
      "check",
      "config",
    ].includes(action)
  ) return "Use Actions";
  if (
    m.commands &&
    (curatorActions.some(([a]) => a === action) ||
      ["plus", "minus", "undo", "get"].includes(action))
  ) return;
  if (action === "activeOnly") return m.shared && m.route.place === 3 ? undefined : "Open Queue";
  if (m.commands && action === "receipt") {
    return m.commands.saved || rows(m).includes(select(m)) ? undefined : "No saved command";
  }
  if (action === "hunt" && m.commands) {
    return rows(m).includes(select(m)) ? undefined : "Choose a visible subject";
  }
  if (action === "manage") {
    return m.commands && rows(m).includes(select(m)) ? undefined : "Choose a visible subject";
  }
  if (m.shared) {
    if (
      [
        "reset",
        "hunt",
        "get",
        "plus",
        "minus",
        "undo",
        "check",
        "resume",
        "partial",
        "drop",
        "conflict",
        "retry",
        "stale",
        "sample",
        "phrase",
        "receipt",
        "history",
      ].includes(action)
    ) {
      return "Read-only session";
    }
    if (["why", "mark"].includes(action)) {
      return rows(m).includes(select(m)) ? undefined : "Choose a visible title";
    }
    if (action === "sort" && ![1, 2].includes(m.route.place)) return "Sort in Library or Explore";
  }
  const id = select(m),
    d = m.d;
  if (
    [
      "find",
      "ask",
      "places",
      "keys",
      "theme",
      "ascii",
      "plain",
      "reset",
      "quit",
      "replay",
      "still",
      "always",
      "skip",
      "freeze",
      "sample",
      "phrase",
      "insert",
      "history",
      "subjects",
      "clear",
      "help",
      "actions",
      "back",
      "complete",
      "searchKeys",
      "next",
      "prev",
      "cycle",
      "reverse",
      "open",
    ].includes(action)
  ) {
    return;
  }
  if (!m.ready) return "Waiting for a reading";
  if (
    [
      "get",
      "plus",
      "minus",
      "undo",
      "resume",
      "check",
      "partial",
      "drop",
      "conflict",
      "retry",
      "stale",
    ].includes(action) &&
    m.preset === "offline"
  ) {
    return "Offline · draft only";
  }
  if (action === "strip" && (m.route.place > 2 || m.preset === "empty" || m.plain)) {
    return "Open Tonight, Explore or Library in visual mode";
  }
  if (action === "undo" && !d.undo) return "No vote to undo";
  if (action === "compare" && m.route.marks.length < 2) return "Mark two titles";
  if (action === "receipt" && m.focus === 0 && !rows(m).includes(id)) return "Choose a visible row";
  if (action === "receipt" && !["snow", "quay"].includes(id) && !(id === "radio" && d.receipt)) {
    return "No verified delivery";
  }
  if (["hunt", "partial", "drop", "stale", "conflict"].includes(action) && id !== "radio") {
    return "Choose Radio Salt";
  }
  if (["drop", "partial"].includes(action) && d.pin) return "Already locked";
  if (action === "conflict" && d.receipt) return "Already verified";
  if (action === "retry" && !d.block) return "No copy conflict";
  if (["resume", "check"].includes(action) && id !== "paper") return "Queue / Paper Machines";
  if (action === "resume" && (d.resumed || !(m.now - m.checked <= 15000))) {
    return d.resumed ? "Already resumed" : "Check transfer again";
  }
  if (action === "get" && m.route.marks.length) return;
  if (
    ["mark", "plus", "minus", "hunt", "get", "why"].includes(action) &&
    ((!movie(id)[1] && id !== "visitor") || !rows(m).includes(id))
  ) {
    return "Choose a visible title";
  }
  if (m.route.place === 4 && ["mark", "get"].includes(action)) return "Open a choice with Enter";
  if (action === "config") return "Operator CLI only";
}

const definitions = [
  ["places", "Places", "destinations", "", "Jump to a different view"],
  ...names.map((n, i) => [
    "p" + i,
    n,
    "place",
    String(i + 1),
    [
      "Arrivals and questions",
      "Browse suggestions",
      "Browse your collection",
      "Follow transfers and copies",
      "Resolve pending decisions",
    ][i],
  ]),
  ["strip", "Toggle filmstrip", "posters shelf browse", "b", "Switch between posters and rows"],
  ["find", "Find a title", "search", "/", "Search across titles and years"],
  ["filter", "Filter", "narrow", "f", "Narrow these results locally"],
  ["unfilter", "Clear filters", "", "F", "Show the original results"],
  ["sort", "Sort", "", "s", "Cycle policy, title and runtime"],
  ["ask", "Ask", "prompt", "a", "Write a request for review"],
  ["history", "Conversation", "threads", "t", "Read previous turns"],
  ["why", "Show evidence", "reason", "i", "See sources and selection reasons"],
  ["mark", "Mark", "select", " ", "Toggle the current title"],
  ["compare", "Compare marks", "", "c", "Check marked titles side by side"],
  ["clear", "Clear marks", "", "x", "Remove all marks"],
  ["get", "Review Get", "request", "g", "Preview the selected titles"],
  ["hunt", "Compare releases", "hunt", "r", "Compare sources, size and seeders"],
  ["receipt", "Show receipt", "file", "v", "Inspect the verified copy"],
  ["plus", "More like this", "vote", "+", "Vote and browse related titles"],
  ["minus", "Less like this", "vote", "-", "Reduce similar suggestions"],
  ["undo", "Undo vote", "", "u", "Restore the previous vote"],
  ["check", "Check transfer again", "stuck", "", "Read status and network guard"],
  ["resume", "Resume", "pause", "", "Review the owner pause from Dec 17"],
  ["retry", "Retry copy", "conflict", "", "Review an alternate destination"],
  ["partial", "Retained partial · TIDE", "stall", "", "Simulate a stalled copy"],
  ["stale", "Stale evidence", "expire", "", "Require a fresh source check"],
  ["drop", "Drop response once", "lost", "", "Test recovery with the same key"],
  ["conflict", "Inject copy conflict", "fail", "", "Simulate a destination conflict"],
  ["sample", "Sample refinement", "weirder", "", "Fill Ask with the sample refinement"],
  ["phrase", "Sample Friday request", "surprise", "", "Fill Ask with the Friday request"],
  ["insert", "Insert line", "", "", "Add a line in Ask"],
  ["subjects", "Change subjects", "", "^R", "Review attached titles"],
  ["replay", "Replay intro", "", "", "Play the opening on this view"],
  ["freeze", "Replay still", "", "", "Hold the opening artwork"],
  ["still", "Still", "motion", "", "Reduce motion"],
  ["skip", "Skip intro", "", "", "Go directly to the list"],
  ["always", "Always play intro", "", "", "Show the opening on return"],
  ["theme", "Theme preview", "light dark inherit", "", "Preview light, dark or inherited colors"],
  ["ascii", "ASCII glyphs", "", "", "Toggle simple drawing characters"],
  ["plain", "Plain sequential view", "", "", "Toggle sequential text"],
  ["config", "Apply configuration"],
  ["reset", "Reset demo", "", "", "Create a separate demo session"],
  ["keys", "Keys", "help", "?", "Browse keyboard shortcuts"],
  ["actions", "Actions", "menu", ":", "Find a command by name"],
  ["quit", "Quit", "detach", "q", "Leave this demo session"],
];
export const registry = definitions.map(([id, label, syn = "", key, description]) => ({
  id,
  label,
  syn,
  key,
  description,
}));
const bindings = new Map();
for (let a of registry) {
  if (a.key) {
    if (bindings.has(a.key)) throw Error("Duplicate " + a.key);
    bindings.set(a.key, a.id);
  }
}
export const mode = (m) => top(m)?.kind || ["List", "Agent", "Prompt", "Places"][m.focus];
export const isEditor = (s) => s?.ed !== undefined;
export function menu(m, s) {
  let q = s.ed.value.toLowerCase().trim();
  const priorities = select(m) === "paper"
    ? ["check", "resume", "hunt", "receipt"]
    : select(m) === "radio"
    ? ["hunt", "why", "get", "mark"]
    : ["why", "plus", "receipt", "ask"];
  const actions = m.shared && m.route.place === 3
    ? [...registry, {
      id: "activeOnly",
      label: "Active only",
      syn: "queue",
      key: "A",
      description: "Toggle recent deliveries",
    }]
    : [...registry];
  if (m.owner) actions.push(...m.commands.actions);
  if (m.commands && !m.installed) {
    actions.push(
      ...curatorActions.map(([id, label, key]) => ({
        id,
        label,
        key,
        syn: "curator",
        description: "Review " + label,
      })),
    );
  }
  if (m.commands) {
    actions.push({
      id: "manage",
      label: "Manage copy or identity",
      syn: "check files report wrong release remove archive restore missing link exclude series",
      key: "M",
      description: "Review one subject and receipt history",
    });
  }
  let entries = actions.filter((a) =>
    !m.installed ||
    ![
      "reset",
      "drop",
      "conflict",
      "partial",
      "sample",
      "phrase",
      "stale",
      "resume",
      "retry",
      "check",
      "config",
    ].includes(a.id)
  ).map((a) => {
    if (m.shared) {
      const descriptions = {
        sort: "Cycle delivery, title and reverse title",
        ask: m.owner
          ? "Find a title or save a question"
          : m.commands
          ? "Get Fixture S01E02"
          : "Keep a local draft",
        quit: m.installed ? "Detach and keep the current session" : undefined,
        history: m.owner ? "Open saved conversations and proposals" : undefined,
        receipt: m.commands ? "Check key or open receipt" : undefined,
        filter: "Filter the loaded window",
        p1: "Search the catalog",
        p4: "Read open questions",
      };
      if (descriptions[a.id]) a = { ...a, description: descriptions[a.id] };
    }
    let reason = blocked(m, a.id);
    const owner = m.stack.at(-2);
    if (m.stack.some((x) => x.kind === "Confirm") && !["keys", "actions"].includes(a.id)) {
      reason = "Back out of confirmation";
    }
    if (["insert", "subjects"].includes(a.id) && owner?.kind !== "Ask") reason = "Open Ask";
    const priority = priorities.indexOf(a.id);
    let rank = reason ? 10 : 0;
    if (q && a.label.toLowerCase().startsWith(q)) rank -= 3;
    if (!q && priority >= 0 && s.kind === "Actions" && (!reason || select(m) === "paper")) {
      rank = priority - 5;
    }
    return { ...a, reason, rank };
  });
  const filtered = entries.filter((a) =>
    (a.label + " " + a.syn + " " + (a.key || "")).toLowerCase().includes(q)
  );
  // Re-evaluate reasons on every paint but keep the order of an open menu
  // stable as guard readings expire or a session changes in another terminal.
  if (s.order && s.query === q) {
    const byId = new Map(filtered.map((a) => [a.id, a]));
    return s.order.map((id) => byId.get(id));
  }
  filtered.sort((a, b) => a.rank - b.rank);
  s.order = filtered.map((a) => a.id);
  s.query = q;
  return filtered;
}
function execute(m, action) {
  let id = select(m),
    r = m.route,
    d = m.d,
    s = top(m);
  const reason = blocked(m, action);
  if (reason) return (m.notice = reason);
  if (/^p\d$/.test(action)) return go(m, Number(action[1]));
  if (m.owner && (action.startsWith("owner.") || action === "history")) {
    return m.commands.desk(action, id);
  }
  if (m.commands && curatorActions.some(([a]) => a === action)) return m.commands.desk(action, id);
  if (m.commands && ["plus", "minus", "undo"].includes(action)) {
    return m.commands.desk("taste", id, action);
  }
  if (m.commands && action === "get") {
    const ids = subjects(m);
    if (hidden(m, ids).length) return sheet(m, "Hidden", { ids });
    return m.commands.ask("Review Get", {
      ids,
      gen: m.gen,
      seed: r.seed,
      labels: ids.map(title),
      query: r.q,
      filter: r.filter,
    });
  }
  if (m.commands && action === "hunt") return m.commands.manage(s?.id || id, true);
  if (m.commands && action === "manage") return m.commands.manage(id);
  if (m.commands && action === "receipt") return m.commands.receipt(id);
  switch (action) {
    case "strip":
      r.strip = !r.strip;
      r.compare = false;
      m.focus = 0;
      break;
    case "quit":
      m.exit = true;
      break;
    case "find":
    case "filter":
      sheet(m, action === "find" ? "Find" : "Filter", {
        ed: editor(action === "filter" ? r.filter : ""),
        short: r.short ?? r.refine,
        second: r.second,
      });
      break;
    case "activeOnly":
      r.activeOnly = !r.activeOnly;
      break;
    case "unfilter":
      r.activeOnly = false;
      r.filter = "";
      r.refine = r.short = r.second = false;
      if (m.commands && r.collection) runSearch(m);
      anchor(m);
      break;
    case "ask":
      ask(m, s?.id || (m.focus === 1 ? id : null));
      break;
    case "subjects":
      if (s?.kind !== "Ask") return (m.notice = "Open Ask first");
      if (s.chatId) return (m.notice = "Start another chat to change subjects");
      sheet(m, "Subjects", { ask: s });
      break;
    case "sample":
    case "phrase":
      if (s?.kind !== "Ask") ask(m);
      top(m).ed = editor(action === "sample" ? sample : request);
      break;
    case "insert":
      edit(s.ed, "^J");
      break;
    case "history":
      sheet(m, "History", { id });
      break;
    case "why":
      sheet(m, "Evidence", { id: s?.id || id, release: currentHunt(m)?.i });
      break;
    case "receipt":
      sheet(m, "Receipt", { id });
      break;
    case "places":
      sheet(m, "Destinations", { i: r.place });
      break;
    case "keys":
    case "actions":
      sheet(m, action === "keys" ? "Keys" : "Actions", { ed: editor(), id: s?.id || id });
      break;
    case "sort":
      r.sort = (r.sort + 1) % 3;
      m.notice = "Sort · " +
        (m.shared ? ["delivery", "title", "reverse title"] : ["policy", "title", "length"])[r.sort];
      break;
    case "mark":
      if (r.marks.includes(id)) r.marks = r.marks.filter((x) => x !== id);
      else r.marks.push(id);
      if (r.marks.length < 2) r.compare = false;
      break;
    case "clear":
      r.marks = [];
      r.compare = false;
      break;
    case "compare":
      if (hidden(m).length) return sheet(m, "Hidden", { ids: r.marks });
      r.compare = !r.compare;
      r.page = 0;
      break;
    case "get":
      batch(m, subjects(m));
      break;
    case "plus":
    case "minus": {
      let vote = action === "plus" ? "+" : "-";
      if (d.votes[id] !== vote) {
        d.undo = { id, old: d.votes[id] };
        d.votes[id] = vote;
        changed(m);
      }
      if (vote === "+") runSearch(m, "", id);
      m.notice = (vote === "+" ? "More" : "Less") + " like " + title(id) + " · u Undo";
      break;
    }
    case "undo":
      d.votes[d.undo.id] = d.undo.old;
      delete d.undo;
      changed(m);
      m.notice = "Vote undone";
      break;
    case "hunt":
      sheet(m, "Hunt", { id, sort: 0, pin: 0, seen: m.now, stale: m.stale });
      m.stale = false;
      break;
    case "partial":
    case "drop":
    case "conflict":
      d[action] = true;
      changed(m);
      m.notice = registry.find((a) => a.id === action).label + " · on";
      break;
    case "stale":
      if (currentHunt(m)) currentHunt(m).stale = true;
      else m.stale = true;
      m.notice = "Evidence expired · Enter to refresh";
      break;
    case "check":
      m.checked = m.now;
      m.notice = "VPN checked · : Resume · 384 MiB kept";
      break;
    case "resume":
      confirm(
        m,
        "Resume",
        ["Paper Machines · owner pause Dec 17", "384 MiB retained · VPN checked"],
        "resume",
        { id },
      );
      break;
    case "retry":
      confirm(m, "Copy separately", ["Keep conflicting file · verify new destination"], "retry", {
        id: "radio",
      });
      break;
    case "replay":
    case "freeze":
      m.intro = {
        replay: true,
        start: m.now,
        still: action === "freeze" || m.mode === "Still",
        persistent: action === "freeze",
      };
      break;
    case "still":
    case "skip":
    case "always":
      m.mode = d.pref = action[0].toUpperCase() + action.slice(1);
      changed(m);
      m.notice = "Intro · " + m.mode;
      break;
    case "theme":
      sheet(m, "Theme");
      break;
    case "ascii":
    case "plain":
      m[action] = !m[action];
      break;
    case "reset":
      m.reset = "friday";
      break;
  }
}
const moves = { Down: 1, Up: -1, j: 1, k: -1, Home: -Infinity, End: Infinity, PgUp: -6, PgDn: 6 };
const clamp = (i, n) => Math.max(0, Math.min(i, n - 1));
function navKey(m, k) {
  let r = m.route,
    id = select(m);
  if (m.commands && r.place === 2 && !m.focus) {
    const row = windowCard(r.window, id);
    const shelf = k === "S"
      ? "shows"
      : k !== "Enter"
      ? null
      : row?.phase === "series"
      ? row.key
      : row?.phase === "season"
      ? row.id.slice(7)
      : null;
    if (shelf) {
      go(m, 2);
      Object.assign(m.route, { shelf, strip: false, sort: 1 });
      return;
    }
  }
  if (m.owner) {
    const action = m.commands.actions.find((a) => a.key && a.key === k);
    if (action) return execute(m, action.id);
  }
  const curator = m.commands && !m.installed && curatorActions.find((a) => a[2] === k);
  if (curator) return execute(m, curator[0]);
  if (k === "M" && m.commands) return execute(m, "manage");
  if (k === "A" && m.shared && r.place === 3) return execute(m, "activeOnly");
  if (
    k === "Enter" && !m.focus && r.activeOnly && r.window?.pin?.recent && r.window.pin.id === id
  ) {
    r.activeOnly = false;
    return;
  }
  if (k === "Tab" || k === "S-Tab") {
    m.focus = (m.focus + (k === "Tab" ? 1 : 3)) % 4;
    if (m.focus === 3) {
      m.place = r.place;
      if (m.w < 76 || m.h < 22) {
        m.focus = 0;
        execute(m, "places");
      }
    }
    return;
  }
  if (r.compare && r.marks.length > 2 && ["PgDn", "PgUp"].includes(k)) {
    r.page = clamp(r.page + (k === "PgDn" ? 1 : -1), Math.ceil(r.marks.length / 2));
    return;
  }
  if (Object.hasOwn(moves, k)) {
    let a = rows(m),
      delta = moves[k];
    if (m.focus === 3) m.place = clamp(m.place + delta, 5);
    else if (m.focus === 1) m.event = clamp((m.event || 0) + delta, events(m).length);
    else if (a.length) {
      if (!m.focus && r.strip && !r.compare && !m.plain && ["Down", "Up"].includes(k)) {
        const { columns, tracks } = filmGrid(m, a.length);
        if (tracks === 2) {
          const row = Math.floor(a.indexOf(id) / columns);
          if (row + delta < 0 || (row + delta) * columns >= a.length) return;
          delta *= columns;
        }
      }
      if (m.shared && r.window && !r.filter && !r.show) {
        const { start, total } = r.window;
        const target = clamp(start + a.indexOf(id) + delta, total);
        if (target < start || target >= start + a.length) {
          r.jump = target;
          return;
        }
      }
      r.id = a[clamp(a.indexOf(id) + delta, a.length)];
    }
    return;
  }
  if (k === "Enter" || k === "Right") {
    if (m.focus === 3) return go(m, m.place);
    if (m.focus === 2) return ask(m);
    return open(m, id);
  }
  if (bindings.has(k)) execute(m, bindings.get(k));
}
export function options(m, s) {
  switch (s.kind) {
    case "Preview":
      return [...s.plan.ids, ...(s.plan.friday ? ["friday"] : [])].slice(
        (s.page || 0) * 8,
        (s.page || 0) * 8 + 8,
      );
    case "Identity":
      return ["1978 · M. Ives · 78 min", "2003 · R. Holt · 81 min", "Leave for later", "Decline"];
    case "Rule":
      return ["Suggest", "Acquire", "Decline"];
    case "Get":
      return ["Hold for my choice", "Review Get", "Decline"];
    case "Subjects":
      if (s.ask.link) return ["Detach and use current selection", "Detach and remove context"];
      return [
        "Replace with current selection",
        "Remove all",
        ...s.ask.ids.map((id) => "Remove " + title(id)),
      ];
    case "Destinations":
      return names;
    case "Theme":
      return ["inherit", "light", "dark"];
    case "Hidden":
      return ["Back", "Show marks", "Clear hidden"];
    case "History":
      return events(m)
        .filter((e) => s.all || e.id === s.id)
        .map((e) => e.label);
    case "Completion":
      return [
        "Actions",
        "Keys",
        ...(s.owner.kind === "Ask"
          ? m.shared ? [] : ["Sample refinement", "Sample Friday request"]
          : s.matches.map(title)),
      ];
    default:
      return [];
  }
}
function choose(m, s) {
  const i = s.i,
    id = s.id;
  switch (s.kind) {
    case "Destinations":
      return go(m, i);
    case "Preview":
      return review(m, options(m, s)[i], s.plan);
    case "Identity":
      if (i === 2) return back(m);
      if (i !== 3) {
        return confirm(
          m,
          "Get once",
          [
            "The Visitor (" + [1978, 2003][i] + ") · " + ["M. Ives", "R. Holt"][i],
            "1 film · size unknown · no recurrence",
          ],
          "get",
          { id, year: [1978, 2003][i] },
        );
      }
      break;
    case "Get":
      if (i !== 2) {
        return confirm(
          m,
          "Get once",
          [
            full(id) + " · 1 film · " + (id === "radio" ? "2.4 GiB simulated" : "size unknown"),
            (s.hold ? "Hold for my choice" : "Automatic pick") + " · no recurrence",
          ],
          "get",
          { id, hold: s.hold },
        );
      }
      break;
    case "Rule":
      if (i !== 2) {
        return confirm(
          m,
          i ? "Authorize Fridays" : "Save suggestions only",
          [
            "Like " + title(s.plan.seed) + " · " + (i ? "Acquire" : "Suggest") + " 1 US mystery",
            "Fri 10:00 America/New_York · Dec 25",
            "Until paused · replaces no rule",
            "4 GiB/film & week · shared 20/week",
            "$0 · keep 20 GiB free · never remove",
            "Prefer 2 genres · 89m cap this search only",
          ],
          "rule",
          { id },
        );
      }
      break;
    case "Hidden":
      pop(m);
      if (i === 1) {
        const ids = s.ids;
        if (m.shared) {
          Object.assign(m.route, { filter: "", short: false, second: false });
          if (hidden(m, ids).length) return m.notice = "Marked items outside this reading";
          m.route.id = ids[0];
          return;
        }
        go(m, 1, ids[0]);
        Object.assign(m.route, { show: ids, marks: [...ids] });
      }
      if (i === 2) m.route.marks = m.route.marks.filter((x) => rows(m).includes(x));
      return;
    case "Theme":
      m.theme = options(m, s)[i];
      return back(m);
    case "History":
      return sheet(m, "Detail", { id: events(m).filter((e) => s.all || e.id === s.id)[i]?.id });
    case "Subjects":
      delete s.ask.link;
      delete s.ask.submitted;
      if (i === 0) {
        s.ask.ids = subjects(m);
        s.ask.gen = m.gen;
        s.ask.seed = m.route.seed;
      } else if (i === 1) s.ask.ids = [];
      else s.ask.ids.splice(i - 2, 1);
      if (m.commands) s.ask.labels = s.ask.ids.map(title);
      return back(m);
    case "Completion":
      pop(m);
      if (i < 2) return execute(m, i ? "keys" : "actions");
      if (s.owner.kind === "Ask") return execute(m, i === 2 ? "sample" : "phrase");
      s.owner.ed = editor(title(s.matches[i - 2]));
      return;
  }
  confirm(
    m,
    "Decline",
    ["Only " + (id === "friday" ? "this Friday rule" : title(id)) + " · keep other choices"],
    "decline",
    { id },
  );
}
function menuKey(m, s, k, e) {
  let entries = menu(m, s),
    a = entries[s.i];
  if (k === "Enter" && a) {
    if (a.reason) return (m.notice = a.reason);
    pop(m);
    return execute(m, a.id);
  }
  if (k === "Tab" && a) {
    s.ed = editor(a.label);
    s.i = 0;
    return;
  }
  if (
    ["Down", "Up", "PgUp", "PgDn", "Home", "End"].includes(k) &&
    (!s.ed.value || !["Home", "End"].includes(k))
  ) {
    s.i = clamp(s.i + moves[k], entries.length);
    return;
  }
  if (s.kind === "Keys" && k === "/" && !s.ed.value) {
    s.searching = true;
    return;
  }
  s.i = 0;
  m.notice = edit(s.ed, e.key, e.text) || "";
}
function huntKey(m, s, k) {
  let a = huntOrder(s);
  if (Object.hasOwn(moves, k)) s.i = a[clamp(a.indexOf(s.i) + moves[k], a.length)] ?? s.i;
  else if (k === "Enter" || k === "Right") reviewRelease(m, s);
  else if (k === " ") s.pin = s.i;
  else if (k === "s") s.sort = (s.sort + 1) % 5;
  else if (k === "f") {
    if (s.i > 1) return (m.notice = "Move to an eligible row first");
    s.filter = !s.filter;
  } else if (["a", "i", "/"].includes(k)) execute(m, bindings.get(k));
}
export function input(m, e) {
  if (e.key === "Mouse") {
    const s = top(m);
    if (m.owner && s?.kind === "Episode" && m.mouse && !m.plain) return m.commands.mouse(s, e);
    if (
      m.mouse && !m.plain && s?.hunt && s.phase === "review" && !s.help && !s.inspect &&
      e.target?.edition === s.result.hunt.edition
    ) {
      if (e.button === 0) s.i = e.target.release;
      if (e.button === 64 || e.button === 65) {
        m.commands.key(s, e.button === 64 ? "Up" : "Down", false);
      }
      return;
    }
    if (!m.mouse || m.plain || m.lost || m.intro || e.stamp || top(m) || !m.ready || !e.target) {
      return;
    }
    const { place, id } = e.target;
    if (place !== undefined && e.button === 0) return execute(m, "p" + place);
    if (!id || !rows(m).includes(id)) return;
    m.focus = 0;
    if (e.button === 0) m.route.id = id;
    if (e.button === 64 || e.button === 65) navKey(m, e.button === 64 ? "k" : "j");
    return;
  }
  let k = e.key === "Text" ? e.text : e.key;
  if (k === "^D" || (k === "^C" && m.now - m.interrupt < 900)) {
    m.exit = true;
    return;
  }
  if (k === "^C") {
    m.interrupt = m.now;
    k = "Esc";
  }
  if (m.w < 32 || m.h < 8) {
    if (k === "q") m.exit = true;
    if (k === "?" || k === "F1") m.tinyKeys = !m.tinyKeys;
    return;
  }
  if (top(m)?.kind === "Episode") return m.commands.key(top(m), k, e.deliberate, e);
  if (m.lost) {
    if (k === "q") m.exit = true;
    if (k === "Enter" && m.d.pending === m.d.key) {
      m.lost = false;
      delete m.d.pending;
      changed(m);
      m.notice = m.d.key + " found · " + m.d.pin + " locked once";
    }
    return;
  }
  m.notice = "";
  const intro = e.stamp === undefined ? m.intro : e.stamp;
  if (intro) {
    m.intro = null;
    if (k === "Esc") return;
    if (!intro.replay) {
      if (k === "Enter") return go(m, 0);
      if (["/", ":", "?", "Tab", "^G", "F1"].includes(k)) {
        return execute(
          m,
          { "/": "find", ":": "actions", "?": "keys", Tab: "places", "^G": "ask", F1: "keys" }[k],
        );
      }
      if (e.key === "Text" || k === "Paste") execute(m, "find");
      else return;
    }
  }
  let s = top(m);
  if (!s && m.focus === 0 && m.route.strip && !m.route.compare && !m.plain) {
    if (k === "Esc") {
      m.route.strip = false;
      return;
    }
    if (k === "Right") k = "j";
    if (k === "Left") k = "k";
  }
  if (k === "Esc" || (k === "Left" && !isEditor(s) && s?.kind !== "Confirm")) return back(m);
  if (k === "^P") {
    if (s?.kind === "Ask") return execute(m, "subjects");
    for (let p of m.stack) if (p.kind === "Confirm") p.yes = false;
    return ask(m, s?.id);
  }
  if (k === "F1" || (k === "?" && !isEditor(s))) return execute(m, "keys");
  if (k === "^G" || (k === ":" && !isEditor(s))) return execute(m, "actions");
  if (!s) {
    if (k === "Paste") {
      execute(m, "find");
      m.notice = edit(top(m).ed, k, e.text);
      return;
    }
    return navKey(m, k);
  }
  if (["Keys", "Actions"].includes(s.kind)) return menuKey(m, s, k, e);
  if (isEditor(s)) {
    if (k === "Tab" || k === "S-Tab") {
      const matches = s.kind === "Find" ? findMatches(m, s) : s.kind === "Filter" ? rows(m) : [];
      return sheet(m, "Completion", {
        owner: s,
        matches,
        i: s.kind === "Find" && s.ed.value.trim() && matches.length ? 2 : 0,
      });
    }
    if (m.shared && s.kind === "Filter" && ["^R", "^J"].includes(k)) return;
    if (s.kind === "Filter" && k === "^R") {
      s.short = !s.short;
      return;
    }
    if (s.kind === "Filter" && k === "^J") {
      s.second = !s.second;
      return;
    }
    if (k === "^R" && s.kind === "Ask") return execute(m, "subjects");
    if (s.kind === "Ask" && m.ownerAsk && k === "^T" && s.chatId) {
      return m.commands.thread(s.chatId, true);
    }
    if (s.kind === "Ask" && m.ownerAsk && ["PgUp", "PgDn"].includes(k)) {
      s.chatScroll = Math.max(
        0,
        (s.chatScroll || 0) + (k === "PgUp" ? 1 : -1) * Math.max(1, m.h - 8),
      );
      return;
    }
    if (k === "Enter") return submit(m, s);
    m.notice = edit(s.ed, e.key, e.text) || "";
    return;
  }
  if (s.kind === "Confirm") {
    if (k === "Right" && canConfirm(m, s)) s.yes = true;
    if (k === "Left") s.yes = false;
    if (k === "Enter") commit(m, s);
    return;
  }
  if (s.kind === "Hunt") return huntKey(m, s, k);
  if (s.kind === "Waiting") return;
  if (s.kind === "Get" && k === " " && s.i === 0) {
    s.hold = !s.hold;
    return;
  }
  if (s.kind === "History" && k === "t") {
    s.all = !s.all;
    s.i = 0;
    return;
  }
  if (s.kind === "History" && k === "a") return execute(m, "ask");
  if (["Detail", "Evidence", "Receipt"].includes(s.kind)) {
    if (Object.hasOwn(moves, k)) s.i = clamp(s.i + moves[k], s.length || 10);
    if (k === "Enter") sheet(m, s.kind === "Detail" ? "Evidence" : "Detail", { id: s.id });
    if (["i", "v", "r", "a"].includes(k)) execute(m, bindings.get(k));
    return;
  }
  if (s.kind === "Preview" && ["PgDn", "PgUp"].includes(k)) {
    s.page = clamp(
      (s.page || 0) + (k === "PgDn" ? 1 : -1),
      Math.ceil((s.plan.ids.length + Number(s.plan.friday)) / 8),
    );
    s.i = 0;
    return;
  }
  let a = options(m, s);
  if (k === "Enter" && a.length) return choose(m, s);
  if (k === "Tab" || k === "S-Tab" || Object.hasOwn(moves, k)) {
    s.i = clamp(s.i + (k === "Tab" ? 1 : k === "S-Tab" ? -1 : moves[k]), a.length);
  }
}
