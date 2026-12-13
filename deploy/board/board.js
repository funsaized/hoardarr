import { jacket } from "./artwork.js";
import { briefShelf } from "./briefs.js";
import { libraryActions } from "./actions.js";
import { commandGroups, stepDescriptions, workflowDescriptions } from "./reference.js";
const $ = (id) => document.getElementById(id);
const when = (value) =>
  value && Number.isFinite(new Date(value).getTime())
    ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : "";
function age(ms) {
  if (ms == null) return "no reading";
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  return s < 60
    ? s + "s ago"
    : s < 3600
    ? Math.floor(s / 60) + "m ago"
    : Math.floor(s / 3600) + "h ago";
}
function bytes(n) {
  if (!Number.isFinite(n)) return "";
  const i = Math.min(4, Math.floor(Math.log(Math.max(1, n)) / Math.log(1024)));
  return (n / 1024 ** i).toFixed(i ? 1 : 0) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][i];
}
function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v != null && v !== false) node.setAttribute(k, v === true ? "" : String(v));
  }
  node.append(...children.flat(Infinity).filter((c) => c != null && c !== false && c !== 0));
  return node;
}
const tag = (t, c, ...kids) => el(t, { class: c }, ...kids);
const btn = (action, text, extra = {}) =>
  el("button", { "data-action": action, type: "button", ...extra }, text);
const empty = (t) => tag("p", "empty", t);
const keyOf = (n) => n.nodeType === 1 ? n.getAttribute("data-key") : null;
// Patch in place so a live reading cannot reset focus, text selection, scrolling, or native disclosures.
function patch(parent, children) {
  const keys = new Map(Array.from(parent.children, (n) => [keyOf(n), n]).filter(([k]) => k));
  let cursor = parent.firstChild;
  for (const next of children) {
    const key = keyOf(next);
    const old = key ? keys.get(key) : cursor;
    if (!old || old.nodeName !== next.nodeName || keyOf(old) !== key) {
      parent.insertBefore(next, cursor);
      continue;
    }
    if (old !== cursor) parent.insertBefore(old, cursor);
    if (old.nodeType === 3) { if (old.data !== next.data) old.data = next.data; }
    else {
      for (const a of [...old.attributes]) {
        if (
          !next.hasAttribute(a.name) && !(old.tagName === "DETAILS" && a.name === "open") &&
          !(old.hasAttribute("data-artwork-failed") &&
            ["data-artwork-failed", "hidden"].includes(a.name) &&
            old.getAttribute("src") === next.getAttribute("src"))
        ) {
          old.removeAttribute(a.name);
        }
      }
      for (const a of next.attributes) {
        if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
      }
      if (old.classList.contains("brief-form")) {
        cursor = old.nextSibling;
        continue;
      }
      old.onclick = next.onclick;
      old.onsubmit = next.onsubmit;
      old.onchange = next.onchange;
      old.oninput = next.oninput;

      const nextValue = next.value;
      if (!["stream", "brief-schedule"].includes(old.id)) patch(old, [...next.childNodes]);
      if (old.tagName === "SELECT" && !old.closest(".brief-form") && old.value !== nextValue) {
        old.value = nextValue;
      }
      if (
        old.tagName === "INPUT" && old.type === "search" && old !== document.activeElement &&
        old.value !== nextValue
      ) {
        old.value = nextValue;
      }
    }
    cursor = old.nextSibling;
  }
  while (cursor) {
    const after = cursor.nextSibling;
    cursor.remove();
    cursor = after;
  }
}
function draw(id, ...nodes) {
  patch($(id), nodes.flat(Infinity).filter(Boolean));
}
const destinations = {
  today: "Today",
  library: "Library",
  discover: "Discover",
  activity: "Activity",
  ask: "Ask",
  automation: "Automation",
  decisions: "Decisions",
};
const sections = {
  transfers: "Transfers",
  deliveries: "Deliveries",
  requests: "Requests",
  repairs: "Repairs",
  operations: "Operations",
  feed: "Service feed",
  stats: "Stats",
  reference: "Reference",
};
const names = { ...destinations, ...sections };
const pending = new Map();
let data,
  readingRoute,
  serial = 0,
  routeReads,
  online = true,
  connected = false,
  timer,
  stream,
  backoff = 1000,
  dirty = false,
  refreshing;
let receiptObserver, acknowledgement, fileRevision;
let samples,
  components,
  inbox = [],
  conversation,
  chat,
  feed,
  paused = false,
  logs = [],
  operation,
  historyRows = [],
  preview,
  workflows,
  historyMatches,
  requestStatus,
  files,
  events,
  taskError = "";
const owner = () => !!data && online && readingRoute === serial;
const p = () => new URLSearchParams(location.search);
function state() {
  const q = Object.fromEntries(p());
  let view =
    ({ home: "today", briefs: "discover", attention: "decisions", catalog: "library" })[q.view] ||
    q.view;
  if (view === "library") {
    q.kind = ({ shows: "series", movies: "movie", episodes: "episode" })[q.kind] || q.kind;
    if (q.sort === "delivered") q.sort = "delivery";
  }
  if (!Object.hasOwn(names, view)) view = q.brief ? "discover" : q.item ? "library" : "today";
  if (view === "activity") view = Object.hasOwn(sections, q.section) ? q.section : "deliveries";
  if (q.message || q.subject && view === "today") view = "ask";
  return {
    ...q,
    view,
    id: view === "ask" ? undefined : q.item || q.ep || q.feature,
    q: q.q || "",
    page: Number(q.page) || 1,
  };
}
const inputFor = (s) => {
  const view =
    ["library", "transfers", "deliveries", "requests", "decisions", "repairs", "automation"]
        .includes(s.view)
      ? s.view
      : "today";
  const positive = (v) => Number.isSafeInteger(+v) && +v > 0 && +v <= 50000 ? +v : 1;
  const valid = (v, allowed) => allowed.includes(v) ? v : undefined;
  return {
    view,
    item: s.id?.slice(0, 180),
    receipt: s.id ? s.receipt || undefined : undefined,
    page: positive(s.page),
    detailPage: positive(s.detailPage),
    candidatePage: positive(s.candidatePage),
    intentPage: positive(s.intentPage),
    season: s.season && /^\d{1,5}$/.test(s.season) ? +s.season : undefined,
    kind: valid(s.kind, ["episode", "series", "movie"]),
    q: s.q.slice(0, 300),
    sort: valid(s.sort, ["release", "delivery", "title-desc"]),
    filter: valid(s.filter, ["wanted", "followed", "saved", "archived", "checks", "all"]) ||
      ({ removed: "archived", available: "shelf", active: "wanted" })[s.filter],
    stage: valid(s.stage, ["downloading", "queued", "finishing", "seeding"]),
  };
};
const remember = () =>
  history.replaceState({
    ...history.state,
    y: scrollY,
    top: $("inspector").scrollTop,
    focus: document.activeElement?.closest("[data-key]")?.dataset.key,
    open: [...document.querySelectorAll("details[open]")].map((d) => d.dataset.key).filter(Boolean),
  }, "");
history.scrollRestoration = "manual";
function restore(saved) {
  document.querySelectorAll("details[data-key]").forEach((d) =>
    d.open = saved.open?.includes(d.dataset.key) ?? false
  );
  if (saved.focus) {
    document.querySelector('[data-key="' + CSS.escape(saved.focus) + '"]')?.focus({
      preventScroll: true,
    });
  }
  $("inspector").scrollTop = saved.top || 0;
  scrollTo(0, saved.y || 0);
}
function navigate(change, { reset = false, replace = false } = {}) {
  remember();
  const url = new URL(location.href);
  url.hash = "";
  if (reset) url.search = "";
  else if (!url.searchParams.has("view")) url.searchParams.set("view", state().view);
  for (const [k, v] of Object.entries(change)) {
    if (v == null || v === "") url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  history[replace ? "replaceState" : "pushState"](
    { from: replace ? history.state?.from : location.href },
    "",
    url,
  );
  enter();
}
function go(view, extra = {}) {
  if (view === "library" && !Object.keys(extra).length) {
    const saved = sessionStorage.getItem("shelf");
    if (saved) extra = JSON.parse(saved);
  }
  navigate({ view, ...extra }, { reset: true });
}
function closePane() {
  if (history.state?.from && new URL(history.state.from).origin === location.origin) history.back();
  else {navigate({
      item: null,
      ep: null,
      feature: null,
      receipt: null,
      season: null,
      detailPage: null,
      intentPage: null,
      candidatePage: null,
      request: null,
      run: null,
    });}
}
function enter(saved) {
  serial++;
  // Read cancellation never cancels an accepted or possibly accepted write.
  receiptObserver?.disconnect();
  receiptObserver = acknowledgement = fileRevision = undefined;
  routeReads?.abort();
  routeReads = new AbortController();
  taskError = "";
  samples =
    files =
    events =
    requestStatus =
    historyMatches =
      undefined;
  const s = state();
  if (
    $("notice").textContent === "Marked the selected receipts as seen." ||
    s.view !== "ask" && $("notice").textContent === "Message saved."
  ) say("");
  if (s.view === "library" && !s.id) {
    const { q, kind, sort, filter, page } = s;
    sessionStorage.setItem("shelf", JSON.stringify({ q, kind, sort, filter, page }));
  }
  if (s.view !== "ask" || s.message !== conversation?.id) {
    chat?.close();
    chat = null;
    conversation = null;
  }
  watchFeed();
  renderShell();
  // A previous selection is safe to look at but never to command.
  for (const id of ["results", "inspector", "brief-panel"]) $(id).inert = true;
  $("workspace").setAttribute("aria-busy", "true");
  if (!data && s.view !== "discover") {
    draw("results", el("p", { "data-key": "loading", class: "empty" }, "Reading the library…"));
  }
  void update({ saved, focus: !saved && s.view !== "stats" });
}
window.addEventListener("popstate", () => enter(history.state || {}));
const say = (msg) => $("notice").textContent = msg;
const button = (label, action, attrs = {}) => {
  const b = el("button", { type: "button", ...attrs }, label);
  b.onclick = action;
  return b;
};
const primary = (label, action) => button(label, action, { class: "primary" });
const actionsBar = (...nodes) => tag("div", "item-actions", nodes);
const link = (view, title = names[view], extra = {}) =>
  button(title, () => go(view, extra), {
    "data-key": "go-" + view + "-" + new URLSearchParams(extra),
  });
const panel = (title, ...content) => tag("section", "panel", tag("h2", "", title), content);
const info = (title, ...content) =>
  el("details", { "data-key": "info-" + title }, el("summary", {}, title), content);
const facts = (pairs) =>
  tag(
    "dl",
    "facts",
    pairs.filter(([, v]) => v != null && v !== "").map((
      [label, v],
    ) => [el("dt", {}, label), el("dd", {}, String(v))]),
  );
const technical = (value, label = "Technical evidence") =>
  info(label, el("pre", {}, JSON.stringify(value, null, 2)));
const select = (label, options, value, change) => {
  const node = el(
    "select",
    { "aria-label": label, "data-key": "select-" + label },
    options.map(([id, title]) =>
      el("option", { value: id, selected: String(id) === String(value) }, title)
    ),
  );
  node.onchange = (e) => change(e.target.value);
  return node;
};
function search(label = "Search titles, year or episode") {
  const form = el(
    "form",
    { class: "search", "data-key": "search" },
    el("input", {
      type: "search",
      name: "q",
      "data-key": "query",
      value: state().q,
      placeholder: label,
      "aria-label": label,
      maxlength: 300,
    }),
    el("button", { type: "submit" }, "Search"),
  );
  form.onsubmit = (e) => {
    e.preventDefault();
    navigate({ q: new FormData(e.currentTarget).get("q").trim(), page: null, item: null });
  };
  return form;
}
// Correlation is supplied by the service only when timing is enabled. No owner data in marks.
const traceIds = new WeakMap(), boundaries = new WeakMap();
function traceFrame(value, stage) {
  const id = traceIds.get(value);
  if (!id) return;
  const start = performance.now();
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      console.debug(
        JSON.stringify({ perf: 1, id, stage, at: Date.now(), ms: performance.now() - start }),
      );
    })
  );
}
async function api(url, options = {}) {
  const timeout = AbortSignal.timeout(90000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const res = await fetch(url, { ...options, signal });
  if (!res.ok) {
    const result = await res.json().catch(() => ({}));
    const status =
      result.evidence?.state === "needs-review" && Number.isFinite(result.evidence.bytesRemoved)
        ? " Removal stopped for review. " + result.evidence.bytesRemoved.toLocaleString() +
          " bytes removed. Check the local files and start a new preview."
        : result.evidence?.state === "resolve-again"
        ? " Search again to review the current matches."
        : result.evidence?.state
        ? " Saved state · " + result.evidence.state + "."
        : "";
    const error = Error(
      (res.status === 423
        ? "Storage, admission or maintenance is blocking this change. Check Automation."
        : res.status === 403
        ? "This address cannot access the private library."
        : res.status === 409
        ? "Evidence changed or a command is running. Review the current record."
        : res.status === 400
        ? "Check the selected scope and fields."
        : "Could not verify the result. Check Activity before retrying.") + status,
    );
    error.code = res.status;
    error.review = result.review;
    if (res.status === 409) schedule(250);
    throw error;
  }
  const id = res.headers.get("X-Astra-Trace");
  const revision = res.headers.get("X-Astra-Reading");
  const start = performance.now();
  const value = await res.json();
  if (revision && value && typeof value === "object") boundaries.set(value, revision);
  if (!id || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) return value;
  if (value && typeof value === "object") traceIds.set(value, id);
  console.debug(
    JSON.stringify({ perf: 1, id, stage: "parse", at: Date.now(), ms: performance.now() - start }),
  );
  return value;
}
function call(op, input = {}, signal) {
  const body = JSON.stringify({ version: 1, op, input });
  const request = { method: "POST", headers: { "Content-Type": "application/json" }, body };
  // Keep an already focused detail usable during routine background reads.
  // New routes can paint the previous reading while the server checks it.
  if (
    op === "owner.read" &&
    (nextEnter || !input.item || data?.catalog.refreshing || data?.rules?.refreshing)
  ) request.headers.Prefer = "wait=0";
  if (signal) return api("/api/library", { ...request, signal });
  if (pending.has(body)) return pending.get(body);
  const job = api("/api/library", request).finally(() => pending.delete(body));
  pending.set(body, job);
  return job;
}
const lookup = (id) => {
  const d = data?.detail;
  if (d && (id === d.row.key || id === d.row.id)) {
    const r = d.row;
    return r.key?.startsWith("s-")
      ? {
        ...r,
        name: r.title,
        coverage: d.coverage,
        episodes: d.episodes.map((c) => ({
          ...c,
          delivered: c.phase === "held",
          archived: c.phase === "archived",
        })),
      }
      : r;
  }
  return [...data?.items ?? [], ...data?.arrivals ?? [], ...d?.episodes ?? []].find((c) =>
    c.id === id || c.key === id
  );
};
const actions = libraryActions({
  el,
  tag,
  btn,
  call,
  updated: () => void update(),
  owner,
  lookup,
  rules: () => data?.rules,
});
const briefs = briefShelf({
  signal: () => routeReads?.signal,
  el,
  technical,
  draw,
  call,
  region: () => data?.rules?.region,
  online: () => owner() && !document.hidden,
  selected: () => state().brief,
  select: (id) =>
    navigate({
      brief: id,
      request: null,
      collection: null,
      run: null,
      picks: null,
      editions: null,
    }),
  tracked: () => state().request,
  state,
  navigate,
  track: (brief, request) => navigate({ brief, request }),
  titleFor: lookup,
  terminal: (id) => attach("brief:" + id, "Discovery brief"),
  openTitle: (item, verified) => go("library", { item, receipt: verified ? "latest" : null }),
});
const statsOptions = {
  navigate,
  state,
  byKey: lookup,
  byId: lookup,
  owner,
  requestCopy: (r) => actions.manage("get", r),
  missing: () => data?.missing,
  el,
  tag,
  draw,
  btn,
};
// Most visits never open a chart. A late load belongs to the current route
// and must not select a range after the owner has left Stats.
let paintStats, loadingStats;
function stylesheet(href) {
  return new Promise((resolve, reject) => {
    const node = el("link", { rel: "stylesheet", href });
    node.onload = resolve;
    node.onerror = reject;
    document.head.append(node);
  });
}
function stats(s) {
  const status = $("chart-status");
  status.hidden = s.view !== "stats" || !!paintStats;
  if (paintStats) return paintStats(s);
  if (status.hidden || loadingStats) return;
  status.textContent = "Loading charts…";
  loadingStats = Promise.all([
    import("./stats.js"),
    stylesheet("/stats.css"),
    stylesheet("/plot.css"),
  ]).then(([module]) => {
    paintStats = module.statsView(statsOptions);
    const focused = document.activeElement === status;
    status.hidden = true;
    const current = state();
    paintStats(current);
    if (current.view !== "stats") return;
    document.querySelector(".skip-content").href = "#stats-heading";
    if (focused) $("stats-heading").focus();
  }).catch(() => {
    status.replaceChildren(
      empty("Charts unavailable. Check the connection and try again."),
      button("Reload stats", () => location.reload()),
    );
  });
}
function renderShell() {
  const s = state();
  const activity = Object.hasOwn(sections, s.view);
  const nav = (id, label) =>
    button(label, () => go(id), {
      "data-key": "nav-" + id,
      "aria-current": s.view === id || id === "activity" && activity ? "page" : null,
    });
  draw("views", ["today", "library", "discover", "activity"].map((id) => nav(id, names[id])));
  $("sections").hidden = !activity;
  draw("sections", activity ? Object.entries(sections).map(([id, label]) => nav(id, label)) : []);
  $("workspace").hidden = s.view === "stats";
  $("brief-panel").hidden = s.view !== "discover";
  stats(s);
  document.title = names[s.view] + " · Hoardarr";
  document.querySelector(".skip-content").href = s.view === "stats"
    ? paintStats ? "#stats-heading" : "#chart-status"
    : "#workspace";
}
function pager(n, size = 30, detail = false) {
  const k = typeof detail === "string" ? detail : detail ? "detailPage" : "page",
    page = detail ? Number(state()[k] || 1) : data.page;
  return n > size
    ? actionsBar(
      button("Previous", () => navigate({ [k]: page - 1 }), { disabled: page <= 1 }),
      el("span", {}, page + " / " + Math.ceil(n / size)),
      button("Next", () => navigate({ [k]: page + 1 }), { disabled: page * size >= n }),
    )
    : null;
}
const subtitle = (c) =>
  [c.year, c.subtitle, c.label, c.at && when(c.at), c.rank && "Queue #" + c.rank].filter(Boolean)
    .join(" · ");
function openCard(c) {
  if (c.message) go("ask", { message: c.message });
  else if (c.brief) go("discover", { brief: c.brief, collection: "saved" });
  else if (c.request) go("requests", { request: c.request });
  else {navigate({
      item: c.id,
      receipt: c.phase === "receipt" ? c.at : null,
      filePage: null,
      detailPage: null,
      intentPage: null,
      candidatePage: null,
      season: null,
      ep: null,
      feature: null,
    });}
}
function arrival(c) {
  const at = new Date(c.at);
  const local = at.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return button(
    [
      jacket(el, c, "art"),
      tag(
        "span",
        "description",
        el("strong", {}, c.title),
        el("small", {}, [c.year, c.subtitle, bytes(c.bytes)].filter(Boolean).join(" · ")),
        el("time", { dateTime: c.at, title: when(c.at) }, "Verified " + local),
      ),
    ],
    () => openCard(c),
    { class: "record", "data-key": "arrival-" + c.id + c.at },
  );
}
function card(c) {
  const progress = c.progress != null && c.phase !== "receipt";
  return button(
    [
      jacket(el, c, "art"),
      tag(
        "span",
        "description",
        el("strong", {}, c.title),
        el("small", {}, subtitle(c)),
        progress &&
          el("progress", { value: c.progress, max: 100, "aria-label": c.title + " progress" }),
      ),
      tag(
        "span",
        "metric",
        progress
          ? Math.round(c.progress) + "%"
          : c.bytes != null
          ? bytes(c.bytes)
          : el("span", { class: "open-arrow", "aria-hidden": "true" }),
        progress && c.speed != null && el("small", {}, bytes(c.speed) + "/s"),
      ),
    ],
    () => openCard(c),
    {
      class: "record",
      "data-key": "card-" + c.id + (c.at || ""),
      "aria-current": state().id === c.id ? "true" : null,
    },
  );
}
const list = (items) => tag("div", "records", items.map(card));
function storageNotice() {
  if (data.rules?.stale || !data.rules) {
    return tag(
      "div",
      "note",
      el("p", {}, "Settings unavailable. Holdings and storage status reflect the last reading."),
      link("automation", "Check automation"),
    );
  }
  return data.rules?.storage === "unconfirmed" &&
    tag(
      "div",
      "note",
      el(
        "p",
        {},
        "Library volume unavailable. Delivery dates are historical. Verify storage before checking or requesting a copy.",
      ),
      actionsBar(
        link("automation", "Storage status"),
        link("library", "Check copies", { filter: "checks" }),
      ),
    );
}
function today() {
  const { summary: t, decisions, arrivals, items, briefs, rules } = data;
  const lines = [
    t.verifying &&
    t.verifying + (t.verifying === 1 ? " transfer awaits" : " transfers await") + " verification.",
    t.waiting &&
    t.waiting + " partial download" + (t.waiting === 1 ? " is" : "s are") + " waiting for peers.",
    t.moving && t.moving + " with measured growth.",
  ].filter(Boolean);
  const grouped = Map.groupBy(arrivals, (r) => r.seriesKey || r.id);
  const shown = [...grouped.values()].slice(0, 4);
  const first = !t.titles && !briefs.length;
  const shelf = items.every((c) => c.phase === "held");
  return [
    tag(
      "div",
      "heading",
      el("h1", {}, "Today"),
      link("decisions", t.decisions + " decision" + (t.decisions === 1 ? "" : "s")),
    ),
    tag(
      "p",
      "lead",
      lines.join(" ") ||
        (first
          ? "What belongs on your shelf?"
          : t.held + " verified " + (t.held === 1 ? "copy" : "copies") + " · " + t.unread +
            " unread " + (t.unread === 1 ? "arrival" : "arrivals") + "."),
    ),
    decisions.length &&
    el(
      "section",
      { class: "decision", "data-key": "decisions" },
      tag("span", "eyebrow", "Your choice"),
      decisions.map((c) =>
        tag(
          "div",
          "choice",
          tag("div", "", el("h2", {}, c.title), c.subtitle && el("p", {}, c.subtitle)),
          button(c.message ? "Answer" : "Review", () => openCard(c), {
            class: "primary",
            "data-key": "decide-" + c.id,
          }),
        )
      ),
    ),
    storageNotice(),
    first &&
    actionsBar(
      btn("add-title", "Request a title", { class: "primary" }),
      button("Follow a show", () => actions.add({ media: "tv", scope: "follow" })),
      link("discover", "Try a Friday brief"),
    ),
    arrivals.length &&
    el(
      "section",
      { class: "arrivals", "data-key": "arrivals" },
      tag(
        "div",
        "heading",
        el("h2", {}, "New arrivals · " + t.unread),
        tag(
          "div",
          "tools",
          button("Mark shown as seen", () => ack(shown.flat()), { disabled: !canMark() }),
          link("deliveries", "All deliveries"),
        ),
      ),
      tag(
        "div",
        "shelf",
        shown.map((group) =>
          group.length === 1
            ? arrival(group[0])
            : info(group[0].show + " · " + group.length + " episodes", list(group))
        ),
      ),
    ),
    items.length &&
    el(
      "section",
      { "data-key": "work" },
      tag(
        "div",
        "heading",
        el("h2", {}, shelf ? "On your shelf" : t.transfers ? "In progress" : "What's next"),
        shelf
          ? link("library", "Shelf", { filter: "shelf" })
          : t.transfers
          ? link("transfers")
          : link("library", "Wanted", { filter: "wanted" }),
      ),
      list(items),
    ),
    briefs.map((b) =>
      panel(
        b.text,
        b.pending &&
          el(
            "p",
            {},
            (b.pending.occurrence.startsWith("manual-") ? "Manual" : "Saved") + " occurrence · " +
              (Date.parse(b.pending.deadline) < Date.now()
                ? "Past its deadline. Waiting for reconciliation."
                : "Queued for research. Deadline " + when(b.pending.deadline)),
          ),
        b.latest?.state === "failed" &&
          el("p", {}, "Last search failed. Review the source evidence before trying again."),
        b.next &&
          el(
            "p",
            {},
            "Next eligible · " +
              new Intl.DateTimeFormat(undefined, {
                dateStyle: "full",
                timeStyle: "short",
                timeZone: b.timezone,
              }).format(new Date(b.next)) + " · " + b.timezone +
              ". A media run must reach this brief on Friday.",
          ),
        link("discover", "Open brief", { brief: b.id }),
      )
    ),
    rules && !rules.stale && !rules.enabled &&
    tag(
      "p",
      "note",
      "Media schedule disabled. New work needs an admitted manual or immediate run.",
    ),
    data.pendingCount && actionsBar(link("ask", "Pending conversations · " + data.pendingCount)),
  ];
}
function canMark() {
  return owner() && !data.catalog.stale && !data.catalog.refreshing &&
    data.rules?.admission === "open" && !data.rules.stale && !data.rules.refreshing;
}
async function ack(rows) {
  if (!canMark()) return;
  const token = serial;
  say("Marking the selected receipts as seen…");
  try {
    await call("arrivals.ack", {
      receipts: rows.map((c) => ({ subject: c.key, verifiedAt: c.at, manifest: c.manifest })),
      batch: false,
    });
    if (token === serial) say("Marked the selected receipts as seen.");
    void update();
  } catch (e) {
    if (token === serial) say(e.message);
  } finally {
    if (token !== serial && $("notice").textContent.startsWith("Marking the selected receipts")) {
      say("");
    }
  }
}
function openedReceipt(token, subject, verifiedAt, rows) {
  const receipt = rows[0];
  if (
    rows.length !== 1 || (receipt.total ?? 1) !== 1 || receipt.verifiedAt !== verifiedAt ||
    !receipt.files?.length || !/^[a-f0-9]{64}$/.test(receipt.manifest)
  ) return;
  const key = subject + "@" + verifiedAt;
  if (acknowledgement === key) return;
  const node = $("selected-receipt");
  if (!node) return;
  receiptObserver?.disconnect();
  // Wait for the exact file list to be painted and visible. A cancelled read,
  // a hidden page, a history prefetch or a stale generation never acknowledges.
  const observer = receiptObserver = new IntersectionObserver((entries) => {
    if (!entries.at(-1)?.isIntersecting) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const s = state(), selected = data?.detail?.selectedReceipt;
        const bounds = node.getBoundingClientRect();
        if (
          observer !== receiptObserver || token !== serial || !canMark() || document.hidden ||
          node !== $("selected-receipt") || !bounds.height || bounds.top >= innerHeight ||
          bounds.bottom <= 0 ||
          data.catalog.stale || data.catalog.refreshing || data.detail?.row.key !== subject ||
          !selected?.unread || selected.id !== key || selected.at !== verifiedAt ||
          s.receipt !== verifiedAt ||
          files !== rows || !node.textContent.includes(receipt.manifest) || acknowledgement === key
        ) return;
        observer.disconnect();
        acknowledgement = key;
        void ack([{ key: subject, at: verifiedAt, manifest: receipt.manifest }]);
      })
    );
  });
  observer.observe(node);
}
function library() {
  const s = state(), q = inputFor(s), f = q.filter || "shelf";
  const outside = data.counts.all - data.counts[f];
  return [
    tag(
      "div",
      "heading",
      el("h1", {}, "Library"),
      btn("add-title", "Add a title", { class: "primary" }),
    ),
    storageNotice(),
    search(),
    tag(
      "div",
      "filters",
      Object.entries(data.counts).filter(([id, n]) => id !== "checks" || n || id === f).map((
        [id, n],
      ) =>
        button(
          (id === "checks" ? "Check copies" : id[0].toUpperCase() + id.slice(1)) + " · " + n,
          () => navigate({ filter: id, page: null }),
          { "aria-pressed": String(id === f), "data-key": "filter-" + id },
        )
      ),
    ),
    actionsBar(
      select(
        "Kind",
        [["all", "All kinds"], ["movie", "Movies"], ["series", "Series"], ["episode", "Episodes"]],
        q.kind || "all",
        (kind) => navigate({ kind, page: null }),
      ),
      select(
        "Sort",
        [["title", "By title"], ["title-desc", "Title Z–A"], ["release", "Release date"], [
          "delivery",
          "Delivery date",
        ]],
        q.sort || "title",
        (sort) => navigate({ sort, page: null }),
      ),
      link("reference", "Imported history", { ref: "history", q: s.q }),
    ),
    s.q && outside > 0 &&
    button(outside + " more in all records", () => navigate({ filter: "all", page: null })),
    data.items.length ? list(data.items) : empty("No titles in this selection."),
    pager(data.total),
  ];
}
const effects = {
  replace: [
    "Replace release",
    "Exclude the exact movie hash and search for a different release. Keep the previous receipt and staged files.",
  ],
  retry: [
    "Retry search",
    "Make this title eligible for a later acquisition run. Source and capacity limits still apply.",
  ],
  recheck: ["Check health", "Record a fresh reading for this exact transfer."],
  resume: ["Resume transfer", "Continue receiving data for the paused release."],
  reseed: ["Resume seeding", "Share the completed release again."],
  link: [
    "Link records",
    "Use this provider episode for the existing catalog slot. No extra copy will be requested.",
  ],
  exclude: [
    "Exclude this match",
    "Skip this candidate until the evidence changes. Existing files stay in place.",
  ],
  series: ["Use this series", "Use the selected TVmaze identity for future episodes."],
  preview: ["Preview plan", "Calculate saved work and write Swamp workflow history and reports."],
  discover: [
    "Refresh discovery",
    "Query configured sources and update the catalog and workflow history.",
  ],
  run: [
    "Run media",
    "Start an admitted media workflow. It may acquire, verify, deliver and clean staged files.",
  ],
};
function commandEffect(action, r) {
  return action === "replace" && r?.delivered
    ? [
      "Report wrong release",
      "Exclude this exact movie release. The file stays in place. Export it and confirm its removal separately before searching for a replacement. The receipt stays in history.",
    ]
    : effects[action];
}
let confirmCommand;
function review(action, r, c) {
  const [title, effect] = commandEffect(action, r);
  const mode = action === "series" ? "confirm" : !r || action === "replace" ? action : "resolve";
  const payload = !r
    ? {}
    : mode === "replace"
    ? { id: r.replacementRequest, hash: r.hash }
    : mode === "confirm"
    ? { review: r.id, id: c.id, revision: r.reviewRevision }
    : {
      action,
      target: c ? r.id : r.key,
      revision: action === "link"
        ? c.match.revision
        : c?.revision ?? (action === "retry" ? r.search?.searchedAt : r.hash),
      candidate: c?.id,
      match: action === "link" ? c.match.id : undefined,
    };
  const storage = "board-command/" + mode + "/" + JSON.stringify(payload);
  confirmCommand = {
    mode,
    payload,
    storage,
    key: sessionStorage.getItem(storage) || crypto.randomUUID(),
  };
  $("decision-item").textContent = r?.title || "Operator controls";
  $("decision-title").textContent = title + "?";
  $("decision-effect").textContent = [
    c && [c.provider, c.name, c.number, c.date].filter(Boolean).join(" · "),
    action === "link" && [c.match.title, c.match.number, c.match.date].join(" · "),
    effect,
  ].filter(Boolean).join(" — ");
  $("apply-decision").textContent = title;
  $("review-dialog").showModal();
}
$("apply-decision").onclick = async () => {
  if (!confirmCommand) return;
  const { mode, payload, key, storage } = confirmCommand;
  sessionStorage.setItem(storage, key);
  confirmCommand = null;
  $("review-dialog").close();
  try {
    operation = await api("/api/operate/" + mode, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Command-Key": key },
      body: JSON.stringify(payload),
    });
    sessionStorage.removeItem(storage);
    say(
      operation.status === "Running"
        ? "Command recorded. Check Operations for the result."
        : operation.status,
    );
    void update();
  } catch (e) {
    if ([400, 403, 409].includes(e.code)) sessionStorage.removeItem(storage);
    say(e.message);
  }
};
function episodeFacts(fields, date) {
  const facts = fields.filter(Boolean);
  if (date) facts.push(el("time", { class: "air-date" }, date));
  return el("p", {}, facts.flatMap((item, i) => i ? [" · ", item] : [item]));
}
function candidate(r, c, allowed) {
  return tag(
    "article",
    "candidate",
    tag("h3", "", c.name || "Provider record"),
    episodeFacts([c.provider, c.kind, c.number], c.date),
    c.note && el("p", {}, c.note),
    c.match &&
      episodeFacts(["Catalog", c.match.title, c.match.number], c.match.date),
    actionsBar(
      allowed("confirm") && primary("Use this series", () => review("series", r, c)),
      allowed("link") && c.match && primary("Link records", () => review("link", r, c)),
      allowed("exclude") && c.revision &&
        button("Exclude this match", () => review("exclude", r, c)),
    ),
  );
}
function scope(s) {
  return ({
    movie: "Movie",
    episode: "One episode · S" + s.season + "E" + s.episode,
    season: "Season " + s.season + " · aired at acceptance",
    series: "Series · aired at acceptance",
    follow: "Follow including future seasons",
    "through-finale": "Season " + s.season +
      (s.finalEpisode
        ? " through episode " + s.finalEpisode
        : " · open until finale known or stopped"),
    latest: "Latest episode",
    remaining: "Remaining episodes",
  })[s.scope];
}
const offsetOf = (value) =>
  Number.isSafeInteger(+value) && +value >= 0 && +value <= 10000000 ? +value : 0;
function requestPanel(r) {
  if (!r) return empty(taskError || "Reading accepted membership…");
  return panel(
    r.media.title,
    el("p", {}, scope(r.selection)),
    facts([
      ["Accepted", when(r.acceptedAt)],
      ["State", r.status],
      [
        "Authorization",
        r.discovery &&
        (r.discovery.automatic
          ? "Automatic under brief revision " + r.discovery.revision
          : r.discovery.actor === "board"
          ? "Get selected on the board"
          : r.discovery.actor === "operator"
          ? "Get selected by the operator"
          : "Get selected for this pick"),
      ],
      ["Verified deliveries", r.delivered + " / " + (r.total ?? "pending expansion")],
      [
        "Finale set",
        r.finale && when(r.finale.at) + " · " + (r.finale.actor === "board" ? "Board" : "Operator"),
      ],
      [r.endReason === "finale" ? "Finale covered" : "Stopped", when(r.endedAt)],
      ["Next eligible", when(r.nextResolutionAt)],
    ]),
    r.error && empty("Membership requires review. Check the request report."),
    r.following && r.selection.scope === "through-finale" && !r.selection.finalEpisode &&
      button(
        "Set finale…",
        () =>
          actions.manage("set-finale", {
            id: r.id,
            title: r.media.title,
            season: r.selection.season,
            revision: r.revision,
          }),
      ),
    r.following && button("Stop following…", () =>
      actions.manage("stop-follow", {
        title: r.media.title,
        follows: [{ ...r.selection, id: r.id, revision: r.revision }],
      }, r.selection.season)),
    r.discovery &&
      link("discover", "Source brief · revision " + r.discovery.revision, {
        brief: r.discovery.brief,
        run: r.discovery.run,
      }),
    r.following &&
      el(
        "p",
        {},
        "Membership can expand on a later metadata check. Stopping keeps every accepted target.",
      ),
    r.items.map((i) =>
      button(
        [
          i.episode
            ? "S" + String(i.season).padStart(2, "0") + "E" + String(i.episode).padStart(2, "0")
            : null,
          i.title || i.key,
          i.airDate,
          i.state === "awaiting-archive" ? "Wrong release reported" : i.state,
          i.archivedAt ? "Removed locally" : i.missingAt ? "Previous file missing" : null,
        ].filter(Boolean).join(" · "),
        () => go("library", { item: i.key, receipt: i.verifiedAt }),
        { "data-key": "target-" + i.key },
      )
    ),
    actionsBar(
      r.offset > 0 &&
        button("Previous targets", () => navigate({ targets: Math.max(0, r.offset - r.limit) })),
      r.offset + r.limit < r.total &&
        button("More targets", () => navigate({ targets: r.offset + r.limit })),
    ),
    technical({
      id: r.id,
      revision: r.revision,
      expandedAt: r.expandedAt,
      counts: r.counts,
      items: r.items,
    }),
  );
}
function decisionEvidence(entry) {
  const label = effects[entry.action]?.[0] || entry.action;
  return info(
    label + " · " + when(entry.at),
    entry.candidate &&
      el(
        "p",
        {},
        "Provider record " + entry.candidate +
          (entry.match ? " · Linked to episode " + entry.match : ""),
      ),
    technical(entry, "Recorded evidence"),
  );
}
function detail(s) {
  const d = data.detail;
  const close = button("← Back", closePane, { "data-key": "back" });
  if (s.request && s.view === "requests") return [close, requestPanel(requestStatus)];
  if (s.view === "feed" && (s.run || s.id?.startsWith("execution:"))) {
    return [close, eventsPanel(events)];
  }
  if (!d) {
    return [
      close,
      el("h2", {}, "Record no longer pending"),
      data.log.length
        ? data.log.map(decisionEvidence)
        : empty("The evidence may have changed. Check Repairs for the saved outcome."),
      link("repairs"),
    ];
  }
  const { row: r, work: w, transfer: t } = d;
  const allowed = (action) => online && w.actions.some((a) => a.action === action && !a.disabled);
  const series = r.key?.startsWith("s-");
  const group = series ? lookup(r.key) : null;
  const selected = s.receipt === "latest" ? d.selectedReceipt?.at : s.receipt;
  return [
    close,
    tag(
      "div",
      "detail-head",
      jacket(el, r, "cover", true),
      tag(
        "div",
        "",
        tag("span", "eyebrow", series ? "Series" : w.label),
        el("h2", {}, r.title),
        el("p", {}, [r.episodeTitle, r.year, r.airDate].filter(Boolean).join(" · ")),
        r.artwork && (r.artwork.creditUrl
          ? el(
            "a",
            { href: r.artwork.creditUrl, target: "_blank", rel: "noopener noreferrer" },
            r.artwork.attribution,
          )
          : el("span", {}, r.artwork.attribution)),
      ),
    ),
    selected && !series && el(
      "section",
      {
        id: "selected-receipt",
        class: "panel",
        tabindex: -1,
        "aria-label": "Receipt",
        "data-key": "file-" + selected,
      },
      el("h2", {}, "Receipt"),
      d.selectedReceipt?.removedAt
        ? el("p", {}, "This copy was removed locally · " + when(d.selectedReceipt.removedAt))
        : d.selectedReceipt?.missingAt
        ? el("p", {}, "This copy was missing at the check on " + when(d.selectedReceipt.missingAt))
        : selected !== r.delivered &&
          el("p", {}, "Earlier delivery. The title status refers to current work."),
      files?.length
        ? files.map(
          (f) => [
            el("p", {}, when(f.verifiedAt)),
            el("p", {}, f.dir || "Library root"),
            f.files.map((file) =>
              info(file.path + " · " + bytes(file.bytes), el("code", {}, file.sha256))
            ),
            pager(f.fileCount, 40, "filePage"),
            technical(f.manifest, "Manifest SHA-256"),
          ],
        )
        : empty(
          taskError ||
            (files ? "No retained manifest for this delivery." : "Reading verified files…"),
        ),
    ),
    !series && tag("p", "explain", w.next),
    r.review &&
    el(
      "p",
      {},
      "Waiting leaves this match open. Other shows can continue. Compare the title, air date and numbering before linking.",
    ),
    r.candidates?.map((c) => candidate(r, c, allowed)),
    r.details?.map((c) => el("p", {}, "Record " + c.id + " · " + c.reason)),
    pager(d.candidateCount, 40, "candidatePage"),
    d.decisions.length && panel("Recorded actions", d.decisions.map(decisionEvidence)),
    r.releaseSwitch &&
    panel(
      "Release change",
      facts([["Stage", r.releaseSwitch.phase], ["Retained partial", bytes(r.releaseSwitch.bytes)], [
        "Updated",
        when(r.releaseSwitch.updatedAt),
      ]]),
      el(
        "p",
        {},
        "The switch journal tracks the original data separately. A replacement still needs its own verified receipt.",
      ),
    ),
    t &&
    facts([
      ["Queue", t.state + (t.rank ? " · #" + t.rank : "")],
      ["Progress", t.progress == null ? "Unknown" : t.progress.toFixed(1) + "%"],
      ["Received", bytes(t.bytes) || "Unknown"],
      ["Total", bytes(t.total)],
      ["Rate", t.speed == null ? "No reading" : bytes(t.speed) + "/s"],
      ["Peers", t.peers],
      ["Last growth", when(r.health?.lastProgressAt) || "No comparable growth sample"],
      ["Sampled", when(r.health?.observedAt)],
      ["Seeding", t.seed ? "Yes" : "No"],
      ["Uploaded", bytes(t.uploaded)],
    ]),
    r.search &&
    facts([
      ["Last search", when(r.search.searchedAt)],
      ["Last success", when(r.search.lastSuccessfulAt)],
      ["Result", r.search.outcome],
      ["Ranked releases", r.search.rankedCount],
    ]),
    !series &&
    facts([
      ["Responsible", w.actor],
      ["Evidence", w.confidence],
      ["Last change", when(w.lastChange)],
      ["Next eligible", when(w.eligibleAt)],
      ["Attempts", r.attempts],
      ["Attempts left", w.attemptsRemaining],
    ]),
    actionsBar(
      w.actions.map((a) =>
        !["link", "exclude"].includes(a.action) && effects[a.action] &&
        button(commandEffect(a.action, r)[0], () => review(a.action, r), {
          disabled: !!a.disabled || !online,
        })
      ),
      button("Ask about this", () => attach(r.key || r.id, r.title)),
      r.seriesKey &&
        button(
          "Open series",
          () => navigate({ item: r.seriesKey, season: r.season, receipt: null, detailPage: null }),
        ),
    ),
    [...new Set(w.actions.flatMap((a) => a.disabled ? [a.disabled] : []))].map(empty),
    allowed("inspect") &&
    actionsBar(
      button("Check local files", () => actions.manage("inspect", r)),
      r.copyCheck?.verifiedAt === r.delivered &&
        el(
          "small",
          {},
          "Last file check · " + r.copyCheck.state + " · " + when(r.copyCheck.checkedAt),
        ),
    ),
    r.state === "unrequested" &&
    panel(
      "Outside current requests",
      el(
        "p",
        {},
        [r.source, when(r.observedAt), "This listing alone starts no work."].filter(Boolean).join(
          " · ",
        ),
      ),
      allowed("get-episode") && button("Get this episode", () =>
        actions.add({
          name: r.providerName,
          media: "tv",
          scope: "episode",
          season: r.season,
          episode: r.episode,
        })),
    ),
    actions.controls(group || r, s.season ? Number(s.season) : null, allowed),
    series &&
    panel(
      "Season coverage",
      actionsBar(
        select(
          "Season",
          [["", "All seasons"], ...d.seasons.map((n) => [n, "Season " + n])],
          s.season || "",
          (season) => navigate({ season, detailPage: null }),
        ),
        allowed("get-aired") && button("Get aired episodes", () =>
          actions.add({
            name: r.providerName || r.title,
            media: "tv",
            season: s.season,
            scope: s.season ? "season" : "series",
          })),
        allowed("through-finale") &&
          button("Follow through this season’s finale", () =>
            actions.manage(
              "through-finale",
              group,
              s.season != null && s.season !== "" ? Number(s.season) : d.seasons.at(-1),
            )),
        allowed("follow") && button("Follow future seasons", () => actions.manage("follow", group)),
      ),
      el(
        "p",
        {},
        d.held + " of " + d.episodeCount + " known episodes verified. " + d.coverage.unrequested +
          " outside current requests. " + d.coverage.unaired + " unaired.",
      ),
      list(d.episodes),
      pager(d.episodeCount, 40, true),
    ),
    d.intents.length && panel(
      "Why it’s here",
      d.intents.map((i) =>
        tag(
          "div",
          "intent",
          el("strong", {}, scope(i.selection)),
          i.originalTitle && i.originalTitle !== i.title &&
            el("p", {}, "Original title · " + i.originalTitle),
          el(
            "p",
            {},
            (i.total == null
              ? "Membership pending"
              : i.total + (i.total === 1 ? " target" : " targets")) +
              " · " + when(i.acceptedAt) +
              (i.endReason === "finale" ? " · Finale covered" : i.endedAt ? " · Stopped" : ""),
          ),
          actionsBar(
            link("requests", "Membership", { request: i.id }),
            i.origin && link("ask", "Conversation", { message: i.origin.id }),
            i.discovery &&
              link("discover", "Brief revision " + i.discovery.revision, {
                brief: i.discovery.brief,
                run: i.discovery.run,
              }),
          ),
        )
      ),
    ),
    pager(d.intentCount, 40, "intentPage"),
    d.messages.map((m) => link("ask", "Conversation · " + when(m.createdAt), { message: m.id })),
    d.receipts.length && panel(
      "File history",
      d.receipts.map((e) =>
        button(
          [
            when(e.at),
            bytes(e.bytes),
            e.missingAt
              ? "Missing " + when(e.missingAt)
              : e.removedAt
              ? "Removed " + when(e.removedAt)
              : e.reported
              ? "Wrong release reported"
              : "View file",
          ].join(" · "),
          () => navigate({ receipt: e.at, filePage: null }),
          { "aria-pressed": String(e.at === selected), "data-key": "receipt-" + e.id },
        )
      ),
      pager(d.receiptCount, 40, true),
    ),
    (d.timeline.length || r.key && !series) && timeline(d, series),
    technical(d),
  ];
}
let timelineOrder = "newest";
try {
  if (localStorage.getItem("hoardarr.timeline.order") === "oldest") timelineOrder = "oldest";
} catch { /* optional preference */ }
async function readSamples(subject) {
  const token = serial;
  samples = { loading: true };
  render();
  try {
    const result = await call("transfers.history", { subject }, routeReads.signal);
    if (token === serial) samples = result;
  } catch (e) {
    if (token === serial) samples = { error: e.message };
  }
  if (token === serial) render();
}
function timeline(d, series) {
  const catalog = series ? [] : events?.entries ?? [];
  const items = [...d.timeline, ...catalog].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  if (timelineOrder === "oldest") items.reverse();
  return info(
    "Item timeline",
    select(
      "Timeline order",
      [["newest", "Newest first"], ["oldest", "Oldest first"]],
      timelineOrder,
      (value) => {
        timelineOrder = value;
        try {
          localStorage.setItem("hoardarr.timeline.order", value);
        } catch { /* optional preference */ }
        render();
      },
    ),
    d.row.key && !series && [
      button(
        samples?.loading
          ? "Reading samples…"
          : samples?.rows
          ? "Refresh samples"
          : "View retained samples",
        () => readSamples(d.row.key),
        { disabled: samples?.loading, "data-key": "history-samples" },
      ),
      samples?.error && empty(samples.error),
      samples?.rows && [
        el(
          "p",
          {},
          (samples.rows.length
            ? "Each sequence identifies a downloader session."
            : "No retained health samples for this title.") +
            " Checked " + when(samples.checkedAt) + ".",
        ),
        samples.rows.map((r) =>
          technical(
            r,
            when(r.sample.observedAt) + " · " + (bytes(r.sample.bytes) || "Bytes unknown") + " · " +
              r.decision,
          )
        ),
      ],
    ],
    d.timelineCount > d.timeline.length &&
      empty(
        "Showing the latest " + d.timeline.length + " of " + d.timelineCount +
          " retained entries alongside catalog changes.",
      ),
    !series && !events && empty(taskError || "Reading Swamp history…"),
    !series && events?.stale && empty("Last Swamp history check · " + when(events.observed)),
    items.map((e) =>
      tag(
        "article",
        "event",
        el(
          "small",
          {},
          when(e.at) + (e.count > 1 ? " to " + when(e.until) + " · " + e.count + " readings" : "") +
            " · " + e.source,
        ),
        el("p", {}, [e.label, e.actor, e.detail].filter(Boolean).join(" · ")),
        actionsBar(
          e.request && link("requests", "Membership", { request: e.request }),
          e.message && link("ask", "Conversation", { message: e.message }),
          e.brief && link("discover", "Open brief", { brief: e.brief }),
          e.run && link("feed", "Inspect steps", { run: e.run, kind: e.kind || "workflow" }),
        ),
        e.command &&
          technical(
            { command: e.command, attempt: e.attempt, revision: e.revision },
            "Command evidence",
          ),
      )
    ),
  );
}
function eventsPanel(events) {
  return [
    events?.stale &&
    empty(
      "Service history is unavailable. Last successful check " +
        (when(events.observed) || "unknown") + ".",
    ),
    events?.entries?.length
      ? events.entries.map((e) =>
        tag(
          "article",
          "event",
          el("small", {}, when(e.at) + " · " + e.source),
          el("p", {}, e.label),
          e.detail && el("p", {}, e.detail),
          actionsBar(
            e.item && link("library", "Open title", { item: e.item }),
            e.run && link("feed", "Inspect steps", { run: e.run, kind: e.kind || "workflow" }),
          ),
        )
      )
      : empty(taskError || (!events ? "Reading history…" : "No matching events.")),
  ];
}
function automation() {
  const r = data.rules;
  const time = r?.checkedAt && when(r.checkedAt);
  return [
    el("h1", {}, "Automation"),
    !r ? empty("Settings unavailable. Verify the installation before making changes.") : [
      tag(
        "p",
        "lead",
        r.stale
          ? "Last known settings · check unavailable"
          : r.refreshing
          ? "Checking for changes to the last known settings"
          : r.enabled
          ? "Media schedule enabled"
          : "Media schedule disabled",
      ),
      panel(
        "Media engine",
        facts([
          ["Profile", r.profile],
          ["Schedule", r.cron + " · service local time"],
          ["Admissions", r.admission],
          [
            r.stale || r.refreshing ? "Last recorded owner" : "Current owner",
            r.owner || "No recorded lease",
          ],
          [
            "Enrolled storage",
            r.storage === "not-enrolled"
              ? "Not enrolled for this profile"
              : r.storage || "No recent reading",
          ],
          ["Settings checked", time],
          ["Catalog checked", when(data.catalog.observed)],
          ["Downloader checked", when(data.live.observed)],
          [
            "Curator",
            r.agent + " · " +
            (data.pending.some((m) => m.retryHold)
              ? "manual retry needed"
              : data.pending.some((m) => m.retryAt)
              ? "intake retry pending"
              : data.pending.some((m) => Date.parse(m.workingUntil) > Date.now())
              ? "considering a message"
              : data.pendingCount
              ? "messages awaiting service"
              : "availability unconfirmed"),
          ],
          [
            "Named requests",
            r.scoped === false ? "Verified movie title and year only" : "Supported",
          ],
        ]),
        el(
          "p",
          {},
          (r.downloader === "torlink" ? "Torlink continues between runs. " : "") +
            "Accepted work does not need an online curator.",
        ),
      ),
      panel(
        "Workflow checks",
        components?.components?.length
          ? components.components.map((c) =>
            info(
              c.name + " · " + (c.tracking === "unconfirmed"
                ? "Activity unconfirmed"
                : c.tracking === "stale"
                ? "Stale heartbeat"
                : c.status),
              c.tracking && c.tracking !== "tracked" && el(
                "p",
                {},
                "History says running. Swamp could not confirm an active writer for this run. Ask the operator to check ownership before recovery.",
              ),
              facts([
                ["Last attempt", when(c.startedAt)],
                [
                  "Completed",
                  when(c.completedAt) || "No finish recorded",
                ],
                ["Last heartbeat", when(c.heartbeatAt)],
                ["Last success", when(c.lastSuccess) || "None in retained history"],
              ]),
              link("feed", "Inspect steps", { kind: "workflow", run: c.run }),
            )
          )
          : empty(
            taskError ||
              (components ? "No workflow history recorded yet." : "Reading workflow history…"),
          ),
        components?.checkedAt &&
          el(
            "small",
            {},
            "Checked " + when(components.checkedAt) +
              ". A completed workflow can include skipped work. Check the file receipt to confirm delivery.",
          ),
      ),
      panel(
        "Capacity",
        facts([
          ["Regional movies", r.movies ? r.region + " · " + r.limit + " per week" : "Off"],
          ["Week starting (UTC)", r.weekly?.week],
          ["Digital releases", r.weekly?.discovered],
          ["Feed admissions", r.weekly?.feeds],
          ["Remaining this week", r.weekly?.remaining ?? "No regional accounting for this profile"],
          [
            "Regional run",
            r.weekly &&
            (r.weekly.completedAt
              ? r.weekly.language + " · completed " + when(r.weekly.completedAt)
              : "No completion recorded for " + r.weekly.language),
          ],
          ["Last feed allowance before discovery", r.remaining],
          ["TV searches", r.searches + " per run"],
          ["TV submissions", r.downloads + " per run"],
          ["Combined batch", r.batch + " per phase"],
          ["Concurrent operations", r.concurrency],
          ["Staging reserve", bytes(r.minimumBytes)],
          ["TV retry", r.retryHours + " hours"],
          ["Seed policy", r.seedTime],
        ]),
        el(
          "p",
          {},
          "TV has separate limits within the combined batch. Named and brief requests share acquisition capacity. The weekly regional limit governs discovery. A completed regional run stays closed even if capacity remains. Concurrency does not cap queue length.",
        ),
      ),
      data.pending.length && panel(
        "Intake",
        data.pending.map((m) =>
          info(
            m.question || "Message · " + when(m.createdAt),
            el(
              "p",
              {},
              m.retryAt
                ? "Retry " + (m.retries || 1) + " eligible " + when(m.retryAt)
                : m.dispatch || "Awaiting the configured curator",
            ),
            link("ask", "Open message", { message: m.id }),
          )
        ),
      ),
      panel(
        "Protected transfers",
        el(
          "p",
          {},
          "Stall threshold · " + r.stallMinutes + " min. Maximum sample gap · " + r.gapMinutes +
            " min. Metadata grace · " + r.graceMinutes +
            " min. Switching requires explicit approval for each key, a fresh interface check and space to preserve partial files.",
        ),
        technical({
          configured: r.configured,
          installed: r.installed,
          nativePrerequisites: r.nativeReady,
        }),
      ),
      panel(
        "Operator settings",
        el(
          "p",
          {},
          "Only an operator can change the schedule, admission gate, limits and switch list. Pause writers before applying configuration.",
        ),
        actionsBar(
          link("operations"),
          link("reference", "Schedule commands", { q: "schedule" }),
          link("discover", "Manage briefs"),
        ),
      ),
    ],
    incidents(),
  ];
}
function incidents() {
  const selected = state().incident;
  const rows = data.incidents.map((i) => {
    const card = info(
      i.source + " · " + (i.kind === "rate-limit"
        ? "Rate limited"
        : i.kind === "credentials"
        ? "Check credentials"
        : "Source unavailable") +
        " · " + (i.affectedCount ?? i.affected.length) + " affected",
      facts([["Opened", when(i.openedAt)], ["Observed", when(i.observedAt)], [
        "Last provider success",
        when(i.lastSuccess),
      ], ["Next eligible probe", when(i.nextProbeAt)]]),
      el(
        "p",
        {},
        i.kind === "credentials"
          ? "An operator must restore access before retrying."
          : "The next eligible run checks the source. Unrelated work can continue.",
      ),
      actionsBar(i.affected.map((t) =>
        /^[me]-\d+$/.test(t) ? link("library", t, { item: t }) : el("p", {}, t)
      )),
      button("Ask about this incident", () =>
        attach(i.subject, i.source + " incident")),
      i.affectedCount > i.affected.length &&
        empty("Showing the first " + i.affected.length + " affected titles."),
    );
    card.dataset.key = i.subject;
    if (selected === i.subject && nextEnter) {
      card.open = true;
    }
    return card;
  });
  if (selected && !data.incidents.some((i) => i.subject === selected)) {
    rows.unshift(
      empty(
        "This incident has changed or is no longer in the current reading. Check the latest source evidence.",
      ),
    );
  }
  return rows;
}
function reference(s) {
  const tabs = actionsBar(
    link("reference", "Commands"),
    link("reference", "Workflow steps", { kind: "workflows" }),
    link("reference", "Imported records", { ref: "history" }),
  );
  const workflow = s.kind === "workflows";
  const groups = workflow
    ? workflows?.map(
      (w) => [
        w.name,
        w.steps.map(
          (step) => [
            step.command + " · " + step.name,
            stepDescriptions[step.command] || stepDescriptions[step.name] ||
            workflowDescriptions[step.command] || "Child workflow",
          ],
        ),
      ],
    )
    : commandGroups;
  return [
    tabs,
    search("Search commands, steps or IDs"),
    s.ref === "history"
      ? !s.q
        ? empty("Enter a title, old ID or record name.")
        : !historyMatches
        ? empty(taskError || "Checking imported history…")
        : !historyMatches.generation
        ? empty("No imported generation.")
        : historyMatches.rows.map((r) => technical(r, r.title + " · " + r.group))
      : groups?.map(([group, rows]) => {
        const results = rows.filter((row) =>
          [group, ...row].join(" ").toLowerCase().includes(s.q.toLowerCase())
        );
        return results.length
          ? panel(group, results.map(([form, description]) => info(form, el("p", {}, description))))
          : null;
      }) ?? empty(taskError || "Reading installed workflows…"),
  ];
}
function activity(s) {
  if (s.view === "operations") {
    return [
      el("p", {}, "Operator commands · each run writes history."),
      actionsBar(
        Object.keys(effects).slice(-3).map((k) =>
          button(effects[k][0], () => review(k), { disabled: operation?.status === "Running" })
        ),
      ),
      preview && technical(preview, "Last saved preview"),
      historyRows.map((r) =>
        panel(
          r.subjectLabel || r.mode,
          el("p", {}, [r.action || r.mode, when(r.started), r.status].join(" · ")),
          r.subject && /^[me]-/.test(r.subject) &&
            link("library", "Check result", { item: r.subject }),
          r.runId && link("feed", "Inspect workflow", { run: r.runId, kind: "workflow" }),
          technical(r),
        )
      ),
    ];
  }
  if (s.view === "reference") return reference(s);
  if (s.view === "feed") {
    return [
      button(paused ? "Resume feed" : "Pause feed", () => {
        paused = !paused;
        watchFeed();
        render();
      }),
      search("Filter service entries"),
      eventsPanel({
        ...feed,
        entries: [...logs, ...feed?.entries ?? []].filter((e) =>
          JSON.stringify(e).toLowerCase().includes(s.q.toLowerCase())
        ).sort((a, b) => b.at.localeCompare(a.at)),
      }),
    ];
  }
  return [
    s.view === "repairs" &&
    [incidents(), data.log.length && technical(data.log, "Recent decisions")],
    s.view === "transfers" &&
    select(
      "Transfer stage",
      [["all", "All transfers"], ["downloading", "Downloading"], ["queued", "Queued"], [
        "finishing",
        "Awaiting verification",
      ], ["seeding", "Seeding"]],
      s.stage || "all",
      (stage) => navigate({ stage, page: null }),
    ),
    search("Filter " + names[s.view].toLowerCase()),
    data.items.length ? list(data.items) : empty("No matching records."),
    pager(data.total),
  ];
}
const composer = $("ask"), draft = composer.querySelector("textarea");
new ResizeObserver(([entry]) => {
  document.documentElement.style.setProperty(
    "--dock-height",
    Math.ceil(entry.borderBoxSize[0].blockSize) + "px",
  );
}).observe($("dock"));
const stash = "hoardarr.ask.v1";
let writing = false, context;
function persist() {
  sessionStorage.setItem(stash, JSON.stringify({ text: draft.value, context }));
}
function attach(id, title) {
  context = id ? { id, title } : null;
  persist();
  draw(
    "context",
    context &&
      button(context.title + " ×", () => attach(null), {
        "aria-label": "Remove context " + context.title,
      }),
  );
  draft.focus();
}
const initial = JSON.parse(sessionStorage.getItem(stash) || "{}");
draft.value = initial.text || "";
context = initial.context;
draft.oninput = persist;
draft.onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    composer.requestSubmit();
  }
};
composer.onsubmit = (e) => {
  e.preventDefault();
  void send(draft.value);
};
async function send(text, parent) {
  if (writing || !text.trim()) return;
  if (serial !== readingRoute && context) {
    say("Wait for the selected title before sending.");
    return;
  }
  const sentFrom = serial;
  const selected = state().view === "ask" ? conversation : null;
  const prior = parent || selected;
  const subject = context?.id;
  const frame = {
    text: text.trim(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    subject,
    ...(prior
      ? prior.state === "question" && !prior.plan ? { parent: prior.id } : { previous: prior.id }
      : {}),
  };
  const saved = JSON.parse(sessionStorage.getItem("ask.outgoing") || "null");
  const key = saved && JSON.stringify(saved.frame) === JSON.stringify(frame)
    ? saved.key
    : crypto.randomUUID();
  sessionStorage.setItem("ask.outgoing", JSON.stringify({ key, frame }));
  writing = true;
  say("Saving…");
  try {
    const message = await call("messages.put", { ...frame, key });
    sessionStorage.removeItem("ask.outgoing");
    if (draft.value === text) draft.value = "";
    persist();
    say("Message saved.");
    if (sentFrom === serial && draft.value === "") go("ask", { message: message.id });
    else void update();
  } catch (e) {
    say(e.message + " Resend unchanged to reuse the message key.");
  } finally {
    writing = false;
  }
}
let streamRetry;
function watchChat(m) {
  if (streamRetry?.id !== m?.id) streamRetry = null;
  if (
    document.hidden || !m || m.state !== "saved" || m.retryHold ||
    m.retryAt && Date.parse(m.retryAt) > Date.now()
  ) {
    chat?.close();
    chat = null;
    return;
  }
  if (chat?.message === m.id || streamRetry?.until > Date.now()) return;
  chat?.close();
  const source = new EventSource("/api/library/live/" + encodeURIComponent(m.id) + "/stream");
  chat = source;
  source.message = m.id;
  source.onmessage = (e) => {
    if (chat !== source) return;
    const preview = JSON.parse(e.data);
    if (preview.id !== m.id) return;
    if (preview.done) {
      source.close();
      chat = null;
      if ($("stream")) $("stream").textContent = "Preview ended. Checking the saved message.";
      // A replayed terminal event may get here before the durable write.
      streamRetry = { id: m.id, until: Date.now() + 30000, delay: 30000 };
      schedule(200);
      return;
    }
    const target = $("stream");
    if (target) target.textContent = "Live preview · " + preview.phase + " " + preview.text;
  };
  source.onerror = () => {
    if (chat !== source) return;
    source.close();
    chat = null;
    const delay = Math.min(60000, (streamRetry?.delay ?? 2000) * 2);
    streamRetry = { id: m.id, delay, until: Date.now() + delay };
    schedule(400);
    if ($("stream")) {
      $("stream").textContent = "Reply stream interrupted. Checking the saved message.";
    }
  };
}
async function retryTurn(m) {
  const slot = "retry-" + m.id + "/" + m.retryHold;
  const key = sessionStorage.getItem(slot) || crypto.randomUUID();
  sessionStorage.setItem(slot, key);
  try {
    const result = await call("messages.retry", { id: m.id, key, revision: m.retryHold });
    sessionStorage.removeItem(slot);
    if (state().message === m.id) conversation = result;
    say("Retry saved. The configured dispatcher can resume this turn.");
    void update();
  } catch (e) {
    say(e.message);
  }
}
const messageStatus = (m) =>
  m.retryHold
    ? "Paused after " + m.retries + " attempts"
    : m.requestId
    ? "Request accepted"
    : m.state === "question"
    ? "Needs your answer"
    : m.working
    ? "Agent considering"
    : m.retryAt
    ? "Message saved · retry eligible " + when(m.retryAt)
    : m.state === "saved"
    ? "Message saved · awaiting curator"
    : m.state === "proposed"
    ? "Proposal saved"
    : "Reply saved";
function ask() {
  const chain = [], seen = new Set();
  let current = conversation;
  while (current && !seen.has(current.id)) {
    chain.unshift(current);
    seen.add(current.id);
    current = inbox.find((m) => m.id === (current.parent || current.previous));
  }
  const earlier = chain[0]?.parent || chain[0]?.previous;
  return [
    tag(
      "div",
      "heading",
      el("h1", {}, "Ask"),
      button("New conversation", () => {
        attach(null);
        go("ask");
      }),
    ),
    tag(
      "p",
      "note",
      "Enter sends. Shift + Enter adds a line. Direct controls work while the curator is offline.",
    ),
    taskError && empty(taskError),
    earlier && !seen.has(earlier) && link("ask", "Earlier turn", { message: earlier }),
    chain.map((m) =>
      el(
        "article",
        { class: "turn", "data-key": "turn-" + m.id },
        el(
          "small",
          {},
          when(m.createdAt) + " · " + (m.fromBrief ? "Brief request" : m.actor) +
            (m.responder ? " · Reply from " + m.responder : ""),
        ),
        el("h2", {}, m.text),
        el("strong", {}, messageStatus(m)),
        m.reply?.text && tag("p", "reply", m.reply.text),
        m.retryHold &&
          actionsBar(
            button("Retry this message", () => retryTurn(m)),
            el("p", {}, "Accepted work stays in place. Only this turn resumes."),
          ),
        m.retryAt &&
          el(
            "p",
            {},
            m.attemptsLeft +
              " automatic attempts remain. You can still use the title and brief controls.",
          ),
        m.truncated && link("ask", "Read full turn", { message: m.id }),
        m.state === "question" && !m.plan && m.reply &&
          actionsBar(
            m.reply.choices.map((c) => button(c, () => send(c, m))),
            button("Write answer", () => draft.focus()),
          ),
        m.attention && m.plan &&
          el(
            "p",
            {},
            "Only choices that need you appear in Decisions. Routine checks and recoveries stay in Activity.",
          ),
        m.answeredBy && link("ask", "Read answer", { message: m.answeredBy }),
        m.reply?.removal &&
          button("Review local removal…", () => actions.savedRemoval(m.reply.removal)),
        m.reply?.stats && link("stats", "Open stats", m.reply.stats),
        m.requestId && link("requests", "Track request", { request: m.requestId }),
        m.dispatch &&
          el(
            "p",
            {},
            [
              m.dispatch,
              m.dispatchReason,
              m.nextAttempt && ("Eligible " + when(m.nextAttempt)),
              m.dispatchAttempts && m.dispatch === "pending"
                ? m.immediateLeft + " immediate attempts left"
                : null,
            ].filter(Boolean).join(" · "),
          ),
        m.subject && m.subject.startsWith("incident:")
          ? link("repairs", "Attached incident · Check current evidence", { incident: m.subject })
          : m.subject && button("Attached · " + m.subject, () =>
            m.subject.startsWith("brief:")
              ? go("discover", { brief: m.subject.slice(6) })
              : go("library", { item: m.subject })),
        m.plan && proposalPanel(m),
      )
    ),
    conversation?.state === "saved" &&
    el("p", { id: "stream", "data-key": "stream-" + conversation.id }),
    conversation?.requestId && requestPanel(requestStatus),
    actionsBar(btn("add-title", "Request by name"), link("discover", "Create a brief")),
    inbox.length && panel(
      "Conversations",
      inbox.slice(0, 20).map((m) =>
        button([m.text, el("small", {}, messageStatus(m))], () => go("ask", { message: m.id }), {
          class: "record",
          "data-key": "msg-" + m.id,
        })
      ),
      actionsBar(
        offsetOf(state().older) > 0 &&
          button(
            "Newer conversations",
            () => navigate({ older: Math.max(0, offsetOf(state().older) - 20), message: null }),
          ),
        inbox.length > 20 &&
          button(
            "Older conversations",
            () => navigate({ older: offsetOf(state().older) + 20, message: null }),
          ),
      ),
    ),
  ];
}
function watchFeed() {
  if (document.hidden || paused || state().view !== "feed") {
    stream?.close();
    stream = null;
    return;
  }
  if (stream) return;
  stream = new EventSource("/api/feed/stream");
  stream.addEventListener("entries", (e) => {
    logs = [...new Map([...JSON.parse(e.data), ...logs].map((r) => [r.id, r])).values()].slice(
      0,
      200,
    );
    if (state().view === "feed" && !paused) render();
  });
  stream.onerror = () => {
    if (!paused) say("Service feed interrupted. Last entries retained.");
  };
}
function health() {
  if (data) {
    const { catalog, rules } = data;
    $("reading").textContent = catalog.refreshing
      ? "Checking catalog · Last read " + age(catalog.observed)
      : catalog.stale
      ? "Catalog unavailable · Last read " + age(catalog.observed)
      : rules?.refreshing
      ? "Checking settings" +
        (rules.checkedAt ? " · Last read " + age(Date.parse(rules.checkedAt)) : "")
      : rules?.stale || !rules
      ? "Settings unavailable"
      : "";
  }
  $("health").textContent = [
    connected ? "Updates connected" : "Updates reconnecting",
    ...["live", "catalog"].map((k) =>
      (k === "live" ? "Downloader" : "Catalog") + " checked " + age(data?.[k].observed) +
      (data?.[k].stale ? " · stale" : data?.[k].refreshing ? " · updating" : "")
    ),
    "Catalog change observed " + age(data?.catalog.changed),
  ].join(" · ");
}
setInterval(() => {
  if (!document.hidden && data) health();
}, 5000);
function render() {
  if (!data || readingRoute !== serial) return;
  for (const id of ["results", "inspector", "brief-panel"]) $(id).inert = false;
  $("workspace").removeAttribute("aria-busy");
  const s = state();
  const before = document.activeElement;
  const top = before?.closest("[data-key]")?.getBoundingClientRect().top;
  const showPane = !!(s.id || s.view === "requests" && s.request || s.view === "feed" && s.run);
  $("workspace").classList.toggle("inspecting", showPane);
  $("inspector").hidden = !showPane;
  if (s.view === "stats") stats(s);
  if (s.view === "discover") {
    briefs.render();
    void briefs.read();
  }
  const content = s.view === "today"
    ? today()
    : s.view === "library"
    ? library()
    : s.view === "automation"
    ? automation()
    : s.view === "ask"
    ? ask()
    : s.view === "discover" || s.view === "stats"
    ? []
    : [el("h1", {}, names[s.view]), activity(s)];
  draw("results", content);
  draw(
    "inspector",
    showPane &&
      tag(
        "h1",
        "sr compact-heading",
        s.request ? "Request details" : s.run ? "Run details" : data.detail?.row.title || "Details",
      ),
    showPane && detail(s),
  );
  if (
    before?.isConnected && before !== document.body && top != null && before.closest("#listing")
  ) {
    before.focus({ preventScroll: true });
    scrollBy(0, before.closest("[data-key]").getBoundingClientRect().top - top);
  }
  health();
}
function parallelReads(s, signal) {
  const started = new Map();
  function query(op, input) {
    const key = JSON.stringify([op, input]);
    if (!started.has(key)) {
      const promise = call(op, input, signal);
      // Navigation or a failed primary read can make this result unnecessary.
      promise.catch(() => {});
      started.set(key, promise);
    }
    return started.get(key);
  }
  if (s.view === "ask") {
    query("messages.list", { offset: offsetOf(s.older), limit: 21 });
    if (s.message) query("messages.get", { id: s.message });
  }
  if (s.view === "discover") void briefs.read(false, false, true);
  if (!files && s.receipt && s.receipt !== "latest" && /^[me]-[1-9]\d*$/.test(s.id)) {
    query("files.get", fileQuery(s, s.id, s.receipt));
  }
  return query;
}
function fileQuery(s, subject, verifiedAt) {
  return {
    subject,
    verifiedAt,
    fileOffset: 40 * Math.max(0, Math.min(50000, offsetOf(s.filePage)) - 1),
  };
}
let walk = 0;
async function extras(s, token, query, cycle) {
  const jobs = [], signal = routeReads.signal;
  const current = () => token === serial && cycle === walk && !signal.aborted;
  const load = (url) => api(url, { signal });
  const read = (job, apply) =>
    jobs.push(
      job.then((v) => {
        if (current()) apply(v);
      }).catch((e) => {
        if (current()) {
          taskError = e.message;
          render();
        }
      }),
    );
  if (s.view === "ask") {
    read(query("messages.list", { offset: offsetOf(s.older), limit: 21 }), (rows) => inbox = rows);
    if (s.message) read(query("messages.get", { id: s.message }), (m) => conversation = m);
    else conversation = null;
  }
  if (s.view === "automation") read(query("automation.history"), (v) => components = v);
  if (s.request && s.view === "requests") {
    read(
      query("requests.get", { id: s.request, offset: offsetOf(s.targets) }),
      (v) => requestStatus = v.requests[0],
    );
  }
  if (s.view === "reference" && s.kind === "workflows" && !workflows) {
    read(load("/api/reference/workflows"), (v) => workflows = v);
  }
  if (s.view === "reference" && s.ref === "history" && s.q) {
    read(query("history.find", { text: s.q }), (v) => historyMatches = v);
  }
  if (s.view === "operations" || operation?.status === "Running") {
    read(load("/api/operations"), (v) => {
      operation = v.operation;
      historyRows = v.history;
      preview = v.preview;
    });
  }
  if (s.view === "feed" && !paused) read(load("/api/feed"), (v) => feed = v);
  const run = s.view === "feed" ? s.run || s.id?.split(":")[2] : null;
  if (run) {
    read(
      load(
        "/api/feed?run=" + encodeURIComponent(run) + "&kind=" +
          encodeURIComponent(s.kind || s.id?.split(":")[1] || "workflow"),
      ),
      (v) => events = v,
    );
  }
  const d = data.detail;
  if (d?.row.key && /^[me]-/.test(d.row.key)) {
    const subject = d.row.key;
    const verifiedAt = s.receipt === "latest" ? d.selectedReceipt?.at : s.receipt;
    if (verifiedAt && (!files || fileRevision !== data.catalog.revision)) {
      read(query("files.get", fileQuery(s, subject, verifiedAt)), (v) => {
        fileRevision = data.catalog.revision;
        files = v;
        render();
        openedReceipt(token, subject, verifiedAt, v);
      });
    } else if (verifiedAt && files) openedReceipt(token, subject, verifiedAt, files);
    if (!events) {
      const revision = data.catalog.revision;
      void load("/api/feed?item=" + encodeURIComponent(subject)).then((v) => {
        if (token !== serial || data?.catalog.revision !== revision) return;
        events = v;
        render();
      }).catch((e) => {
        if (token !== serial || events) return;
        taskError = e.message;
        render();
      });
    }
  }
  await Promise.all(jobs);
  if (!current()) return;
  if (s.view === "ask") {
    render();
    watchChat(conversation);
    if (
      conversation?.state === "saved" && !conversation.retryHold &&
      !(Date.parse(conversation.retryAt) > Date.now())
    ) schedule(4000);
    if (conversation?.requestId) {
      try {
        const v = await query("requests.get", {
          id: conversation.requestId,
          offset: offsetOf(s.targets),
        });
        if (current()) requestStatus = v.requests[0];
      } catch (e) {
        if (current()) taskError = e.message;
      }
    }
  }
  if (current() && jobs.length && !s.receipt && (s.view !== "ask" || requestStatus)) render();
}
let dueAt = Infinity;
function schedule(ms) {
  if (document.hidden || dueAt <= performance.now() + ms) return;
  clearTimeout(timer);
  dueAt = performance.now() + ms;
  timer = setTimeout(() => update(), ms);
}
async function restoreRoute(s, token, options) {
  if (s.view === "stats") {
    await loadingStats;
    if (token !== serial) return;
  }
  if (s.view === "discover") {
    await briefs.read();
    if (token !== serial) return;
  }
  if (token === serial) {
    const { saved, focus } = options;
    if (!saved) scrollTo(0, 0);
    if (saved) restore(saved);
    else if (
      focus && !document.querySelector("dialog[open]") &&
      !document.activeElement?.closest("#dock, .brief-form")
    ) {
      const collection = s.view === "discover" && (s.collection || s.picks || s.run) &&
        document.querySelector(
          '#brief-panel [aria-label="Brief collections"] [aria-pressed="true"]',
        );
      const request = s.view === "discover" && s.request && $("brief-request-heading");
      const receipt = s.receipt && $("selected-receipt");
      const target = request || receipt || collection ||
        (!$("inspector").hidden
          ? $("inspector")
          : s.view === "stats"
          ? $("stats-heading")
          : $("workspace"));
      target.focus({ preventScroll: true });
      if (request) request.closest("section").scrollIntoView({ block: "start" });
      else if (receipt) {
        $("inspector").scrollTop = 0;
        if (receipt.getBoundingClientRect().top > innerHeight - 230) {
          receipt.scrollIntoView({ block: "start" });
        }
      } else if (collection) collection.closest("nav").scrollIntoView({ block: "start" });
      if (target === $("inspector")) target.scrollTop = 0;
    }
  }
}
let retryReading = 0;
function readingDeadline() {
  if (
    !data || data.catalog.refreshing || data.rules?.refreshing || !data.rules ||
    data.live.refreshing
  ) {
    retryReading = Math.min(8000, retryReading ? retryReading * 2 : 500);
    return retryReading;
  }
  retryReading = 0;
  // The service checks even with no subscribers. Recover a dropped final
  // notification before the prior catalog expires, and poll live views when
  // the stream is down. Time is relative to receipt to tolerate clock skew.
  return connected ? 14000 : 3500;
}
let synced;
let nextEnter;
async function update(options) {
  if (options) nextEnter = options;
  if (refreshing === serial) {
    dirty = true;
    return;
  }
  if (document.hidden) return;
  clearTimeout(timer);
  dueAt = Infinity;
  const token = serial, s = state();
  refreshing = token;
  dirty = false;
  try {
    const primary = call("owner.read", inputFor(s), routeReads.signal);
    const query = parallelReads(s, routeReads.signal);
    const v = await primary;
    const cycle = token === serial ? ++walk : walk;
    if (token !== serial) return;
    if (data?.summary.decisions !== v.summary.decisions && data) {
      $("announce").textContent = v.summary.decisions + " decisions pending.";
    }
    if (synced) {
      if (synced !== boundaries.get(v)) dirty = true;
      synced = undefined;
    }
    data = v;
    // Turn a legacy "latest" link into a stable selection before fetching or marking a receipt.
    if (
      s.receipt === "latest" && !v.catalog.stale && !v.catalog.refreshing &&
      data.detail?.selectedReceipt
    ) {
      s.receipt = data.detail.selectedReceipt.at;
      const url = new URL(location.href);
      url.searchParams.set("receipt", s.receipt);
      history.replaceState(history.state, "", url);
    }
    online = true;
    readingRoute = token;
    if ($("notice").textContent.startsWith("Update unavailable.")) {
      say("The library is available again.");
    }
    if (!draft.value && !context && s.subject) context = { id: s.subject, title: s.subject };
    if (!draft.value && nextEnter && data.detail) {
      context = { id: data.detail.row.key || data.detail.row.id, title: data.detail.row.title };
    }
    if (!draft.value && nextEnter && !data.detail && s.view !== "ask" && !s.subject) context = null;
    if (nextEnter) persist();
    if (context) {
      draw(
        "context",
        button(context.title + " ×", () => attach(null), {
          "aria-label": "Remove context " + context.title,
        }),
      );
    } else draw("context");
    render();
    traceFrame(v, "paint");
    const navigation = nextEnter;
    nextEnter = null;
    if (navigation) void restoreRoute(s, token, navigation);
    void extras(s, token, query, cycle).then(() => {
      if (token === serial && cycle === walk) traceFrame(v, "extras");
    }).catch((e) => {
      if (token === serial) taskError = e.message;
    });
  } catch (e) {
    if (token !== serial) return;
    online = false;
    if (!data) $("reading").textContent = "";
    say("Update unavailable. " + e.message);
    if (!data || nextEnter) {
      $("results").inert = false;
      $("inspector").hidden = true;
      $("workspace").classList.remove("inspecting");
      $("workspace").removeAttribute("aria-busy");
      draw(
        "results",
        empty("No current reading. Your draft is retained."),
        button("Retry", () => update()),
      );
    }
  } finally {
    if (refreshing === token) {
      refreshing = undefined;
      schedule(
        dirty
          ? 0
          : !online
          ? 10000
          : operation?.status === "Running" || conversation?.state === "saved" &&
              !conversation.retryHold && !(Date.parse(conversation.retryAt) > Date.now())
          ? 4000
          : readingDeadline(),
      );
    }
  }
}
let changes, retry, started = false, lastEvent;
function startup() {
  if (started) return;
  started = true;
  enter(history.state);
}
function subscribe() {
  clearTimeout(retry);
  if (document.hidden) {
    changes?.close();
    changes = null;
    connected = false;
    chat?.close();
    chat = null;
    clearTimeout(timer);
    dueAt = Infinity;
    return;
  }
  if (changes) return;
  const source = new EventSource("/api/changes");
  changes = source;
  source.onmessage = (e) => {
    if (changes !== source) return;
    connected = true;
    backoff = 1000;
    let { kind, revision } = JSON.parse(e.data);
    const [boot, number] = String(revision).split(":");
    const sequence = Number(number);
    if (kind !== "sync" && lastEvent && revision) {
      if (boot === lastEvent.boot && sequence <= lastEvent.sequence) return;
      if (boot !== lastEvent.boot || sequence !== lastEvent.sequence + 1) kind = "sync";
    }
    lastEvent = revision ? { boot, sequence } : undefined;
    const s = state();
    if (kind === "sync" && refreshing === serial) {
      synced = revision || "missing";
    } else if (kind !== "sync" || !revision || revision !== boundaries.get(data)) {
      if (["sync", "briefs", "catalog"].includes(kind) && s.view === "discover") {
        void briefs.read(true);
      }
      if (s.view === "stats" && kind !== "messages") {
        document.dispatchEvent(new Event("nightshift:reading"));
      }
      if (
        kind === "sync" || kind === "catalog" ||
        // A narrow publication also confirms any preview served while
        // checking the hint, even on a route outside the changed section.
        (data?.catalog.refreshing || refreshing === serial) &&
          ["messages", "briefs", "arrivals"].includes(kind) ||
        kind === "arrivals" && (s.id || ["today", "deliveries"].includes(s.view)) ||
        kind === "briefs" && ["today", "library", "discover"].includes(s.view) ||
        kind === "messages" &&
          (s.id || ["today", "ask", "decisions", "requests"].includes(s.view)) ||
        kind === "live" &&
          (s.id || ["today", "transfers", "automation", "repairs", "library"].includes(s.view))
      ) {
        if (refreshing === serial) dirty = true;
        else schedule(0);
      }
    }
    health();
  };
  source.onerror = () => {
    if (changes !== source) return;
    startup();
    connected = false;
    health();
    schedule(3500);
    source.close();
    changes = null;
    retry = setTimeout(subscribe, backoff);
    backoff = Math.min(60000, backoff * 2);
  };
}
function commands() {
  const modal = $("commands-dialog"), input = $("command-text");
  function show() {
    const term = input.value.trim().toLowerCase();
    const choose = (title, action) =>
      button(title, () => {
        modal.close();
        action();
      });
    draw(
      "command-destinations",
      Object.entries(names).filter(([, title]) => title.toLowerCase().includes(term)).map((
        [id, title],
      ) => choose(title, () => go(id))),
      commandGroups.flatMap(([, rows]) => rows).filter((row) =>
        row.join(" ").toLowerCase().includes(term)
      ).slice(0, 15).map(([form]) => choose(form, () => go("reference", { q: form }))),
    );
  }
  input.value = "";
  input.oninput = show;
  show();
  modal.showModal();
  input.focus();
}
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    commands();
  } else if (
    e.key === "Escape" && !document.querySelector("dialog[open]") && !$("inspector").hidden
  ) closePane();
  else if (
    e.key === "/" && !e.ctrlKey && !e.metaKey && !e.target.closest("input,textarea,select,dialog")
  ) {
    e.preventDefault();
    draft.focus();
  }
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.go) go(b.dataset.go);
  if (b.dataset.action === "commands") commands();
  if (b.dataset.action === "ask-agent") {
    attach(b.dataset.id, lookup(b.dataset.id)?.title || b.dataset.id);
  }
});
document.addEventListener("error", (e) => {
  if (e.target instanceof HTMLImageElement) {
    e.target.dataset.artworkFailed = "";
    e.target.hidden = true;
  }
}, true);
document.addEventListener("visibilitychange", () => {
  subscribe();
  watchFeed();
  if (!document.hidden && started) void update();
});
window.addEventListener("pagehide", () => {
  changes?.close();
  changes = null;
  stream?.close();
  stream = null;
  chat?.close();
  chat = null;
  clearTimeout(timer);
  clearTimeout(retry);
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) {
    subscribe();
    watchFeed();
    void update();
  }
});
function oldStatsLink() {
  if (!/^#stats(?:\?|$)/.test(location.hash)) return false;
  const query = new URLSearchParams(location.hash.split("?")[1]);
  query.set("view", "stats");
  history.replaceState(null, "", "?" + query);
  return true;
}
oldStatsLink();
window.addEventListener("hashchange", () => {
  if (oldStatsLink()) enter();
});
// Subscribe and start HTTP together. A sync crossing the first HTTP read is
// reconciled against the server's opaque revision, including on reconnect.
subscribe();
startup();
function proposalPanel(m) {
  return m.plan.map((part, slot) => {
    const v = part.proposal;
    const decide = async (choice) => {
      const storage = "decision." + part.revision;
      const key = part.command || sessionStorage.getItem(storage) || crypto.randomUUID();
      sessionStorage.setItem(storage, key);
      const result = await call("messages.decide", {
        id: m.id,
        slot,
        revision: part.revision,
        key,
        choice,
      });
      sessionStorage.removeItem(storage);
      if (state().message === m.id) conversation = result;
      say("Choice recorded.");
      void update();
      return result.plan[slot];
    };
    const title = v.kind === "brief"
      ? v.settings.text
      : v.kind === "title"
      ? v.title || "Which show and season?"
      : v.action.replaceAll("-", " ");
    const edit = async () => {
      try {
        if (v.kind === "title") {
          actions.add({
            name: v.title,
            media: v.mediaKind,
            year: v.year,
            scope: v.selection?.scope || "through-finale",
            season: v.selection?.season,
            episode: v.selection?.episode,
            apply: (proposal) => decide({ kind: "title", proposal }),
          });
        }
        if (v.kind === "brief") {
          go("discover");
          briefs.propose(v.settings, async (settings) => {
            const saved = await decide({ kind: "brief", settings });
            go("discover", { brief: saved.brief });
          });
        }
        if (v.kind === "manage" || v.kind === "brief-control") {
          await decide({ kind: "open" });
          if (v.kind === "manage") go("library", { item: v.subject });
          else go("discover", { brief: v.id });
        }
      } catch (e) {
        say(e.message);
      }
    };
    return el(
      "section",
      { class: "candidate", "data-key": "part-" + part.revision },
      el("h3", {}, title),
      el(
        "p",
        {},
        part.result
          ? ((({
            accepted: "Request accepted",
            scheduled: "Brief scheduled",
            cancelled: "Cancelled",
            opened: "Controls opened",
          })[part.result] || part.result) + " · " + when(part.decidedAt))
          : v.kind === "brief"
          ? [
            v.settings.region,
            v.settings.timezone,
            v.settings.maxMinutes && "Up to " + v.settings.maxMinutes + " min (editable)",
            "Suggestions only",
          ].filter(Boolean).join(" · ")
          : v.selection
          ? scope(v.selection)
          : v.kind === "title"
          ? "Choose the series and season. A follow without a final episode stays open. Other choices can proceed independently."
          : "Review this action on the original record. Opening it makes no library change.",
      ),
      part.command && !part.result && part.choice
        ? actionsBar(
          primary("Resume saved choice", () => decide(part.choice).catch((e) => say(e.message))),
        )
        : part.result
        ? actionsBar(
          part.brief && link("discover", "Open scheduled brief", { brief: part.brief }),
          part.requestId && link("requests", "Track request", { request: part.requestId }),
        )
        : actionsBar(
          primary(
            v.kind === "brief"
              ? "Review brief"
              : v.kind === "title"
              ? "Choose title and scope"
              : "Open controls",
            edit,
          ),
          button("Cancel this part", () => decide({ kind: "cancel" }).catch((e) => say(e.message))),
        ),
      technical({
        message: m.id,
        author: m.actor,
        proposedBy: m.responder ?? m.actor,
        revision: part.revision,
        decisionBy: part.actor,
        command: part.command,
        choice: part.choice,
        result: part.result,
        request: part.requestId,
        brief: part.brief,
        recorded: part.decidedAt,
      }, "Decision evidence"),
    );
  });
}
