import { awaitingLibrary, frontShelf, jacket, onDisk } from "./night-shift.js";
import { briefShelf } from "./briefs.js";
import { statsView } from "./stats.js";
import { libraryActions } from "./actions.js";
import { commandGroups, stepDescriptions, workflowDescriptions } from "./reference.js";
const $ = (id) => document.getElementById(id);
const views = {
  home: "Library",
  library: "Catalog",
  transfers: "Transfers",
  briefs: "Briefs",
  stats: "Stats",
  attention: "Attention",
  activity: "Activity",
  reference: "Reference",
};
const stages = {
  all: ["All transfers"],
  downloading: ["Downloading", "↓", "receive"],
  queued: ["Waiting", "◷", "wait"],
  finishing: ["Waiting for library", "◷", "wait"],
  seeding: ["Seeding", "↑", "send"],
};
const transferProblems = ["missing", "failed", "blocked"];
const modes = {
  preview: ["Preview plan", "Calculate the next acquisitions and deliveries."],
  discover: ["Refresh discovery", "Refresh the catalog and tracked episode lists."],
  run: [
    "Run media pipeline",
    "Reconcile transfers, deliver ready files, and acquire eligible releases.",
  ],
};
const words = {
  wanted: "Waiting for a matching release",
  selected: "Release selected",
  blocked: "Needs review",
  paused: "Paused",
  downloading: "Downloading",
  queued: "Waiting for a slot",
  seeding: "Seeding",
  transferred: "Delivered",
  "cleanup-pending": "Delivered · cleanup pending",
  "transfer-ready": "Ready for delivery",
  "seed-stopped": "Seeding complete",
  "metadata-timeout": "Waiting for release metadata",
  metadata: "Collecting release metadata",
  stall: "Stalled",
  progress: "Moving",
  inactive: "Inactive",
  baseline: "Starting byte count recorded",
  idle: "No new bytes since the last check",
  uncertain: "Measuring progress",
  "provider-error": "Provider unavailable",
  "authentication-error": "Provider sign-in failed",
  "no-releases": "No releases found",
  "low-seeders": "Too few seeders",
  "not-1080p-web": "Quality differs from 1080p web",
  "no-acceptable-release": "No eligible release",
  "identity-mismatch-rejected": "Identity differs",
  "title-mismatch": "Title differs",
  "year-mismatch": "Release year differs",
  "episode-token-mismatch": "Episode number differs",
  "cam-ts-tc": "Cinema recording",
  "executable-archive": "Executable archive",
  pack: "Release pack",
  "too-large": "Exceeds size limit",
  "source-not-allowed": "Source excluded",
};
const label = (value) =>
  words[value] ??
    String(value || "Unknown").replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase());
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
function duration(s) {
  if (s < 60) return "<1 min";
  if (s < 3600) return Math.round(s / 60) + " min";
  if (s < 86400) return Math.round(s / 3600) + " hr";
  return Math.round(s / 86400) + " days";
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
  node.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return node;
}
const tag = (t, c, ...kids) => el(t, { class: c }, ...kids);
const btn = (action, text, extra = {}) =>
  el("button", { "data-action": action, type: "button", ...extra }, text);
const empty = (t) => tag("p", "empty", t);
const field = (title, ...children) =>
  tag("section", "panel", tag("div", "panel-head", tag("h2", "", title)), children);
const glyph = (word, kind) => tag("span", "glyph " + kind, word);
const keyOf = (n) => n.nodeType === 1 ? n.getAttribute("data-key") : null;
// Patch in place so a live reading cannot reset focus, text selection, scrolling, or native disclosures.
function patch(parent, children) {
  const keys = new Map(Array.from(parent.children, (n) => [keyOf(n), n]).filter(([k]) => k));
  let cursor = parent.firstChild;
  for (const next of children) {
    const key = keyOf(next);
    let old = key ? keys.get(key) : cursor;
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
          !(a.name === "data-artwork-failed" &&
            old.getAttribute("src") === next.getAttribute("src"))
        ) {
          old.removeAttribute(a.name);
        }
      }
      for (const a of next.attributes) {
        if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
      }
      if (next.onclick) old.onclick = next.onclick;
      if (next.onsubmit) old.onsubmit = next.onsubmit;
      if (!["chat-log", "brief-schedule"].includes(old.id)) patch(old, [...next.childNodes]);
      if (old.tagName === "SELECT" && !old.closest(".brief-form") && old.value !== next.value) {
        old.value = next.value;
      }
      if (old.tagName === "INPUT" && old.type === "search" && old.value !== next.value) {
        old.value = next.value;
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
let snapshot,
  offline = false,
  busy = false,
  mode = "preview",
  message = "",
  timer,
  lastPanel,
  historyRestore = false;
let rows = [],
  byId = new Map(),
  catalogByKey = new Map(),
  series = new Map(),
  incoming = [],
  review = [],
  delivered = [],
  verified = new Set(),
  seenCatalog = false;
const mobile = matchMedia("(max-width:720px)");
const params = () => new URLSearchParams(location.search);
function state() {
  const p = params();
  return {
    view: Object.hasOwn(views, p.get("view")) ? p.get("view") : p.has("brief") ? "briefs" : "home",
    section: ["operations", "feed"].includes(p.get("section")) ? p.get("section") : "deliveries",
    stage: Object.hasOwn(stages, p.get("stage")) ? p.get("stage") : "all",
    id: p.get("item"),
    q: p.get("q") || "",
    page: Math.max(1, Number.parseInt(p.get("page"), 10) || 1),
    sort: p.get("sort") || "title",
    kind: p.get("kind") || "all",
    filter: p.get("filter") || "all",
    parent: p.get("parent"),
    range: p.get("range") || "24h",
    metric: p.get("metric") || "bytes",
    feature: p.get("feature"),
    episode: p.get("ep"),
    season: p.get("season"),
  };
}
function remember() {
  history.replaceState({
    ...history.state,
    y: scrollY,
    pane: $("inspector").scrollTop,
    focus: document.activeElement?.closest("[data-key]")?.dataset.key,
    open: [...$("inspector").querySelectorAll("details[open]")].map((n) => n.dataset.key),
  }, "");
}
function restore() {
  const h = history.state || {};
  for (const n of $("inspector").querySelectorAll("details")) {
    n.open = h.open?.includes(n.dataset.key) ?? n.open;
  }
  const k = h.focus;
  if (k) {
    document.querySelector('[data-key="' + CSS.escape(k) + '"]')?.focus({ preventScroll: true });
  }
  $("inspector").scrollTop = h.pane || 0;
  scrollTo(0, h.y || 0);
}
function navigate(changes, { replace = false, reset = false } = {}) {
  if (dialog.open) dialog.close();
  hideHint();
  remember();
  const url = new URL(location.href);
  if (reset) url.search = "";
  for (const [k, v] of Object.entries(changes)) {
    if (v == null || v === "") url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  const from = state();
  history[replace ? "replaceState" : "pushState"](
    { from: replace ? history.state?.from : location.href },
    "",
    url,
  );
  if (
    from.view === "stats" && !reset &&
    Object.keys(changes).every((k) => k === "range" || k === "metric")
  ) {
    stats(state());
    return;
  }
  message = "";
  render();
  if (from.id !== state().id) {
    $("inspector").scrollTop = 0;
    if (state().id) {
      $("inspector").focus({ preventScroll: true });
      if (!mobile.matches && $("inspector").getBoundingClientRect().top < 0) {
        $("inspector").scrollIntoView({ block: "nearest" });
      }
    }
  }
  if (reset) scrollTo(0, 0);
}
window.addEventListener("popstate", () => {
  if (dialog.open) dialog.close();
  hideHint();
  render();
  restore();
});
const isEpisode = (r) => r.showId != null;
const code = (r) =>
  r.season != null && r.episode != null
    ? "S" + String(r.season).padStart(2, "0") + "E" + String(r.episode).padStart(2, "0")
    : "";
const pretty = (r) => r.episodeTitle || r.title || "Untitled";
const context = (r) => [r.show, code(r)].filter(Boolean).join(" · ");
const groupId = (id) => "series:" + id;
function refreshRows() {
  const cats = snapshot.catalog.rows,
    hash = new Map(cats.filter((c) => c.hash && !c.archived).map((c) => [c.hash.toLowerCase(), c]));
  const active = new Map();
  const live = snapshot.live.rows.map((t) => {
    const c = hash.get(t.id.toLowerCase());
    const r = {
      ...c,
      ...t,
      id: String(c?.id ?? t.id),
      title: c?.title ?? t.title,
      catalogState: c?.state,
      release: t.title,
      live: true,
    };
    active.set(r.id, r);
    return r;
  });
  rows = [
    ...live,
    ...cats.filter((r) => !active.has(String(r.id))).map((r) => ({ ...r, id: String(r.id) })),
  ];
  catalogByKey = new Map(rows.filter((r) => r.key).map((r) => [r.key, r]));
  byId = new Map(rows.map((r) => [r.id, r]));
  series = new Map(
    (snapshot.catalog.shows || []).map(
      (s) => [groupId(s.id), { ...s, id: groupId(s.id), name: s.name, episodes: [] }],
    ),
  );
  for (const c of cats) {
    if (c.review || !isEpisode(c)) continue;
    const id = groupId(c.showId);
    if (!series.has(id)) {
      series.set(id, {
        id,
        key: c.seriesKey,
        name: c.show || "Untitled series",
        episodes: [],
        artwork: c.seriesArtwork,
      });
    }
    series.get(id).key ||= c.seriesKey;
    series.get(id).follows ||= c.follows;
    series.get(id).artwork ||= c.seriesArtwork;
    series.get(id).episodes.push(byId.get(String(c.id)));
  }
  for (const s of series.values()) {
    s.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
  }
  incoming = live.filter((r) => !r.archived);
  review = rows.filter((r) =>
    !r.archived &&
    (r.review || transferProblems.includes(r.state) || transferProblems.includes(r.catalogState) ||
      r.recovery === "isolated" ||
      !r.seed && (r.state === "paused" ||
          r.live && ["stall", "metadata-timeout"].includes(r.health?.decision)))
  );
  delivered = cats.flatMap((r) => (r.deliveries ?? []).map((event) => ({ ...event, item: r })))
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  if (snapshot.catalog.observed) {
    const now = new Set(delivered.map((event) => event.id));
    if (seenCatalog && [...now].some((k) => !verified.has(k))) {
      const mark = document.querySelector(".vault-mark");
      mark.classList.remove("deposit");
      void mark.offsetWidth;
      mark.classList.add("deposit");
      $("announce").textContent = "New delivery verified.";
    }
    verified = now;
    seenCatalog = true;
  }
}
function issue(r) {
  if (r.review) return r.reviewKind === "provider" ? "Provider problems" : "Needs your decision";
  return "Transfer problems";
}
function condition(r) {
  if (r.archived) return "Removed from this library";
  if (r.review) return r.reviewKind === "provider" ? "Provider unavailable" : "Review needed";
  if (onDisk(r)) return "Available locally";
  if (r.recovery === "isolated") return "Recovery needs attention";
  if (r.recovery === "starting") return "Checking resumed transfer";
  if (r.recovery === "pending") {
    return {
      vpn: "Waiting for VPN",
      storage: "Waiting for storage",
      admissions: "Waiting for admissions to reopen",
    }[r.recoveryBlock] || "Waiting to recover";
  }
  if (r.deferred) return "Deferred";
  if (r.live && transferProblems.includes(r.catalogState)) {
    return label(r.catalogState);
  }
  if (awaitingLibrary(r)) return "Downloaded · waiting for library";
  if (
    r.state === "downloading" && r.health?.decision === "stall" && (r.bytes > 0 || r.progress > 0)
  ) return "Stalled with partial data";
  if (
    r.state === "downloading" && r.health?.decision &&
    ["stall", "metadata", "metadata-timeout", "idle", "progress"].includes(r.health.decision)
  ) return label(r.health.decision);
  if (!r.live && ["seeding", "downloading"].includes(r.state)) return "Awaiting downloader update";
  return label(r.state);
}
function nextStep(r) {
  if (r.deferred) return r.eligibleAt ? "Eligible " + when(r.eligibleAt) : "Eligible next week";
  if (r.archived) return "The catalog retains this title’s delivery record.";
  if (r.review) return r.reason || "Compare the provider records below.";
  if (onDisk(r)) return "The library received this title.";
  if (awaitingLibrary(r)) {
    return "Hoardarr will verify and add the file automatically.";
  }
  if (r.state === "wanted") {
    if (!r.search) return "No search recorded.";
    const at = r.search.nextSearchAt;
    return at
      ? (new Date(at).getTime() < Date.now() ? "Eligible since " : "Next eligible search ") +
        when(at)
      : "Waiting for an eligible release.";
  }
  if (r.releaseSwitch && !["cancelled", "committed"].includes(r.releaseSwitch.phase)) {
    return "Resume the saved release change.";
  }
  if (r.health?.decision === "stall") {
    if (!r.health.alternateSearch) return "Keep the partial download and wait for peers.";
    return r.search?.nextSearchAt && r.search.outcome !== "selected"
      ? "Eligible for another release search " + when(r.search.nextSearchAt) + "."
      : "Check for an alternate at the next acquisition run.";
  }
  if (r.health?.decision === "metadata-timeout" && r.health.alternateSearch) {
    return "Search for a replacement, then park the empty release on a successful search.";
  }
  if (["metadata", "metadata-timeout"].includes(r.health?.decision)) {
    return "Waiting for peers to supply the release metadata.";
  }
  if (r.recovery === "isolated") return "Review the transfer before attempting a manual resume.";
  if (r.recovery) return "Hoardarr will check this transfer during automatic recovery.";
  if (r.state === "queued") return "Waiting for an available downloader slot.";
  if (r.state === "paused") return "Inspect the downloader before resuming.";
  return r.live
    ? "The downloader is monitoring this transfer."
    : "The next pipeline run will reconcile this title.";
}
function row(
  r,
  {
    rowClass = "",
    title = pretty(r),
    sub,
    symbol,
    kind = "receive",
    action = "item",
    id = r.id,
    metric,
    key = action + ":" + id,
    progress,
  } = {},
) {
  const chosen = state().id === String(id);
  return btn(action, [
    glyph(symbol || "◇", kind),
    tag(
      "span",
      "rowtext",
      tag("b", "", title),
      sub && el("small", {}, sub),
      progress != null &&
        el("progress", {
          class: "meter",
          max: 100,
          value: progress,
          "aria-label": "Download progress",
        }),
    ),
    metric && tag("span", "metric", metric),
    tag("span", "arrow", "›"),
  ], {
    class: ("row " + rowClass).trim(),
    "data-id": id,
    "data-key": key,
    "aria-pressed": String(chosen),
  });
}
const transferStage = (r) => awaitingLibrary(r) ? "finishing" : r.seed ? "seeding" : r.state;
function transferRow(r) {
  const s = stages[transferStage(r)];
  const moving = r.state === "downloading" && r.speed > 0 && !offline && !snapshot.live.stale;
  return row(r, {
    rowClass: "transfer-row " + (s?.[2] || "") + (moving ? " moving" : ""),
    symbol: s?.[1],
    kind: (s?.[2] || "") + (moving ? " receiving" : ""),
    sub: [
      context(r) || r.year,
      condition(r),
      r.seed && onDisk(r) && (r.state === "paused" ? "Seeding paused" : "Seeding"),
      moving && bytes(r.speed) + "/s",
      moving && r.eta > 0 && duration(r.eta) + " left",
      r.health?.lastProgressAt && "Last growth " + when(r.health.lastProgressAt),
      (r.health || awaitingLibrary(r)) && nextStep(r),
      r.rank && "Queue #" + r.rank,
    ].filter(Boolean).join(
      " · ",
    ),
    metric: r.progress != null ? Math.round(r.progress) + "%" : null,
    progress: r.state === "downloading" ? r.progress : null,
  });
}
function titlebar(title, n) {
  return tag("div", "view-title", tag("h2", "", title), tag("small", "", n));
}
function nav(s) {
  draw(
    "views",
    Object.entries(views).filter(([id]) =>
      ["home", "library", "transfers", "briefs", "stats", "activity"].includes(id)
    ).map((
      [id, name],
    ) =>
      btn("view", [
        name,
        id === "attention" && Boolean(snapshot?.catalog.observed) &&
        tag("span", "count", String(attentionCount())),
        id === "activity" && snapshot?.operation?.status === "Running" &&
        tag("span", "count", "Live"),
      ], { "data-id": id, "data-key": id, "aria-current": s.view === id ? "page" : null })
    ),
    btn("commands", ["Commands", tag("kbd", "", "Ctrl K")], {
      class: "commands-key",
      "aria-haspopup": "dialog",
    }),
  );
}
function transfers(s) {
  const recovering = incoming.filter((r) => ["pending", "starting"].includes(r.recovery));
  const isolated = incoming.filter((r) => r.recovery === "isolated").length;
  const recoverySummary = [
    recovering.length &&
    (recovering.some((r) => r.recoveryBlock === "vpn")
      ? "Waiting for VPN"
      : recovering.some((r) => r.recoveryBlock === "storage")
      ? "Waiting for storage"
      : recovering.some((r) => r.recoveryBlock === "admissions")
      ? "Waiting for admissions to reopen"
      : "Recovering " + recovering.length),
    isolated &&
    isolated + (isolated === 1 ? " transfer needs attention" : " transfers need attention"),
  ].filter(Boolean).join(" · ");
  const active = [...incoming, ...rows.filter((r) => !r.live && awaitingLibrary(r))];
  const filtered = active.filter((r) => s.stage === "all" || transferStage(r) === s.stage).sort((
    a,
    b,
  ) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.title.localeCompare(b.title));
  draw(
    "tools",
    titlebar("Transfers", recoverySummary),
    tag(
      "div",
      "chips",
      Object.entries(stages).map(([id, [name]]) => {
        const count = id === "all"
          ? active.length
          : active.filter((r) => transferStage(r) === id).length;
        return btn("stage", [name, snapshot.live.observed && tag("span", "count", String(count))], {
          "data-id": id,
          "data-key": "transfer-stage-" + id,
          "aria-pressed": String(s.stage === id),
        });
      }),
    ),
  );
  draw(
    "results",
    field(
      stages[s.stage][0],
      filtered.length ? filtered.map(transferRow) : empty(
        snapshot.live.observed
          ? s.stage === "all" ? "No active transfers." : "No transfers in this stage."
          : "Waiting for the downloader.",
      ),
    ),
    tag(
      "div",
      "shelf",
      btn("wanted", "Browse wanted titles", { class: "small" }),
      btn("deliveries", "Recent deliveries", { class: "small" }),
    ),
  );
}
const isWanted = (r) =>
  !r.archived &&
  !["ignored", "seeding", "seed-stopped", "transfer-ready", "cleanup-pending", "transferred"]
    .includes(r.state);
function matchesStatus(r, f) {
  return f === "all" || (f === "wanted" && isWanted(r)) ||
    (f === "available" && onDisk(r)) || (f === "archived" && r.archived);
}
const opts = (values, value) =>
  values.map(([id, name]) => el("option", { value: id, selected: id === value }, name));
function library(s) {
  const q = s.q.trim().toLowerCase();
  const items = [];
  for (const group of [...series.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    if (s.kind === "movies") break;
    const eps = group.episodes.filter((r) => matchesStatus(r, s.filter));
    const match = group.name.toLowerCase().includes(q);
    const matches = eps.filter((r) => (context(r) + " " + pretty(r)).toLowerCase().includes(q));
    if (s.kind === "shows" && !match) {
      if (matches.length) {
        items.push([group, {
          title: group.name,
          sub: matches.map((r) => [code(r), pretty(r)].join(" ")).join(" · "),
        }]);
      }
    } else if (!match || s.kind === "episodes") {
      for (const r of matches) {
        items.push([r, { sub: context(r) }]);
      }
    } else if (eps.length || s.filter === "all") {
      items.push(
        [group, {
          sub: eps.length + " episodes · " + group.episodes.filter(isWanted).length + " remaining",
          title: group.name,
        }],
      );
    }
  }
  if (s.kind === "movies" || s.kind === "all") {
    for (
      const r of snapshot.catalog.rows.filter((r) =>
        !r.review && !isEpisode(r) && matchesStatus(r, s.filter) &&
        r.title?.toLowerCase().includes(q)
      ).sort((a, b) => a.title.localeCompare(b.title))
    ) {
      items.push([r, {
        sub: r.year ? String(r.year) : "",
      }]);
    }
  }
  const titleOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const ordered = items.map(([r, options]) => {
    const type = r.episodes ? "Series" : isEpisode(r) ? "Episode" : "Movie";
    const members = r.episodes ? r.episodes.filter((e) => matchesStatus(e, s.filter)) : [r];
    const release = Math.max(
      -Infinity,
      ...members.map((e) => Date.parse(e.airDate || (e.year ? e.year + "-01-01" : ""))).filter(
        Number.isFinite,
      ),
    );
    const delivery = Math.max(
      -Infinity,
      ...members.map((e) => Date.parse(e.delivered || "")).filter(Number.isFinite),
    );
    const name = options.title || pretty(r);
    return {
      r,
      type,
      detail: options.sub,
      name,
      release,
      delivery,
    };
  }).sort((a, b) => {
    const title = titleOrder.compare(a.name, b.name) ||
      titleOrder.compare(String(a.r.id), String(b.r.id));
    if (s.sort === "title-desc") return -title;
    if (s.sort === "release") return b.release - a.release || title;
    if (s.sort === "delivered") return b.delivery - a.delivery || title;
    return title;
  });
  const pages = Math.max(1, Math.ceil(ordered.length / 75));
  const page = Math.min(s.page, pages);
  draw(
    "tools",
    titlebar("Library", items.length + " results"),
    tag(
      "div",
      "filters",
      el("input", {
        type: "search",
        id: "filter",
        placeholder: "Find a title or S02E13",
        value: s.q,
        "aria-label": "Search titles and episode numbers",
      }),
      el(
        "select",
        { id: "kind", "aria-label": "Media type" },
        opts([["all", "All media"], ["shows", "Shows"], ["movies", "Movies"], [
          "episodes",
          "Episodes",
        ]], s.kind),
      ),
      el(
        "label",
        { class: "sort-control" },
        "Sort by",
        el(
          "select",
          { id: "sort" },
          opts([
            ["title", "Title A–Z"],
            ["title-desc", "Title Z–A"],
            ["release", "Newest release"],
            ["delivered", "Recently delivered"],
          ], s.sort),
        ),
      ),
    ),
    tag(
      "div",
      "chips",
      Object.entries({
        all: "All titles",
        wanted: "Waiting for a matching release",
        available: "Available locally",
        archived: "Archived",
      }).map(([id, n]) =>
        btn("filter", n, { "data-id": id, "aria-pressed": String(s.filter === id) })
      ),
    ),
  );
  draw(
    "results",
    pages > 1 &&
      el(
        "nav",
        { "aria-label": "Library pages" },
        btn("page", "Previous", { class: "small", disabled: page === 1, "data-id": page - 1 }),
        tag("span", "", " Page " + page + " of " + pages + " "),
        btn("page", "Next", { class: "small", disabled: page === pages, "data-id": page + 1 }),
      ),
    items.length
      ? tag(
        "ul",
        "library-list",
        ordered.slice((page - 1) * 75, page * 75).map(({ r, type, name, detail }) =>
          el(
            "li",
            { "data-key": r.id },
            btn("item", [
              tag(
                "span",
                "library-kind",
                jacket(el, r, "catalog-thumb"),
                tag("small", "", type),
              ),
              tag("span", "rowtext", tag("b", "", name), detail && tag("small", "", detail)),
              r.episodes ? null : tag("small", "library-condition", condition(r)),
              tag("span", "arrow", "›"),
            ], {
              class: "library-entry " + type.toLowerCase(),
              "data-id": r.id,
              "data-key": "item:" + r.id,
              "aria-pressed": String(s.id === r.id),
            }),
          )
        ),
      )
      : field(
        "Library",
        empty(
          snapshot.catalog.observed ? "No titles match these filters." : "Waiting for the catalog.",
        ),
        btn("clear", "Clear filters", { class: "small" }),
      ),
  );
}
const attentionGuides = {
  "Needs your decision": "Compare the episode or title records and choose how to proceed.",
  "Transfer problems": "Open the transfer to inspect its current state.",
  "Provider problems": "Hoardarr checks these sources automatically.",
};
function attentionCount() {
  return review.length + (snapshot?.catalog.incidents?.length ?? 0);
}
let inboxRows = [], inboxError = "", inboxPending = false, lastInbox = 0, requestReading;
let sending = null, sendError = "", liveReading = null;
document.addEventListener("error", (event) => {
  if (event.target.matches?.('img[src^="/api/artwork/"]')) {
    event.target.setAttribute("data-artwork-failed", "");
  }
}, true);
async function libraryCall(op, input = {}) {
  const response = await fetch("/api/library", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: 1, op, input }),
    signal: AbortSignal.timeout(90000),
  });
  if (!response.ok) {
    throw Error(
      response.status === 403
        ? "This address denied the message. Check the dashboard proxy’s library route."
        : "Receipt pending. Retry this message to check it.",
    );
  }
  return await response.json();
}
const briefs = briefShelf({
  el,
  draw,
  call: libraryCall,
  online: () => !offline && !document.hidden,
  selected: () => params().get("brief"),
  select: (id) => navigate({ brief: id, request: null }),
  tracked: () => params().get("request"),
  track: (brief, request) => {
    const previous = params().get("request");
    navigate({ brief, request });
    if (request) $("brief-request-heading")?.focus();
    else if (previous) {
      document.querySelector('[data-request="' + CSS.escape(previous) + '"]')?.focus();
    }
  },
  titleFor: (key) => catalogByKey.get(key),
  terminal: (id) => {
    navigate({ view: "home", subject: "brief:" + id }, { reset: true });
    commands();
  },
  openTitle: (key, verified) => {
    const title = catalogByKey.get(key);
    if (title) {
      navigate({ view: "library", item: title.id, receipt: verified ? title.delivered : null }, {
        reset: true,
      });
    }
  },
});
let arrivalsReading, arrivalsPending, arrivalsChecked = 0, displayedArrivals = [];
const files = new Map();
async function readArrivals(force = false) {
  if (arrivalsPending || (!force && Date.now() - arrivalsChecked < 30000)) return;
  arrivalsPending = true;
  try {
    arrivalsReading = await libraryCall("arrivals.get");
    arrivalsChecked = Date.now();
    arrivalShelf();
  } catch {
    /* Keep the previous reading. */
  } finally {
    arrivalsPending = false;
  }
}
function arrivalShelf() {
  const panel = $("arrivals-panel");
  if (state().view !== "home" || state().id || !canOperate() || !arrivalsReading) {
    panel.hidden = true;
    return;
  }
  const known = new Set(arrivalsReading.seen);
  displayedArrivals = delivered.filter((entry) =>
    !entry.removedAt &&
    entry.at > (arrivalsReading.through || "") && !known.has(entry.id)
  ).slice(0, 4);
  panel.hidden = !displayedArrivals.length;
  if (panel.hidden) return;
  draw(
    "arrivals-panel",
    field(
      "New arrivals",
      displayedArrivals.map(({ item, at, id }) =>
        row(item, {
          action: "arrival-open",
          key: "arrival:" + id,
          id,
          symbol: "✓",
          kind: "done",
          sub: "Verified " + when(at),
        })
      ),
      btn("arrivals-seen", "Mark all seen", { class: "small" }),
    ),
  );
}
async function acknowledge(arrivals, batch) {
  try {
    arrivalsReading = await libraryCall("arrivals.ack", {
      receipts: arrivals.map((a) => ({ subject: a.item.key, verifiedAt: a.at })),
      batch,
    });
    arrivalShelf();
  } catch {
    $("announce").textContent = "Could not acknowledge the delivery.";
  }
}
function fileHistory(r) {
  if (!r.deliveries?.length || !canOperate()) return null;
  const at = params().get("receipt");
  const key = [r.key, at, r.delivered, r.removedAt].join("|");
  if (!files.has(key)) {
    if (files.size > 100) files.clear();
    files.set(key, null);
    void libraryCall("files.get", { subject: r.key, verifiedAt: at || undefined }).then((value) => {
      files.set(key, value);
      if (state().id === r.id) render();
    }).catch(() => {
      files.set(key, false);
      if (state().id === r.id) render();
    });
  }
  const reading = files.get(key);
  return field(
    "Verified files",
    reading === null ? el("p", {}, "Reading the delivery receipt…") : null,
    reading === false
      ? btn("file-retry", "Retry file record", { "data-id": key, class: "small" })
      : null,
    reading?.length === 0 ? el("p", {}, "This delivery predates retained file manifests.") : null,
    Array.isArray(reading) && reading.map((record) => {
      const event = r.deliveries.find((d) => d.at === record.verifiedAt);
      return el(
        "details",
        {
          open: !!at || record.verifiedAt === r.delivered,
          "data-key": "files-" + record.verifiedAt,
        },
        el("summary", {}, when(record.verifiedAt) + (event?.removedAt ? " · Copy archived" : "")),
        record.dir && el("p", {}, record.dir),
        el(
          "ul",
          {},
          record.files.map((file) =>
            el(
              "li",
              {},
              el("strong", {}, file.path),
              " · " + bytes(file.bytes),
              el("code", { class: "file-digest" }, file.sha256),
            )
          ),
        ),
      );
    }),
  );
}
const preceding = (m) => m?.parent || m?.previous;
function conversationFor(id, rows = inboxRows) {
  const chain = [], seen = new Set();
  let m = rows.find((r) => r.id === id);
  while (m && !seen.has(m.id)) {
    seen.add(m.id);
    chain.unshift(m);
    m = rows.find((r) => r.id === preceding(m));
  }
  return chain;
}
async function readInbox() {
  if (inboxPending || !canOperate()) return;
  lastInbox = Date.now();
  inboxPending = true;
  const selected = params().get("message");
  try {
    const rows = await libraryCall("messages.list");
    let cursor = selected;
    for (let depth = 0; cursor && depth < 50; depth++) {
      let m = rows.find((r) => r.id === cursor);
      if (!m) {
        m = await libraryCall("messages.get", { id: cursor });
        rows.push(m);
      }
      cursor = preceding(m);
    }
    const m = rows.find((r) => r.id === selected);
    if (params().get("message") !== selected) return;
    inboxRows = rows;
    inboxError = "";
    if (m?.requestId) {
      requestReading = (await libraryCall("requests.get", { id: m.requestId }))?.requests?.[0];
    }
  } catch {
    inboxError = "Reconnecting to your inbox…";
  } finally {
    inboxPending = false;
    if (state().view === "home") render();
  }
}
const inboxState = {
  saved: "Waiting for the agent",
  proposed: "Filing the request",
  accepted: "Request accepted",
  question: "Needs your answer",
  answered: "Answered",
};
function chatBubble(who, body, key, pending = false) {
  return el(
    "div",
    { class: "chat-turn " + (who === "You" ? "user-turn" : "agent-turn"), "data-key": key },
    tag("small", "speaker", who),
    tag(
      "div",
      "bubble",
      pending && el("span", { class: "typing-dot", "aria-hidden": "true" }),
      body,
    ),
  );
}
function agentText(m) {
  if (m.reply?.text) return m.reply.text;
  if (m.requestId) {
    return requestReading?.id === m.requestId
      ? "Request accepted · " + requestReading.status
      : "Request accepted";
  }
  if (m.retryAt && Date.parse(m.retryAt) > Date.now()) {
    return "Retrying at " + new Date(m.retryAt).toLocaleTimeString();
  }
  if (liveReading?.id === m.id) return liveReading.text || liveReading.phase;
  return m.working ? "Reading your message" : inboxState[m.state];
}
const displayedThread = new WeakMap();
function syncThread() {
  const log = $("chat-log");
  if (!log) return;
  const id = params().get("message");
  const chain = conversationFor(id);
  const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 45 ||
    displayedThread.get(log) !== (chain[0]?.id || "");
  patch(
    log,
    chain.flatMap((m) => [
      chatBubble("You", m.text, m.id + "-user"),
      chatBubble("Library agent", agentText(m), m.id + "-agent", !m.reply && !m.requestId),
    ]).concat(
      sending
        ? [
          chatBubble("You", sending.text, "outgoing"),
          chatBubble("Library agent", "Sending…", "outgoing-state", true),
        ]
        : [],
    ),
  );
  displayedThread.set(log, chain[0]?.id || "");
  if (follow) log.scrollTop = log.scrollHeight;
}
let conversationStream, streamedId;
function watchConversation() {
  const selected = params().get("message");
  const m = inboxRows.find((r) => r.id === selected);
  const id = !document.hidden && state().view === "home" && canOperate() &&
      !m?.reply && !m?.requestId
    ? selected
    : null;
  if (id === streamedId) return;
  conversationStream?.close();
  streamedId = id;
  liveReading = null;
  if (!id) return;
  const source = new EventSource("/api/library/live/" + encodeURIComponent(id) + "/stream");
  conversationStream = source;
  source.onmessage = ({ data }) => {
    if (source !== conversationStream || streamedId !== id) return;
    const event = JSON.parse(data);
    if (event.id !== id) return;
    if (event.done) {
      void readInbox();
      return;
    }
    liveReading = event;
    syncThread();
  };
}
document.addEventListener("visibilitychange", watchConversation);
setInterval(() => {
  if (document.hidden || state().view !== "home" || !canOperate()) return;
  if (Date.now() - lastInbox > (streamedId ? 4000 : 12000)) void readInbox();
}, 2000);
function home() {
  const selected = params().get("message"), subject = chatSubject(selected);
  const current = inboxRows.find((m) => m.id === selected);
  const decisions = review.filter((r) => issue(r) === "Needs your decision");
  if (canOperate() && Date.now() - lastInbox > 12000 && !inboxPending) void readInbox();
  draw("tools");
  const chat = el(
    "section",
    { class: "panel chat-panel", "data-key": "chat" },
    tag(
      "div",
      "panel-head",
      tag(
        "h2",
        "terminal-heading",
        el("span", { class: "terminal-mark", "aria-hidden": "true" }, "›_"),
        "Terminal",
      ),
      selected && btn("new-chat", "New chat", { class: "small" }),
    ),
    subject &&
      tag(
        "p",
        "",
        byId.get(subject)?.title ?? catalogByKey.get(subject)?.title ??
          [...series.values()].find((g) => g.key === subject)?.name ?? "Selected library item",
      ),
    !selected && !sending &&
      tag(
        "p",
        "chat-intro",
        subject ? "What would you like to change?" : "What belongs on your shelf?",
      ),
    el("div", {
      id: "chat-log",
      class: "chat-log",
      role: "log",
      "aria-label": "Conversation",
      "aria-live": "off",
    }),
    current?.reply?.stats && btn("open-stats-answer", "View chart ↗", {
      "data-range": current.reply.stats.range,
      "data-metric": current.reply.stats.metric,
      class: "small",
    }),
    current?.reply?.removal && btn("saved-removal", "Review file removal…", { class: "small" }),
    current?.state === "question" &&
      current.reply?.choices?.map((c) => btn("inbox-choice", c, { "data-id": c, class: "small" })),
    requestReading?.id === current?.requestId && requestReading &&
      requestReading.items?.slice(0, 20).map((i) => catalogByKey.get(i.key)).filter(Boolean).map(
        (r) => row(r, { sub: condition(r) }),
      ),
    el(
      "form",
      { id: "library-form", "data-key": "compose-" + (selected || "home") + (subject || "") },
      el("textarea", {
        id: "library-text",
        name: "text",
        "aria-label": "Message your library agent",
        placeholder: current ? "Reply to the agent…" : "Message your library agent…",
        maxlength: 4000,
        required: true,
        rows: 2,
      }, draftText(selected, subject)),
      el("button", { type: "submit", class: "primary", disabled: !!sending }, "Send"),
      el("output", { id: "send-result", role: "status" }, sendError || inboxError),
    ),
    !selected &&
      tag(
        "div",
        "prompt-examples",
        ["What arrived?", "How many transfers finished in the last hour?"].map((q) =>
          btn("suggest-command", q.startsWith("How") ? "Last hour’s stats" : q, { "data-id": q })
        ),
      ),
  );
  const children = new Set(inboxRows.map(preceding).filter(Boolean));
  const recent = inboxRows.filter((m) => !children.has(m.id)).slice(0, 12);
  const inProgress = rows.filter((r) =>
    r.key && !r.archived && !r.review && !onDisk(r) &&
    (awaitingLibrary(r) || ["downloading", "queued"].includes(r.state))
  ).sort((a, b) => Number(awaitingLibrary(b)) - Number(awaitingLibrary(a)));
  const work = inProgress.length > 0 && field(
    "In progress",
    inProgress.slice(0, 3).map(transferRow),
    btn("view", "View transfers", { "data-id": "transfers", class: "text-link" }),
  );
  frontShelf({
    el,
    tag,
    btn,
    draw,
    groups: series,
    catalog: rows,
    delivered,
    selected: state().feature,
    episode: state().episode,
    season: state().season,
    owner: canOperate(),
    actions: actions.controls,
    work,
  });
  if (state().id) return;
  arrivalShelf();
  if (canOperate()) void readArrivals();
  draw(
    "inspector",
    canOperate() && chat,
    deliveryTimeline(3),
    recent.length > 0 && field(
      "Recent conversations",
      recent.map((m) =>
        btn("inbox-open", [
          conversationFor(m.id)[0]?.text ?? m.text,
          tag("small", "", inboxState[m.state]),
        ], { "data-id": m.id, class: "library-message", "aria-pressed": String(m.id === selected) })
      ),
    ),
    decisions.length > 0 && field(
      "Questions about your library",
      decisions.slice(0, 5).map((r) => row(r, { sub: r.reason || nextStep(r) })),
    ),
  );
  syncThread();
}
function chatSubject(selected) {
  return params().get("subject") || conversationFor(selected).findLast((m) => m.subject)?.subject;
}
function draftKey(selected, subject) {
  return "nightshift.compose." + (selected || "") + "/" + (subject || "");
}
function draftText(selected, subject) {
  try {
    return sessionStorage.getItem(draftKey(selected, subject)) || "";
  } catch {
    return "";
  }
}
document.addEventListener("input", ({ target }) => {
  if (target.id !== "library-text") return;
  const selected = params().get("message");
  try {
    sessionStorage.setItem(draftKey(selected, chatSubject(selected)), target.value);
  } catch { /* The live textarea keeps the draft when storage is unavailable. */ }
});
document.addEventListener("keydown", (event) => {
  if (
    event.target.id === "library-text" && event.key === "Enter" && !event.shiftKey &&
    !event.isComposing
  ) {
    event.preventDefault();
    event.target.form.requestSubmit();
  }
});
document.addEventListener("submit", async (event) => {
  if (event.target.id === "history-search") {
    event.preventDefault();
    navigate({ view: "reference", ref: "history", q: event.target.elements.q.value.trim() }, {
      reset: true,
    });
    return;
  }
  if (event.target.id !== "library-form") return;
  event.preventDefault();
  const input = $("library-text"), text = input.value.trim();
  if (!text || !canOperate() || sending) return;
  const selected = params().get("message"), current = inboxRows.find((m) => m.id === selected);
  const subject = chatSubject(selected);
  const payload = {
    text,
    ...(current?.actor === "board"
      ? current.state === "question" ? { parent: current.id } : { previous: current.id }
      : {}),
    ...(subject ? { subject } : {}),
  };
  const signature = JSON.stringify(payload),
    draft = JSON.parse(sessionStorage.getItem("library-draft") || "null");
  const key = draft?.signature === signature ? draft.key : crypto.randomUUID();
  sessionStorage.setItem("library-draft", JSON.stringify({ key, signature }));
  sendError = "";
  sending = payload;
  render();
  try {
    const result = await libraryCall("messages.put", { key, ...payload });
    inboxRows = [result, ...inboxRows.filter((m) => m.id !== result.id)];
    sessionStorage.removeItem("library-draft");
    sending = null;
    sessionStorage.removeItem(draftKey(selected, subject));
    if (
      state().view === "home" && params().get("message") === selected &&
      chatSubject(selected) === subject
    ) {
      input.value = "";
      navigate({ view: "home", message: result.id, subject });
      $("library-text")?.focus({ preventScroll: true });
    }
    lastInbox = Date.now();
  } catch (error) {
    sendError = error.message;
  } finally {
    sending = null;
    if (state().view === "home") render();
  }
});
function attention() {
  draw("tools", titlebar("Attention", attentionCount() + " issues"));
  draw(
    "results",
    Object.keys(attentionGuides).map(
      (group) => {
        const list = review.filter((r) => issue(r) === group);
        const incidents = group === "Provider problems" ? snapshot.catalog.incidents ?? [] : [];
        return (list.length || incidents.length) && tag(
          "section",
          "panel",
          tag(
            "div",
            "attention-heading",
            tag("h2", "", group),
            tag("p", "", attentionGuides[group]),
          ),
          incidents.map((incident) =>
            tag(
              "details",
              "search-group",
              tag(
                "summary",
                "",
                incident.source + " · " + incident.affected.length + " affected titles",
              ),
              facts([
                [
                  "Last successful check",
                  when(incident.lastSuccess) || "No successful check recorded",
                ],
                ["Last observed", when(incident.observedAt)],
                ["Next eligible probe", when(incident.nextProbeAt) || "Next eligible search"],
              ]),
              incident.affected.map((key) => {
                const item = catalogByKey.get(key);
                return item
                  ? row(item, { sub: context(item) || condition(item) })
                  : tag("p", "", key);
              }),
            )
          ),
          list.map((r) => row(r, { sub: r.reason || condition(r), symbol: "!", kind: "alert" })),
        );
      },
    ),
    !attentionCount() &&
      field(
        "Review queue",
        empty(
          snapshot.catalog.observed ? "The review queue is clear." : "Waiting for the catalog.",
        ),
      ),
  );
}
function canOperate() {
  return snapshot?.capabilities?.operate === true &&
    !offline;
}
function operationName(run) {
  return modes[run.mode]?.[0] ??
    ({
      resolve: "Item resolution",
      replace: "Release replacement",
      confirm: "Series review",
    }[run.mode] || "Operation");
}
function operationSubject(run) {
  const r = catalogByKey.get(run.subject) || byId.get(run.subject) ||
    (run.subject && rows.find((r) => r.requestIds?.includes(run.subject)));
  return r ? [context(r), pretty(r)].filter(Boolean).join(" · ") : run.subjectLabel || run.subject;
}
function activity(s) {
  const tabs = [["deliveries", "Deliveries"], ["operations", "Operations"], [
    "feed",
    "Service feed",
  ]];
  draw(
    "tools",
    titlebar("Activity", ""),
    tag(
      "div",
      "chips",
      tabs.map(([id, name]) =>
        btn("activity-section", name, { "data-id": id, "aria-pressed": String(s.section === id) })
      ),
    ),
  );
  if (s.section !== "operations") {
    draw("results", s.section === "feed" ? globalFeed(true) : deliveryTimeline());
    return;
  }
  const op = snapshot.operation || {}, running = op.status === "Running";
  const plan = snapshot.preview;
  const controls = tag(
    "div",
    "ops",
    el(
      "select",
      { id: "mode", "aria-label": "Operation" },
      opts(Object.entries(modes).map(([k, v]) => [k, v[0]]), mode),
    ),
    tag("p", "", modes[mode][1]),
    btn("execute", running ? "Operation running" : modes[mode][0], {
      class: "primary",
      disabled: !canOperate() || running || busy,
    }),
    !canOperate() && tag(
      "p",
      "notice",
      offline
        ? "Reconnect to start an operation."
        : "Commands are unavailable on this address. Open the configured private dashboard.",
    ),
    el("output", { role: "status" }, message),
  );
  draw(
    "results",
    field("Operations", controls),
    plan &&
      field(
        "Last successful preview",
        tag("p", "", when(plan.observed)),
        [["Acquisitions", plan.acquisitions], ["Deliveries", plan.deliveries]].map(([name, ls]) =>
          el(
            "details",
            { "data-key": "plan" + name },
            el("summary", {}, name + " · " + ls.length),
            ls.length ? el("ul", {}, ls.map((t) => el("li", {}, t))) : empty("None planned."),
          )
        ),
      ),
    field(
      "Operation history",
      (snapshot.history || []).length
        ? snapshot.history.map((h) =>
          row(h, {
            action: "run-detail",
            title: [operationName(h), operationSubject(h)].filter(Boolean).join(" · "),
            sub: [when(h.started), ...h.status.split(" · ").slice(1)].join(" · "),
            metric: h.status.split(" · ")[0],
            symbol: "◷",
          })
        )
        : empty("No board operations recorded yet."),
    ),
  );
}
const feeds = new Map(), pendingFeeds = new Map();
let feedFilter = "all", feedPaused = false;
function loadFeed(key, query) {
  if (pendingFeeds.has(key) || document.hidden || (key === "global" && feedPaused)) return;
  const last = feeds.get(key);
  if (last && Date.now() - last.checked < 6500) return;
  const request = fetch("/api/feed" + query, { signal: AbortSignal.timeout(45000) }).then(
    async (res) => {
      if (!res.ok) throw Error();
      const data = await res.json();
      feeds.set(key, { ...data, checked: Date.now() });
    },
  ).catch(() =>
    feeds.set(key, {
      entries: last?.entries ?? [],
      observed: last?.observed,
      stale: true,
      checked: Date.now(),
    })
  ).finally(() => {
    pendingFeeds.delete(key);
    if (feeds.size > 64) {
      const old = [...feeds.keys()].find((k) => k !== "global" && k !== key);
      if (old) feeds.delete(old);
    }
    if (snapshot) render();
  });
  pendingFeeds.set(key, request);
}
function feedRow(e, openRun = true, journey = false) {
  const title = e.item && rows.find((r) => r.key === e.item);
  const name = title && !journey ? pretty(title) : "";
  const attrs = { class: "event", "data-key": "event-" + e.id };
  const contents = [
    el(
      "time",
      { datetime: e.at, title: when(e.at) },
      e.at
        ? new Date(e.at).toLocaleTimeString(undefined, {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
        : "—",
    ),
    tag(
      "span",
      "event-body",
      tag("small", "", e.source + (name ? " · " + name : "")),
      tag("b", "", e.label),
      e.detail && tag("small", "", e.detail),
    ),
  ];
  return e.run && openRun
    ? btn("feed-run", contents, { ...attrs, "data-id": e.run, "data-kind": e.kind ?? "workflow" })
    : el("div", attrs, contents);
}
const serviceMessages = new Map();
let source, streaming = false, repaint;
function watchSwamp() {
  if (document.hidden || feedPaused) {
    source?.close();
    source = null;
    streaming = false;
    return;
  }
  if (source) return;
  source = new EventSource("/api/feed/stream");
  source.addEventListener("entries", (e) => {
    for (const entry of JSON.parse(e.data)) serviceMessages.set(entry.id, entry);
    while (serviceMessages.size > 240) serviceMessages.delete(serviceMessages.keys().next().value);
    clearTimeout(repaint);
    repaint = setTimeout(() => {
      if (snapshot && !feedPaused) render();
    }, 80);
  });
  source.addEventListener("status", (e) => {
    const next = JSON.parse(e.data).connected;
    if (streaming !== next) {
      streaming = next;
      if (snapshot) render();
    }
  });
  source.onerror = () => {
    if (streaming) {
      streaming = false;
      if (snapshot) render();
    }
  };
}
document.addEventListener("visibilitychange", watchSwamp);
window.addEventListener("pagehide", () => {
  source?.close();
  source = null;
});
window.addEventListener("pageshow", watchSwamp);
function globalFeed(full = false) {
  loadFeed("global", "");
  const data = feeds.get("global"),
    entries = [...serviceMessages.values(), ...(data?.entries ?? [])].sort((a, b) =>
      b.at.localeCompare(a.at)
    );
  const filtered = full && feedFilter !== "all"
    ? entries.filter((e) => e.source === feedFilter)
    : entries;
  return el(
    "section",
    { class: "panel feed", "data-key": full ? "full-feed" : "rail-feed" },
    tag(
      "div",
      "panel-head",
      tag("h2", "", "Swamp feed"),
      el(
        "small",
        { class: "feed-light" },
        feedPaused
          ? "Feed paused · downloader still updates"
          : data?.stale
          ? "Reconnecting"
          : streaming
          ? "Live"
          : data?.observed
          ? "History · connecting to logs"
          : "Connecting",
      ),
    ),
    full && tag(
      "div",
      "chips",
      ["all", "Workflow", "Behavior", "Step", "Log"].map((id) =>
        btn("feed-filter", id === "all" ? "All" : id, {
          "data-id": id,
          "aria-pressed": String(id === feedFilter),
        })
      ),
    ),
    tag(
      "div",
      "feed-list",
      filtered.length ? filtered.slice(0, full ? 80 : 5).map((e) => feedRow(e)) : empty(
        data?.stale
          ? "Swamp history unavailable. Reconnecting…"
          : data
          ? "No recorded events in this filter."
          : "Reading Swamp history…",
      ),
    ),
    tag(
      "div",
      "shelf",
      btn("feed-pause", feedPaused ? "Resume feed" : "Pause feed", { class: "small" }),
      !full && btn("all-events", "All activity", { class: "small" }),
    ),
  );
}
const readingMeaning = {
  baseline:
    "Hoardarr can compare the next byte count with this reading. A restart or a long gap starts a new comparison.",
  idle: "Two comparable readings had the same downloaded-byte count.",
  progress: "The downloader reported more bytes than at its previous check.",
  metadata: "The downloader is asking peers for the release’s file information.",
  "metadata-timeout": "Release information was still missing after the configured grace period.",
  stall: "The byte count stayed unchanged throughout the configured stall period.",
  uncertain: "The available byte counts could not be compared reliably.",
  inactive: "The transfer was inactive or its network connection was unavailable.",
};
let oldestFirst = false;
try {
  oldestFirst = localStorage.getItem("hoardarr.timeline.order") === "oldest";
} catch { /* private storage */ }
const localDay = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });
function itemTimeline(r) {
  const data = r.key ? feeds.get(r.key) : null;
  if (r.key) loadFeed(r.key, "?item=" + encodeURIComponent(r.key));
  const entries = (data?.entries ?? []).map((e) => ({
    ...e,
    label: e.source === "Catalog" ? label(e.label.replaceAll(" ", "-")) : e.label,
  }));
  function add(at, source, text, detail) {
    if (at && Number.isFinite(new Date(at).getTime())) {
      entries.push({
        id: source + at + text,
        at: new Date(at).toISOString(),
        source,
        label: text,
        detail,
      });
    }
  }
  if (r.state === "wanted" || r.state === "failed") {
    add(r.search?.nextSearchAt, "Search", "Eligible for another search");
  }
  if (r.deferred) add(r.eligibleAt, "Discovery", "Eligible for the weekly allowance");
  if (r.archived) {
    add(
      r.removedAt,
      "Library",
      "Removed from this library",
      r.removal?.files.map((f) => f.name + " (" + bytes(f.bytes) + ")").join(", "),
    );
  }
  add(r.search?.searchedAt, "Search", label(r.search?.outcome));
  for (const e of r.health?.events ?? []) {
    add(e.at, "Downloader", label(e.decision), readingMeaning[e.decision]);
  }
  for (const receipt of r.deliveries ?? []) {
    add(receipt.at, "Delivery", "Delivery verified", pretty(r));
    if (receipt.removedAt && receipt.removedAt !== r.removedAt) {
      add(receipt.removedAt, "Library", "Copy archived", pretty(r));
    }
  }
  for (const rejection of r.rejections ?? []) {
    add(
      rejection.at,
      "Release",
      "Release rejected",
      [
        rejection.hash?.slice(0, 12),
        rejection.reason === "provider-id-mismatch"
          ? "Provider identity mismatch"
          : "Operator requested replacement",
      ].filter(Boolean).join(" · "),
    );
  }
  add(r.replacementRequestedAt, "Request", "Replacement requested", pretty(r));
  add(r.cleaned, "Staging", "Staging cleaned");
  for (const d of snapshot.catalog.decisions ?? []) {
    if (
      d.target === r.key || d.target === r.id || d.action === "link" && "e-" + d.match === r.key
    ) {
      const target = catalogByKey.get("e-" + d.match);
      const candidate = r.candidates?.find((c) => c.id === d.candidate);
      const subject = target
        ? [context(target), pretty(target)]
        : candidate
        ? [candidate.number, candidate.name]
        : [pretty(r), d.candidate && "Provider record " + d.candidate];
      add(
        d.at,
        "Resolution",
        resolutionLabels[d.action] || label(d.action),
        subject.filter(Boolean).join(" · "),
      );
    }
  }
  for (const run of snapshot.history ?? []) {
    if (
      run.subject &&
      (run.subject === r.key || run.subject === r.id || r.requestIds?.includes(run.subject))
    ) {
      add(run.finished ?? run.started, "Operation", run.status);
    }
  }
  entries.sort((a, b) => (Date.parse(b.at) - Date.parse(a.at)) * (oldestFirst ? -1 : 1));
  const days = new Map();
  for (const entry of entries) {
    const day = localDay.format(new Date(entry.at));
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(entry);
  }
  return el(
    "div",
    { class: "detail-part journey", "data-key": "journey-" + r.id },
    tag(
      "div",
      "journey-head",
      tag("h3", "", "Item timeline"),
      el(
        "select",
        { id: "timeline-order", "aria-label": "Timeline order" },
        opts(
          [["newest", "Newest first"], ["oldest", "Oldest first"]],
          oldestFirst ? "oldest" : "newest",
        ),
      ),
    ),
    tag(
      "p",
      "journey-caption",
      "Recorded changes in your local time. Downloader entries appear when its reading changes.",
    ),
    data?.stale && empty("Catalog history unavailable. Retrying…"),
    entries.length
      ? el(
        "div",
        { class: "journey-list", "data-key": "order-" + oldestFirst },
        [...days].map(([day, events]) =>
          el(
            "div",
            { class: "journey-day", "data-key": day },
            tag("h4", "", day),
            el("ol", {}, events.map((e) => el("li", { "data-key": e.id }, feedRow(e, true, true)))),
          )
        ),
      )
      : empty(r.key && !data ? "Reading item history…" : "No recorded changes yet."),
  );
}
function executionPanel(s) {
  const [, kind, id] = s.id.split(":");
  loadFeed(s.id, "?run=" + encodeURIComponent(id) + "&kind=" + encodeURIComponent(kind));
  const data = feeds.get(s.id), track = feeds.get("global")?.entries.find((e) => e.id === id);
  const linked = data?.entries.find((e) => e.item)?.item,
    item = linked && rows.find((r) => r.key === linked);
  const entries = [...serviceMessages.values()].filter((e) => e.run === id).concat(
    data?.entries ?? [],
  ).sort((a, b) => b.at.localeCompare(a.at));
  return [
    tag("h2", "title", track?.label ?? "Swamp execution"),
    tag("p", "", track?.detail ?? kind),
    item && btn("in-library", "Open " + pretty(item), { "data-id": item.id, class: "small" }),
    tag("h3", "", "Steps and logs"),
    data?.stale && empty("Swamp history unavailable. Retrying…"),
    entries.length
      ? tag("div", "feed-list", entries.map((e) => feedRow(e, false)))
      : empty(data ? "No stored steps or log lines for this execution." : "Reading execution…"),
    el(
      "details",
      { "data-key": "run-ref" },
      el("summary", {}, "Technical details"),
      tag("p", "", id),
    ),
  ];
}
const resolutionLabels = {
  replace: "Replace release",
  exclude: "Exclude provider episode",
  link: "Link to catalog episode",
  retry: "Retry search",
  resume: "Resume download",
  reseed: "Resume seeding",
  recheck: "Recheck transfer health",
};
function actionHelp(action, r, c) {
  switch (action) {
    case "replace":
      return "Exclude the current release for " + pretty(r) +
        " and search for another. Staged files stay in place.";
    case "link":
      return "Link " + c.provider + " " + c.id + " “" + c.name + "” (" + c.number + ", " +
        (c.date || "air date unknown") + ") to catalog " + c.match.id + " “" + c.match.title +
        "” (" + c.match.number + ", " + (c.match.date || "air date unknown") + ")?";
    case "exclude":
      return "Skip “" + c.name +
        "” in this provider review. Your library files stay in place. Hoardarr will reconsider it if the provider changes its details.";
    case "retry":
      return "Make this title eligible for the next acquisition run. Provider sign-in problems need a working credential first.";
    case "reseed":
      return "Restart sharing this completed transfer with peers.";
    case "resume":
      return "Ask the downloader to continue receiving this paused transfer.";
    case "recheck":
      return "Take a fresh reading of this transfer and update its health history.";
    case "series":
      return "Use “" + c.name + "” as the TVmaze series for future episode discovery.";
  }
}
function resolutionButton(action, text, r, c) {
  const hint = actionHelp(action, r, c), ref = "hint-" + action + "-" + (c?.id ?? r.id);
  return tag(
    "span",
    "action-slot",
    btn("resolve-choice", text, {
      "data-id": action,
      "data-candidate": c?.id,
      "data-hint": hint,
      "data-hint-anchor": hintAnchor?.getAttribute("aria-describedby") === ref,
      "aria-describedby": ref,
      class: "small",
    }),
    el("span", { class: "sr", id: ref }, hint),
  );
}
function guidance(r) {
  const group = issue(r);
  const advice = group === "Needs your decision"
    ? "Compare the episode title, number and air date. Link only when both records describe the same episode."
    : group === "Provider problems"
    ? "Check provider availability. Discovery can reuse the last successful list."
    : r.state === "paused"
    ? "Check why this transfer was paused before resuming it."
    : ["stall", "metadata-timeout"].includes(r.health?.decision)
    ? "Check peers and the latest reading. Recheck transfer health to sample it again."
    : "Compare the catalog state with the downloader. The agent can inspect its saved reports.";
  return el(
    "details",
    { class: "agent-guide", "data-key": "help-" + r.id },
    el("summary", {}, "Resolution guide & agent help"),
    tag("p", "", advice),
    canOperate() &&
      btn("ask-agent", "Ask your agent about this item", {
        "data-id": r.key ?? r.id,
        class: "small",
      }),
    el("output", { role: "status", "aria-live": "polite" }),
  );
}
let pendingReview;
function askForDecision(r, c, action) {
  const dialog = $("review-dialog");
  const payload = action === "replace"
    ? { id: r.replacementRequest, hash: r.hash }
    : action === "series"
    ? { review: r.id, id: c.id, revision: r.reviewRevision }
    : {
      action,
      target: c ? r.id : r.key,
      revision: action === "link"
        ? c.match.revision
        : c?.revision ?? (action === "retry" ? r.search?.searchedAt : r.hash ?? r.id),
      ...(c ? { candidate: c.id } : {}),
      ...(action === "link" ? { match: c.match.id } : {}),
    };
  pendingReview = {
    mode: action === "replace" ? "replace" : action === "series" ? "confirm" : "resolve",
    payload,
    item: r.id,
  };
  $("decision-title").textContent = action === "series"
    ? "Confirm series match?"
    : resolutionLabels[action] + "?";
  $("decision-item").textContent = pretty(r);
  $("decision-effect").textContent = actionHelp(action, r, c);
  $("apply-decision").textContent = action === "series"
    ? "Confirm series"
    : resolutionLabels[action];
  hideHint();
  dialog.showModal();
}
const bubble = $("action-hint");
let hintAnchor;
function hideHint() {
  hintAnchor?.removeAttribute("data-hint-anchor");
  hintAnchor = null;
  bubble.hidden = true;
}
function showHint(anchor) {
  if (!anchor || anchor === hintAnchor) return;
  hideHint();
  hintAnchor = anchor;
  anchor.setAttribute("data-hint-anchor", "");
  bubble.textContent = anchor.dataset.hint;
  bubble.hidden = false;
  bubble.classList.toggle(
    "hint-below",
    anchor.getBoundingClientRect().top < bubble.getBoundingClientRect().height + 12,
  );
}
document.addEventListener("pointerover", (e) => {
  if (e.pointerType !== "touch") showHint(e.target.closest("[data-hint]"));
});
document.addEventListener("pointerout", (e) => {
  if (hintAnchor && !hintAnchor.contains(e.relatedTarget)) hideHint();
});
document.addEventListener("focusin", (e) => showHint(e.target.closest("[data-hint]")));
document.addEventListener("focusout", hideHint);
document.addEventListener("scroll", hideHint, true);
window.addEventListener("resize", hideHint);
const dialog = $("review-dialog");
dialog.addEventListener("close", () => {
  pendingReview = null;
});
$("apply-decision").addEventListener("click", () => {
  const pending = pendingReview;
  dialog.close();
  if (pending && state().id === pending.item && canOperate()) {
    void operate(pending.mode, pending.payload);
  }
});
function deliveryTimeline(limit) {
  const groups = new Map();
  for (const event of limit ? delivered.slice(0, limit) : delivered) {
    const day = localDay.format(new Date(event.at));
    if (!groups.has(day)) groups.set(day, []);
    const r = event.item;
    const name = isEpisode(r)
      ? [context(r), pretty(r)].filter(Boolean).join(" · ")
      : [pretty(r), r.year && "(" + r.year + ")"].filter(Boolean).join(" ");
    groups.get(day).push(row(r, {
      title: name,
      key: "receipt:" + event.id,
      symbol: "✓",
      kind: "done",
      sub: [
        new Date(event.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }),
        event.removedAt ? "Copy archived" : "Available locally",
      ].join(" · "),
    }));
  }
  return field(
    "Delivery timeline",
    [...groups].map(([day, items]) =>
      el("div", { "data-key": day }, tag("h3", "delivery-day", day), items)
    ),
    !groups.size &&
      empty(
        snapshot.catalog.observed ? "No verified deliveries yet." : "Loading delivery history…",
      ),
    limit && btn("deliveries", "All deliveries", { class: "small" }),
  );
}
const speedSamples = [];
const historyWindowMs = 5 * 60 * 1000;
function recordSpeed() {
  const { observed, stale } = snapshot.live;
  const previous = speedSamples.at(-1);
  if (!observed || stale || previous?.at === observed) return;
  // A reconnect or clock change starts a new trace. No interpolation across missing readings.
  if (previous && (observed < previous.at || observed - previous.at > 90000)) {
    speedSamples.length = 0;
  }
  while (speedSamples.length && observed - speedSamples[0].at > historyWindowMs) {
    speedSamples.shift();
  }
  speedSamples.push({ at: observed, speed: incoming.reduce((sum, r) => sum + (r.speed || 0), 0) });
}
function scopeElement(name, attrs, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  node.append(...children);
  return node;
}
function downlinkScope() {
  const latest = speedSamples.at(-1);
  const peak = Math.max(0, ...speedSamples.map((p) => p.speed));
  const spanMinutes = latest ? Math.max(1, Math.ceil((latest.at - speedSamples[0].at) / 60000)) : 1;
  const coordinates = speedSamples.map(({ at, speed }) => [
    312 - 304 * (latest.at - at) / (spanMinutes * 60000),
    52 - 42 * speed / Math.max(1, peak),
  ]);
  const last = coordinates.at(-1);
  const points = coordinates.map(([x, y]) => x.toFixed(2) + "," + y.toFixed(2)).join(" ");
  const fresh = latest && !offline && !snapshot.live.stale;
  const mode = !fresh ? "held" : latest.speed > 0 ? "streaming" : "idle";
  const chart = scopeElement("svg", {
    class: "downlink-scope",
    viewBox: "0 0 320 60",
    preserveAspectRatio: "none",
    role: "img",
    "aria-label": latest
      ? "Download rate history, latest " + bytes(latest.speed) + " per second. Peak " +
        bytes(peak) + " per second."
      : "Waiting for the first download rate sample",
  });
  if (coordinates.length > 1) {
    chart.append(
      scopeElement("polygon", {
        class: "scope-fill",
        points: coordinates[0][0] + ",54 " + points + " 312,54",
      }),
      scopeElement("polyline", { class: "scope-trace", points }),
    );
  }
  if (last) {
    chart.append(
      scopeElement("circle", { class: "scope-echo", cx: last[0], cy: last[1], r: 6 }),
      scopeElement("circle", { class: "scope-tip", cx: last[0], cy: last[1], r: 2.5 }),
    );
  }
  return el(
    "figure",
    { class: "downlink-history" },
    tag("div", "scope-frame " + mode, chart),
    latest &&
      el(
        "figcaption",
        {},
        el("span", {}, "Last " + spanMinutes + " min"),
        el("span", {}, "Peak " + bytes(peak) + "/s"),
      ),
  );
}
function downlink() {
  const speed = incoming.reduce((sum, r) => sum + (r.speed || 0), 0);
  return field(
    "Downlink",
    tag(
      "div",
      "signal-wrap",
      tag("div", "speed", snapshot.live.observed ? bytes(speed) : "—", el("small", {}, " /s")),
      downlinkScope(),
    ),
    tag(
      "small",
      "",
      incoming.filter((r) => r.state === "downloading").length + " downloading · " +
        incoming.filter((r) => r.state === "seeding").length + " seeding",
    ),
    el("small", { class: "sample-age" }, ""),
  );
}
function standby() {
  const waiting = incoming.filter((r) => r.state === "queued").sort((a, b) => a.rank - b.rank);
  if (state().view === "home") return [downlink(), deliveryTimeline(mobile.matches ? 2 : 5)];
  return [
    downlink(),
    !(state().view === "activity" && state().section === "deliveries") &&
    deliveryTimeline(5),
    waiting.length > 0 && field(
      "Up next",
      waiting.slice(0, 5).map((r) =>
        row(r, { action: "up-next", sub: "Queue #" + r.rank, symbol: "◷", kind: "wait" })
      ),
    ),
  ];
}
function facts(pairs) {
  const valid = pairs.filter(([, v]) => v !== undefined && v !== null && v !== "");
  return valid.length
    ? tag("dl", "facts", valid.map(([k, v]) => [el("dt", {}, k), el("dd", {}, String(v))]))
    : null;
}
function seriesContents(g, s) {
  const seasons = new Map();
  for (const r of g.episodes.filter((r) => matchesStatus(r, s.filter))) {
    if (!seasons.has(r.season)) seasons.set(r.season, []);
    seasons.get(r.season).push(r);
  }
  return [
    tag("h2", "title", g.name),
    tag("p", "", g.episodes.length + " cataloged episodes"),
    actions.controls(g, g, undefined, false),
    [...seasons].map(([season, eps]) =>
      el(
        "details",
        { "data-key": "season:" + season },
        el("summary", {}, "Season " + (season ?? "unknown") + " · " + eps.length + " episodes"),
        actions.seasonControls(g, season),
        eps.map((r) => row(r, { sub: code(r) + " · " + condition(r), action: "episode" })),
      )
    ),
  ];
}
function candidate(c, r) {
  return el(
    "div",
    { class: "candidate", "data-key": "candidate-" + c.kind + "-" + c.id },
    el("b", {}, c.name || "Name unavailable"),
    el("small", {}, [c.provider, c.kind, c.number, c.date].filter(Boolean).join(" · ")),
    c.note && tag("p", "", c.note),
    c.match &&
      tag(
        "p",
        "match-name",
        "Catalog match · ",
        el("strong", {}, c.match.title),
        " · ",
        c.match.number,
        " · ",
        c.match.date || "Air date unknown",
      ),
    c.url && el("a", { href: c.url }, "Provider record ↗"),
    c.revision && c.kind === "episode" && /^review-tracked-/.test(r.id) && canOperate() &&
      tag(
        "div",
        "candidate-actions",
        c.match && resolutionButton("link", "Link episode", r, c),
        resolutionButton("exclude", "Exclude from review", r, c),
      ),
    r.canConfirm && canOperate() &&
      tag("div", "candidate-actions", resolutionButton("series", "Review series match", r, c)),
  );
}
function itemContents(r) {
  const h = r.health || {}, search = r.search || {}, sw = r.releaseSwitch || {};
  const canResume = r.state === "paused" && r.key && canOperate();
  const reason = r.reason?.split(", ").map((v) => words[v] || v).join(" · ");
  const details = [
    ["Catalog reference", r.id],
    ["Swamp item key", r.key],
    ["Search revision", search.searchedAt],
    ["Release", r.release],
    ["Transfer hash", r.hash],
    ["Previous hash", sw.oldHash],
    ["Alternate hash", sw.newHash],
    ["Alternate rank", sw.rank],
    ["Raw state", r.state],
    ["Staging cleanup", when(r.cleaned)],
    [
      "Provider references",
      r.candidates?.map((c) => c.provider + " " + c.id).join(", ") || r.providers,
    ],
  ];
  return [
    tag("h2", "title", pretty(r)),
    tag("p", "", context(r) || (!r.review && r.year ? String(r.year) : "")),
    tag(
      "div",
      "answer",
      tag("small", "current-status", "Current status"),
      el("b", {}, condition(r)),
      tag("p", "", nextStep(r)),
      h.observedAt && !r.archived &&
        tag("small", "", "Last downloader check · " + when(h.observedAt)),
    ),
    !r.review && r.key &&
    actions.controls(r, isEpisode(r) ? series.get(groupId(r.showId)) : null, r.season, false),
    review.some((item) => item.id === r.id) && guidance(r),
    r.key && r.live && !r.seed && ["stall", "metadata-timeout"].includes(h.decision) &&
    canOperate() &&
    resolutionButton("recheck", "Recheck transfer health", r),
    canResume && !r.seed && resolutionButton("resume", "Resume download", r),
    r.key && ["wanted", "failed"].includes(r.state) &&
    ["authentication-error", "provider-error", "no-match", "no-releases"].includes(
      search.outcome,
    ) && canOperate() &&
    [
      search.outcome === "authentication-error" &&
      tag("p", "", "Update the provider credential before retrying."),
      resolutionButton("retry", "Retry search", r),
    ],
    r.replacementRequest && r.hash && !r.archived && canOperate() &&
    resolutionButton("replace", "Replace release", r),
    r.candidates?.length > 0 &&
    tag(
      "div",
      "detail-part",
      el("h3", {}, "Provider records"),
      r.candidates.length === 1 && r.candidates[0].note &&
        tag("p", "review-conflict", r.candidates[0].note),
      [...new Set(r.candidates.map((c) => c.number?.match(/^S\d+/)?.[0] ?? ""))].map((season) => {
        const items = r.candidates.filter((c) => (c.number?.match(/^S\d+/)?.[0] ?? "") === season);
        return season
          ? el(
            "details",
            { class: "search-group", "data-key": "season-review-" + season },
            tag(
              "summary",
              "",
              season + " · " + items.length + (items.length === 1 ? " episode" : " episodes"),
            ),
            items.map((c) => candidate(c, r)),
          )
          : items.map((c) => candidate(c, r));
      }),
    ),
    fileHistory(r),
    itemTimeline(r),
    facts([
      ["Progress", r.progress != null ? r.progress + "%" : null],
      [
        "Downloaded",
        r.bytes != null ? bytes(r.bytes) + (r.total ? " / " + bytes(r.total) : "") : null,
      ],
      ["Live speed", r.speed != null ? bytes(r.speed) + "/s" : null],
      ["Peers", r.peers],
      ["Queue position", r.rank],
      ["Metadata wait", h.metadataMs != null ? duration(h.metadataMs / 1000) : null],
      ["Without growth", h.idleMs != null ? duration(h.idleMs / 1000) : null],
      ["Measured growth", h.byteRate != null ? bytes(h.byteRate) + "/s" : null],
      [
        "Estimated time",
        r.state === "downloading"
          ? (h.decision === "progress" && r.speed > 0 && h.etaSeconds > 0 &&
              h.etaSeconds < 30 * 86400
            ? duration(h.etaSeconds)
            : "Estimating")
          : null,
      ],
      ["Last growth", when(h.lastProgressAt)],
      ["Health sample", when(h.observedAt)],
      [
        "Search outcome",
        search.outcome && label(search.outcome) + (search.partial ? " · partial response" : ""),
      ],
      ["Eligible releases", search.rankedCount],
      ["Last successful search", when(search.lastSuccessfulAt)],
      ["Release change", sw.phase && label(sw.phase)],
      ["Verified delivery", when(r.delivered)],
      ["Search details", r.review ? null : reason],
      ...(r.identityLinks ?? []).map(
        (link) => [
          link.provider + " identity · " + (link.actor === "agent" ? "Curator" : "Catalog rules"),
          link.reason,
        ],
      ),
      ["Observed", age(r.live ? snapshot.live.observed : snapshot.catalog.observed)],
    ]),
    message && el("output", { role: "status" }, message),
    r.sourceUrl && /^https:\/\/www\.tvmaze\.com\/shows\/\d+$/.test(r.sourceUrl) &&
    el("a", { class: "source", href: r.sourceUrl }, r.source + " ↗"),
    el(
      "details",
      { "data-key": "tech" },
      el("summary", {}, "Technical details"),
      facts(details),
      canResume && r.seed && resolutionButton("reseed", "Resume seeding", r),
      btn("copy", "Copy references", { class: "small" }),
    ),
    !r.review && r.live !== true && state().view !== "library" &&
    btn("in-library", "View in library", { class: "small" }),
  ];
}
function inspectorReset() {
  document.body.classList.remove("inspecting");
  $("inspector").removeAttribute("role");
  $("inspector").removeAttribute("aria-modal");
  for (const n of document.querySelectorAll("header,.horizon,#views,#listing,footer")) {
    n.inert = false;
  }
}
function inspector(s) {
  const g = series.get(s.id),
    r = byId.get(s.id),
    run = (snapshot.history || []).find((h) => h.id === s.id);
  const panel = $("inspector");
  if (!s.id) draw("inspector", standby());
  else {draw(
      "inspector",
      el(
        "section",
        { "data-key": "inspect:" + s.id },
        tag(
          "div",
          "detail-head",
          tag(
            "span",
            "kicker",
            g
              ? "Tracked series"
              : r?.review
              ? "Attention"
              : run
              ? "Operation"
              : isEpisode(r || {})
              ? "Episode"
              : "Title",
          ),
          btn("close", "← Back", { class: "small" }),
        ),
        s.id.startsWith("swamp:")
          ? executionPanel(s)
          : g
          ? seriesContents(g, s)
          : r
          ? itemContents(r)
          : run
          ? [
            tag(
              "h2",
              "title",
              operationName(run),
            ),
            facts([
              ["Title", operationSubject(run)],
              ["Status", run.status],
              ["Started", when(run.started)],
              ["Finished", when(run.finished)],
              ["Operation ID", run.id],
              ["Swamp run", run.runId],
            ]),
          ]
          : empty(
            snapshot.catalog.observed
              ? "This item is no longer in the current catalog."
              : "Loading this item…",
          ),
      ),
    );}
  if (s.id !== lastPanel) {
    panel.firstElementChild?.classList.add("inspect-enter");
    lastPanel = s.id;
  }
  const modal = Boolean(s.id && mobile.matches);
  document.body.classList.toggle("inspecting", modal);
  for (const n of document.querySelectorAll("header,.horizon,#views,#listing,footer")) {
    n.inert = modal;
  }
  if (modal) {
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
  } else {
    panel.removeAttribute("role");
    panel.removeAttribute("aria-modal");
  }
}
let installedWorkflows, referenceLoading = false, referenceError = false;
async function readWorkflows() {
  if (referenceLoading) return;
  referenceLoading = true;
  referenceError = false;
  try {
    const response = await fetch("/api/reference/workflows", {
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw Error();
    installedWorkflows = await response.json();
  } catch {
    referenceError = true;
  } finally {
    referenceLoading = false;
    if (state().view === "reference") render();
  }
}
let historicQuery, historicReading, historicError;
async function loadHistoric(text) {
  historicQuery = text;
  historicError = "";
  historicReading = null;
  try {
    const result = await libraryCall("history.find", { text });
    if (text === historicQuery) historicReading = result;
  } catch {
    if (text === historicQuery) historicError = "Imported history is unavailable.";
  }
  if (state().view === "reference") render();
}
function historyView(s) {
  const query = s.q.trim();
  if (query && query !== historicQuery) void loadHistoric(query);
  draw(
    "tools",
    titlebar("Imported records", ""),
    btn("view", "Back to reference", { "data-id": "reference" }),
    el(
      "form",
      { id: "history-search" },
      el("input", {
        name: "q",
        type: "text",
        value: s.q,
        required: true,
        maxlength: 500,
        "aria-label": "Title or old identifier",
      }),
      el("button", { type: "submit" }, "Find records"),
    ),
  );
  draw(
    "results",
    !query
      ? empty("Enter a title, record name or previous identifier.")
      : historicError
      ? empty(historicError)
      : !historicReading
      ? empty("Searching…")
      : !historicReading.generation
      ? empty("This installation has no imported generation.")
      : !historicReading.rows.length
      ? empty("No matching records.")
      : historicReading.rows.map((r) =>
        el(
          "details",
          {},
          el("summary", {}, r.title + " · " + r.group),
          facts([["Source record", r.locator], ["SHA-256", r.record]]),
        )
      ),
  );
  draw("inspector");
}
function reference(s) {
  if (params().get("ref") === "history") {
    historyView(s);
    return;
  }
  const workflows = s.kind === "workflows", query = s.q.toLowerCase().trim();
  if (workflows && !installedWorkflows && !referenceError && !referenceLoading) {
    void readWorkflows();
  }
  const groups = workflows
    ? (installedWorkflows ?? []).map((w) => [
      w.name === "media" ? "Media run" : label(w.name.replace(/^hoardarr-/, "")),
      w.steps.map((step) => [
        step.command,
        stepDescriptions[step.name] ?? stepDescriptions[step.command] ??
          workflowDescriptions[step.command] ?? "Run this configured Swamp step.",
        step.job + " / " + step.name,
      ]),
      (workflowDescriptions[w.name] ?? "") + " Workflow: " + w.name + ".",
    ])
    : commandGroups;
  const visible = groups.map(([name, entries, info]) => [
    name,
    entries.filter((entry) => [name, info, ...entry].join(" ").toLowerCase().includes(query)),
    info,
  ]).filter(([, entries]) => entries.length);
  const guidance = workflows
    ? tag(
      "p",
      "",
      "Each group comes from the installed Swamp workflow definition. Jobs can overlap, and steps run when their conditions are met.",
    )
    : tag(
      "p",
      "",
      "In the guest shell, prefix operator commands with ",
      el("code", {}, "sudo hoardarr-operator"),
      ". Run the native tools directly. Replace uppercase arguments with your values. For guided help, start ",
      el("code", {}, "hoardarr-agent"),
      ".",
    );
  draw(
    "tools",
    titlebar("Reference", ""),
    btn("ref-history", "Imported records"),
    tag(
      "div",
      "ref-tabs",
      ["attention", "activity"].map((id) => btn("view", views[id], { "data-id": id })),
    ),
    tag(
      "div",
      "ref-tabs",
      [["commands", "Operator commands"], ["workflows", "Workflow steps"]].map(([id, text]) =>
        btn("ref-tab", text, {
          "data-id": id,
          "aria-pressed": String((workflows ? "workflows" : "commands") === id),
        })
      ),
    ),
    el("input", {
      type: "search",
      id: "ref-search",
      value: s.q,
      placeholder: workflows ? "Find a workflow, step or action" : "Find a command or task",
      "aria-label": "Search reference",
    }),
    mobile.matches && visible.length > 0 &&
      el(
        "select",
        { id: "ref-jump", "aria-label": "Jump to a group" },
        opts([["", "Jump to a group"], ...visible.map(([name], i) => [String(i), name])], ""),
      ),
    mobile.matches &&
      el(
        "details",
        { class: "ref-mobile-help", "data-key": "ref-help" },
        el("summary", {}, workflows ? "How to read workflow steps" : "How to run a command"),
        guidance.cloneNode(true),
      ),
  );
  draw(
    "results",
    workflows && referenceError
      ? field(
        "Workflow steps unavailable",
        empty("The board could not read the installed workflow definitions."),
        btn("ref-retry", "Try again", { class: "small" }),
      )
      : workflows && !installedWorkflows
      ? empty("Reading installed workflows…")
      : !visible.length
      ? field(
        "No matches",
        empty("Try a different command or task."),
        btn("ref-clear", "Clear search", { class: "small" }),
      )
      : visible.map(([name, entries, info], i) =>
        el(
          "section",
          { class: "panel ref-group", id: "ref-group-" + i, "data-key": name },
          tag("div", "panel-head", tag("h3", "", name)),
          info && tag("p", "ref-summary", info),
          el(
            "dl",
            {},
            entries.map(([command, description, step]) =>
              tag(
                "div",
                "ref-entry",
                el("dt", {}, step && el("small", {}, step), el("code", {}, command)),
                el("dd", {}, description),
              )
            ),
          ),
        )
      ),
  );
  draw(
    "inspector",
    !mobile.matches && field(
      workflows ? "Reading the workflow" : "Running commands",
      !mobile.matches && guidance,
      visible.length > 0 &&
        tag(
          "div",
          "ref-index",
          visible.map(([name], i) => btn("ref-group", name, { "data-id": i, class: "small" })),
        ),
    ),
  );
}

const actions = libraryActions({
  el,
  tag,
  btn,
  call: libraryCall,
  updated: update,
  owner: canOperate,
  lookup: (id) =>
    byId.get(id) || catalogByKey.get(id) || series.get(id) ||
    [...series.values()].find((g) => g.key === id),
});
const stats = statsView({
  navigate,
  state,
  byKey: (key) => catalogByKey.get(key),
  byId: (id) => byId.get(id),
  owner: canOperate,
  requestCopy: (r) => actions.manage("get", r),
  missing: () =>
    rows.find((r) => r.key && !r.review && r.archived) ||
    rows.find((r) => r.key && !r.review && !r.live && !r.delivered && !r.archived),
  el,
  tag,
  draw,
  btn,
});
const commandDialog = $("commands-dialog");
function commands() {
  if (commandDialog.open) return;
  $("command-line").hidden = !canOperate();
  draw(
    "command-destinations",
    Object.entries(views).map(([key, name]) => btn("command-view", name, { "data-id": key })),
  );
  commandDialog.showModal();
  if (canOperate()) {
    const current = $("library-text");
    $("command-text").value = current?.value || "";
    $("command-text").focus();
  }
}
document.addEventListener("keydown", (e) => {
  if (
    (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !$("library-action").open &&
    !dialog.open
  ) {
    e.preventDefault();
    if (commandDialog.open) commandDialog.close();
    else commands();
  }
});
$("command-line").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("command-text"), q = input.value.trim();
  if (!q || !canOperate() || sending) return;
  commandDialog.close();
  if (state().view !== "home" || state().id || !$("library-text")) {
    const subject = byId.get(state().id)?.key || params().get("subject");
    navigate({ view: "home", subject }, { reset: true });
  }
  input.value = "";
  $("library-text").value = q;
  $("library-form").requestSubmit();
});
let listStamp;
function render() {
  const s = state();
  watchConversation();
  const workspace = $("workspace");
  if (workspace.dataset.view !== s.view) {
    workspace.dataset.view = s.view;
    if (workspace.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      $("listing").animate([{ opacity: .55, transform: "translateY(4px)" }, {
        opacity: 1,
        transform: "none",
      }], { duration: 180 });
    }
  }
  nav(s);
  $("mobile-prompt").hidden = !canOperate();
  $("arrivals-panel").hidden = s.view !== "home" || !!s.id || !canOperate();
  const briefOwner = snapshot?.capabilities?.operate === true;
  $("brief-panel").hidden = s.view !== "briefs" || !briefOwner;
  const showingStats = s.view === "stats";
  workspace.hidden = showingStats;
  document.querySelector(".skip-content").href = showingStats ? "#stats-heading" : "#workspace";
  stats(s);
  document.title = views[s.view] + " · Night Shift";
  if (showingStats) {
    inspectorReset();
    if (snapshot) freshness();
    return;
  }
  if (s.view === "reference") {
    listStamp = null;
    inspectorReset();
    reference(s);
    if (snapshot) freshness();
    return;
  }
  if (s.view === "briefs") {
    listStamp = null;
    inspectorReset();
    draw("tools");
    draw(
      "results",
      offline
        ? empty("Connection lost. Reconnecting to your briefs…")
        : !snapshot
        ? empty("Connecting…")
        : !briefOwner
        ? empty("Briefs are available through the enrolled owner address.")
        : null,
    );
    draw("inspector");
    if (briefOwner) {
      briefs.render();
      void briefs.read();
    }
    if (snapshot) freshness();
    if (historyRestore && snapshot) {
      restore();
      historyRestore = false;
    }
    return;
  }
  if (!snapshot) {
    draw("tools", titlebar(views[s.view], ""));
    draw("results", empty(offline ? "Board unavailable. Reconnecting…" : "Tuning in…"));
    return;
  }
  const stamp = JSON.stringify([s, snapshot.catalog.revision]);
  const catalogList = s.view === "library" || (s.view === "activity" && s.section === "deliveries");
  if (!catalogList || stamp !== listStamp) {
    ({ home, transfers, attention, library, activity }[s.view])(s);
  }
  listStamp = stamp;
  if (s.view === "home" && !s.id) inspectorReset();
  else inspector(s);
  freshness();
  if (historyRestore && (!s.id || snapshot.catalog.observed)) {
    restore();
    historyRestore = false;
  }
}
function freshness() {
  if (!snapshot) return;
  const health = $("health");
  const stale = offline || snapshot.catalog.stale || snapshot.live.stale;
  health.textContent = offline
    ? "Connection lost"
    : !snapshot.catalog.observed
    ? "Loading catalog"
    : stale
    ? "Partial · stale data"
    : "Connected";
  health.classList.toggle("stale", stale);
  for (const n of document.querySelectorAll(".sample-age")) {
    n.textContent = (snapshot.live.stale || offline ? "Stale reading · " : "Sampled · ") +
      age(snapshot.live.observed);
  }
  for (const [id, r] of [["torlink", snapshot.live], ["catalog", snapshot.catalog]]) {
    $(id).textContent = (id === "catalog" ? "Catalog" : "Downloader") + " · " +
      (r.stale || offline ? "stale · " : "") + age(r.observed);
  }
}
let updating;
let changes, changeTimer;
function scheduleReading() {
  clearTimeout(changeTimer);
  if (document.hidden) return;
  changeTimer = setTimeout(async () => {
    // A commit can arrive while an older snapshot is still in flight.
    if (updating) await updating;
    if (document.hidden) return;
    document.dispatchEvent(new Event("nightshift:reading"));
    await update();
  }, 120);
}
function watchReadings() {
  if (document.hidden) {
    changes?.close();
    changes = null;
    clearTimeout(changeTimer);
  } else if (!changes) {
    changes = new EventSource("/api/changes");
    changes.onopen = scheduleReading;
    changes.onmessage = ({ data }) => {
      const { kind } = JSON.parse(data);
      if (kind === "briefs" && state().view === "briefs" && canOperate()) void briefs.read(true);
      else if (kind === "arrivals" && state().view === "home" && canOperate()) {
        void readArrivals(true);
      } else if (kind !== "briefs" && kind !== "arrivals") scheduleReading();
    };
  }
}
document.addEventListener("visibilitychange", watchReadings);
window.addEventListener("pageshow", watchReadings);
window.addEventListener("pagehide", () => {
  clearTimeout(changeTimer);
  changes?.close();
  changes = null;
});
async function update() {
  clearTimeout(timer);
  if (updating) return updating;
  updating = (async () => {
    try {
      const url = new URL("/api/board", location.href);
      if (snapshot?.catalog.revision) url.searchParams.set("catalog", snapshot.catalog.revision);
      if (snapshot?.live.revision) url.searchParams.set("live", snapshot.live.revision);
      const response = await fetch(url, { signal: AbortSignal.timeout(55000) });
      if (!response.ok) throw Error();
      const board = await response.json();
      if (!("rows" in board.catalog)) {
        board.catalog.rows = snapshot.catalog.rows;
        board.catalog.shows = snapshot.catalog.shows;
        board.catalog.decisions = snapshot.catalog.decisions;
        board.catalog.incidents = snapshot.catalog.incidents;
      }
      if (!("rows" in board.live)) board.live.rows = snapshot.live.rows;
      const changed = !snapshot || snapshot.catalog.revision !== board.catalog.revision ||
        snapshot.live.revision !== board.live.revision ||
        snapshot.catalog.observed == null && board.catalog.observed != null;
      snapshot = board;
      offline = false;
      if (changed) refreshRows();
      recordSpeed();
    } catch {
      offline = true;
      if (!snapshot) $("health").textContent = "Board unavailable";
    } finally {
      const s = state();
      const anchor = s.view === "activity" && s.section === "deliveries" && scrollY > 0
        ? Array.from($("results").querySelectorAll("[data-key^='receipt:']")).find((node) => {
          const rect = node.getBoundingClientRect();
          return rect.bottom > 0 && rect.top < innerHeight;
        })
        : null;
      const top = anchor?.getBoundingClientRect().top;
      render();
      if (anchor?.isConnected) scrollBy(0, anchor.getBoundingClientRect().top - top);
      updating = null;
      if (!document.hidden) {
        timer = setTimeout(
          update,
          offline || snapshot?.operation?.status === "Running" || incoming.some((r) =>
              r.state !== "seeding"
            ) ||
            snapshot?.catalog.stale
            ? 15000
            : 60000,
        );
      }
    }
  })();
  return updating;
}
async function operate(which, payload) {
  if (!canOperate() || busy) return;
  busy = true;
  message = "Starting…";
  render();
  try {
    const res = await fetch("/api/operate/" + which, {
      method: "POST",
      ...(payload
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }
        : {}),
    });
    message = res.ok
      ? "Operation accepted."
      : res.status === 409
      ? "Another operation or review update took precedence. Refresh and check its status."
      : res.status === 403
      ? "The private command route denied this request. Use the agent guide or check the host proxy."
      : "Operation unavailable.";
    if (res.ok) {
      snapshot.operation = await res.json();
    }
  } catch {
    message = "Connection lost. Check Activity before retrying.";
  } finally {
    busy = false;
    render();
    await update();
  }
}
function closePanel() {
  const s = state();
  if (history.state?.from && new URL(history.state.from).origin === location.origin) history.back();
  else navigate({ item: s.parent, parent: null }, { replace: true });
}
document.addEventListener("click", async (event) => {
  const b = event.target.closest("button[data-action]");
  if (!b) return;
  const a = b.dataset.action, id = b.dataset.id, s = state();
  switch (a) {
    case "feature":
      navigate({ feature: id, ep: null, season: null });
      break;
    case "feature-episode":
      navigate({ ep: id });
      break;
    case "commands":
      commands();
      break;
    case "command-view":
      commandDialog.close();
      navigate({ view: id }, { reset: true });
      break;
    case "saved-removal":
      actions.savedRemoval(inboxRows.find((r) => r.id === params().get("message"))?.reply?.removal);
      break;
    case "open-stats-answer":
      navigate({
        view: "stats",
        range: b.dataset.range,
        metric: ["bytes", "activeMs", "transfers"].includes(b.dataset.metric)
          ? b.dataset.metric
          : "bytes",
      }, { reset: true });
      break;
    case "ref-tab":
      navigate({ kind: id, q: null, item: null });
      break;
    case "ref-group":
      $("ref-group-" + id)?.scrollIntoView({ block: "start" });
      break;
    case "ref-clear":
      navigate({ q: null }, { replace: true });
      $("ref-search")?.focus();
      break;
    case "ref-retry":
      void readWorkflows();
      render();
      break;
    case "ref-history":
      navigate({ view: "reference", ref: "history" }, { reset: true });
      break;
    case "suggest-command":
      if ($("library-text") && canOperate()) {
        $("library-text").value = id;
        $("library-form").requestSubmit();
      }
      break;
    case "inbox-choice":
      if ($("library-text")) {
        $("library-text").value = id;
        $("library-text").focus();
      }
      break;
    case "new-chat":
      sendError = "";
      navigate({ view: "home" }, { reset: true });
      $("library-text")?.focus();
      break;
    case "inbox-open":
      sendError = "";
      navigate({ view: "home", message: id }, { reset: true });
      await readInbox();
      break;
    case "ask-agent": {
      const item = byId.get(id) || catalogByKey.get(id),
        group = [...series.values()].find((g) => g.key === id || g.id === id);
      navigate({
        view: "home",
        subject: id,
        feature: group?.id || (item?.showId != null ? groupId(item.showId) : item?.id),
        ep: item?.showId != null ? item.id : null,
      }, { reset: true });
      $("library-text")?.focus();
      break;
    }
    case "resolve-choice": {
      const r = byId.get(s.id);
      if (!r || !canOperate()) break;
      const c = r.candidates?.find((c) => String(c.id) === b.dataset.candidate);
      if (["series", "link", "exclude"].includes(id) && !c) break;
      askForDecision(r, c, id);
      break;
    }
    case "all-events":
      navigate({ view: "activity", section: "feed" }, { reset: true });
      break;
    case "feed-filter":
      feedFilter = id;
      render();
      break;
    case "feed-pause":
      feedPaused = !feedPaused;
      watchSwamp();
      render();
      break;
    case "feed-run":
      navigate({ item: "swamp:" + b.dataset.kind + ":" + id, parent: s.id });
      break;
    case "view":
      navigate({ view: id }, { reset: true });
      break;
    case "stage":
      navigate({ stage: id, item: null });
      break;
    case "wanted":
      navigate({ view: "library", filter: "wanted" }, { reset: true });
      break;
    case "activity-section":
      navigate({ view: "activity", section: id }, { reset: true });
      break;
    case "deliveries":
      navigate({ view: "activity", section: "deliveries" }, { reset: true });
      break;
    case "page":
      navigate({ page: id });
      break;
    case "filter":
      navigate({ filter: id, page: null });
      break;
    case "clear":
      navigate({ view: "library" }, { reset: true });
      break;
    case "arrival-open": {
      const receipt = displayedArrivals.find((entry) => entry.id === id);
      if (receipt) {
        navigate({ view: "library", item: receipt.item.id, receipt: receipt.at });
        void acknowledge([receipt], false);
      }
      break;
    }
    case "arrivals-seen":
      if (displayedArrivals.length) void acknowledge(displayedArrivals, true);
      break;
    case "file-retry":
      files.delete(id);
      render();
      break;
    case "item":
    case "run-detail":
      navigate({ item: id, parent: null, receipt: null });
      break;
    case "episode":
      navigate({ item: id, parent: s.id });
      break;
    case "up-next":
      navigate({ view: "transfers", stage: "queued", item: id }, { reset: true });
      break;
    case "close":
      closePanel();
      break;
    case "in-library":
      navigate({ view: "library", item: id || s.id }, { reset: true });
      break;
    case "execute":
      await operate(mode);
      break;
    case "copy":
      try {
        await navigator.clipboard.writeText(b.closest("details").querySelector("dl").innerText);
        $("announce").textContent = "References copied.";
        b.textContent = "Copied";
      } catch {
        $("announce").textContent = "Select the references to copy them.";
      }
      break;
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "ref-search") navigate({ q: e.target.value }, { replace: true });
  if (e.target.id === "filter") navigate({ q: e.target.value, page: null }, { replace: true });
});
document.addEventListener("change", (e) => {
  if (e.target.id === "ref-jump" && e.target.value !== "") {
    $("ref-group-" + e.target.value)?.scrollIntoView({ block: "start" });
    e.target.value = "";
  }
  if (e.target.id === "timeline-order") {
    oldestFirst = e.target.value === "oldest";
    try {
      localStorage.setItem("hoardarr.timeline.order", e.target.value);
    } catch { /* private storage */ }
    render();
  }
  if (e.target.id === "shelf-season") navigate({ season: e.target.value, ep: null });
  if (e.target.id === "sort") navigate({ sort: e.target.value, page: null });
  if (e.target.id === "kind") navigate({ kind: e.target.value, page: null });
  if (e.target.id === "mode") {
    mode = e.target.value;
    render();
  }
});
document.addEventListener("keydown", (e) => {
  if (dialog.open || commandDialog.open || $("library-action").open) return;
  if (hintAnchor && e.key === "Escape") {
    hideHint();
    e.preventDefault();
    return;
  }
  if (!state().id) return;
  if (e.key === "Escape") {
    e.preventDefault();
    closePanel();
  }
  if (e.key === "Tab" && mobile.matches) {
    const focusable = [
      ...$("inspector").querySelectorAll(
        "button:not(:disabled),a,summary,select:not(:disabled),input:not(:disabled)",
      ),
    ]
      .filter((n) => n.getClientRects().length);
    const first = focusable[0], last = focusable.at(-1);
    if (
      e.shiftKey && (document.activeElement === first || document.activeElement === $("inspector"))
    ) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  }
});
mobile.addEventListener("change", render);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearTimeout(timer);
  else update();
});
window.addEventListener("pagehide", remember);
function openStatsFragment() {
  if (!/^#stats(?:\?|$)/.test(location.hash)) return false;
  const url = new URL(location.href), filters = new URLSearchParams(url.hash.split("?")[1]);
  url.searchParams.set("view", "stats");
  for (const key of ["range", "metric"]) {
    if (filters.has(key)) url.searchParams.set(key, filters.get(key));
  }
  url.hash = "";
  history.replaceState(history.state, "", url);
  return true;
}
window.addEventListener("hashchange", () => {
  if (openStatsFragment()) render();
});
openStatsFragment();
historyRestore = Boolean(history.state);
render();
update();
setInterval(freshness, 5000);

setInterval(() => {
  if (!document.hidden && snapshot && !feedPaused && state().view !== "stats") render();
}, 7000);
