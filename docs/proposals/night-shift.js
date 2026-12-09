// The design study runs directly from a local file. All commands operate on this browser's fixtures.
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const storageKey = "hoardarr.night-shift.shelf.v2";
  const transferDuration = 6000;
  const downloadDelay = 1100;
  const downloadDuration = 3500;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const rangeSpecs = { "1h": [hour, 24], "24h": [day, 48], "7d": [7 * day, 28] };
  const byteSize = (file) => Math.round(file.size * 1024 ** 3);
  // Minutes before the initial fixture snapshot. Durations below are demo transfer logs.
  const arrivalAges = {
    signal: [8180, 6360, 3630, 1277, 783, 245, 12, 382],
    atlas: [155],
    violet: [623, 83],
    orbit: [26],
  };
  function fixtureTransfer(file, at) {
    const minutes = Math.round(file.size * (3 + file.number % 4));
    return { from: at - minutes * minute, to: at, bytes: byteSize(file) };
  }
  function requestedTransfer(file) {
    const from = file.requested + downloadDelay;
    return { from, to: from + downloadDuration, bytes: byteSize(file) };
  }
  function bytesAt(span, at) {
    if (at < span.from) return 0;
    if (at >= span.to) return span.bytes;
    return Math.floor(span.bytes * (at - span.from) / (span.to - span.from));
  }

  const opening = {
    owner: "Show me the gap in this season.",
    agent: "Episode 8, Home Signal, is the only one missing. The first seven are on disk.",
  };
  const dateFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const titles = [
    ["signal", "Signal House", "series", 2026, "Mystery", [
      "The Receiver",
      "White Noise",
      "Salt Line",
      "Night Watch",
      "Repeater",
      "The Crossing",
      "Dead Air",
      "Home Signal",
    ]],
    ["atlas", "After Hours Atlas", "movie", 2025, "Neo-noir", ["After Hours Atlas"]],
    ["violet", "Violet Static", "series", 2025, "Drama", [
      "Frequency",
      "Ultraviolet",
      "Lines Down",
      "Side B",
    ]],
    ["orbit", "Low Orbit", "movie", 2026, "Science fiction", ["Low Orbit"]],
  ];

  function seed() {
    const now = Date.now();
    const items = titles.map(([id, title, kind, year, genre, names]) => ({
      id,
      title,
      kind,
      year,
      genre,
      followed: id === "violet",
      selected: id === "signal" ? 7 : 0,
      files: names.map((name, index) => {
        const removed = id === "signal" && index === 7;
        const wanted = id === "violet" && index > 1;
        return {
          name,
          number: index + 1,
          size: kind === "series" ? 1.4 + (index % 4) * 0.2 : id === "orbit" ? 4.2 : 3.6,
          path: kind === "series"
            ? `Series/${title}/Season 01/${code(index + 1)} - ${name}.mkv`
            : `Movies/${title} (${year})/${title}.mkv`,
          local: !removed && !wanted,
          removed,
          requested: null,
          verified: wanted ? null : now - arrivalAges[id][index] * minute,
        };
      }),
    }));
    return {
      version: 2,
      items,
      selection: "signal",
      drafts: {},
      undo: null,
      reply: "",
      statsVersion: 1,
      events: [
        ...items.flatMap((item) =>
          item.files.flatMap((file, index) =>
            file.verified
              ? [{
                id: item.id,
                index,
                title: fileTitle(item, file),
                note: item.kind === "series" ? file.name + " filed on disk" : "Film filed on disk",
                type: "arrival",
                at: file.verified,
                transfer: fixtureTransfer(file, file.verified),
              }]
              : []
          )
        ),
        {
          id: "violet",
          index: 0,
          title: "Violet Static",
          note: "Following new episodes",
          type: "rule",
          at: now - 55 * minute,
        },
      ].sort((a, b) => b.at - a.at),
    };
  }

  const code = (n) => "S01E" + String(n).padStart(2, "0");
  const fmtSize = (n) => n.toFixed(1) + " GiB";
  const kindName = (item) => item.kind === "movie" ? "Movie" : "Series";
  const current = () => state.items.find((item) => item.id === state.selection);
  const unit = () => current().files[current().selected];
  const scope = () => `${current().id}:${current().selected}`;
  const fileTitle = (item, file) =>
    item.kind === "movie" ? item.title : `${item.title} · ${code(file.number)}`;
  const fileState = (file) =>
    file.local ? "local" : file.requested ? "working" : file.removed ? "removed" : "wanted";
  function holdings(item) {
    const count = item.files.filter((file) => file.local).length;
    return item.kind === "movie"
      ? count ? "On disk" : "No local copy"
      : `${count} of ${item.files.length} on disk`;
  }

  let state;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (
      saved?.version === 2 && saved.items?.length &&
      saved.items.some((item) => item.id === saved.selection)
    ) state = saved;
  } catch { /* Private browsing can disable local storage. */ }
  state ??= seed();
  state.turns ??= [opening];
  if (!state.statsVersion) upgradeStatsHistory();
  trimEvents();
  // Preserve v2 file IDs, copies and user edits. Older receipts lacked timing fields.
  function upgradeStatsHistory() {
    const retained = new Set();
    const fixtureAnchor = state.events.find((e) =>
      e.type === "arrival" && e.id === "signal" &&
      e.index === 6 && e.note === "Dead Air filed on disk"
    );
    const fixtureStarted = fixtureAnchor && fixtureAnchor.at + 12 * minute;
    for (const row of state.events) {
      if (row.type !== "arrival") continue;
      const key = row.id + ":" + row.index;
      const file = state.items.find((item) => item.id === row.id)?.files[row.index];
      if (!file) continue;
      if (!retained.has(key) && row.note === "Verified and filed" && file.verified) {
        const from = file.verified - transferDuration + downloadDelay;
        row.transfer = { from, to: from + downloadDuration, bytes: byteSize(file) };
        row.at = file.verified;
      } else if (row.note === "Dead Air filed on disk" || row.note === "Film filed on disk") {
        row.transfer = fixtureTransfer(file, row.at);
      } else {
        row.transfer = { from: row.at, to: row.at, bytes: byteSize(file) };
      }
      retained.add(key);
    }
    for (const item of state.items) {
      item.files.forEach((file, index) => {
        if (!file.verified || retained.has(item.id + ":" + index)) return;
        const fromSeed = fixtureStarted && file.verified === fixtureStarted - 88 * minute &&
          arrivalAges[item.id]?.[index] !== undefined;
        state.events.push({
          id: item.id,
          index,
          title: fileTitle(item, file),
          type: "arrival",
          at: file.verified,
          note: "Verified file record",
          transfer: fromSeed
            ? fixtureTransfer(file, file.verified)
            : { from: file.verified, to: file.verified, bytes: byteSize(file) },
        });
      });
    }
    state.events.sort((a, b) => b.at - a.at);
    state.statsVersion = 1;
  }
  let filter = "all", query = "", preview = null, phaseSignature = "";
  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
    } catch { /* In-memory demo remains usable. */ }
  }
  function node(tag, cls, text) {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text !== undefined) element.textContent = String(text);
    return element;
  }
  function action(text, intent, primary = false) {
    const btn = node("button", primary ? "action-primary" : "action-secondary", text);
    btn.type = "button";
    btn.dataset.command = intent;
    return btn;
  }
  function drawTurns() {
    const log = $("reply");
    log.replaceChildren(...state.turns.map((turn) => {
      const row = node("article", "utterance");
      if (turn.owner) row.append(node("p", "owner-line", turn.owner));
      row.append(node("p", "agent-line", turn.agent));
      return row;
    }));
    log.scrollTop = log.scrollHeight;
  }
  function say(message, command = "") {
    state.reply = message;
    state.turns.push({ owner: command, agent: message });
    state.turns = state.turns.slice(-5);
    drawTurns();
    $("receipt-status").textContent = message;
    save();
  }
  function event(item, file, type, title, note, transfer) {
    state.events.unshift({
      id: item.id,
      index: item.files.indexOf(file),
      type,
      title,
      note,
      at: transfer ? file.verified : Date.now(),
      ...(transfer && { transfer }),
    });
    trimEvents();
  }
  function trimEvents() {
    if (state.events.length <= 8192) return;
    for (const row of state.events.splice(8192)) {
      state.historyAfter = Math.max(state.historyAfter || 0, row.at);
    }
  }
  function choose(item, index = item.selected) {
    if (current().id !== item.id || current().selected !== index) {
      state.drafts[scope()] = $("prompt").value;
      preview = null;
    }
    state.selection = item.id;
    item.selected = index;
    $("prompt").value = state.drafts[scope()] ?? "";
    save();
  }
  function drawShelf() {
    const rows = state.items.filter((item) => (
      (filter === "all" ||
        (filter === "movies" ? item.kind === "movie" : item.kind === "series")) &&
      item.title.toLowerCase().includes(query.toLowerCase())
    ));
    const tiles = rows.map((item) => {
      const btn = node("button", "shelf-tile");
      btn.type = "button";
      btn.dataset.item = item.id;
      btn.setAttribute("aria-pressed", String(item.id === state.selection));
      btn.setAttribute("aria-label", `${item.title}, ${kindName(item)}, ${holdings(item)}`);
      const art = node(
        "span",
        "art art-" + (titles.some(([id]) => id === item.id) ? item.id : "custom"),
      );
      art.setAttribute("aria-hidden", "true");
      art.append(node("span", "art-wordmark", item.title));
      const caption = node("span", "tile-caption");
      caption.append(
        node("strong", "tile-title", item.title),
        node("span", "tile-meta", [kindName(item), item.year || "Added by you"].join(" · ")),
      );
      btn.append(art, caption);
      return btn;
    });
    if (!tiles.length) {
      tiles.push(
        node("p", "shelf-empty", query ? `No titles match “${query}”.` : "No titles in this view."),
      );
    }
    $("shelf").replaceChildren(...tiles);
    $("shelf-count").textContent = String(rows.length);
    for (const btn of $("filters").querySelectorAll("[data-filter]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.filter === filter));
    }
  }
  function copyReading(file, now) {
    if (file.local) return { phase: "local", label: "Verified · " + fmtSize(file.size) };
    if (!file.requested) {
      return file.removed
        ? { phase: "removed", label: "Previously removed" }
        : { phase: "wanted", label: "Waiting for a request" };
    }
    const span = requestedTransfer(file);
    if (now < span.from) return { phase: "queued", label: "Queued" };
    if (now >= span.to) return { phase: "verifying", label: "Verifying file" };
    const percent = Math.floor(100 * bytesAt(span, now) / span.bytes);
    return { phase: "downloading", percent, label: "Downloading · " + percent + "%" };
  }
  function publishReading(reading) {
    document.dispatchEvent(
      new CustomEvent("nightshift:copy", {
        detail: { ...reading, scope: scope() },
      }),
    );
  }
  function drawDetail() {
    const item = current(), file = unit();
    const head = node("div", "detail-head");
    head.append(
      node(
        "span",
        "detail-kicker",
        [kindName(item), item.year, item.genre].filter(Boolean).join(" / "),
      ),
      node("h3", "detail-title", item.title),
      node("span", "detail-meta", (item.kind === "series" ? "Season 01 · " : "") + holdings(item)),
    );
    const elements = [head];
    if (item.kind === "series") {
      const grid = node("div", "episode-grid");
      grid.setAttribute("role", "group");
      grid.setAttribute("aria-label", "Season 1 episodes");
      const marks = { local: "✓", removed: "−", working: "↓", wanted: "·" };
      for (const [i, entry] of item.files.entries()) {
        const status = fileState(entry);
        const btn = node("button", "episode");
        btn.type = "button";
        btn.dataset.episode = String(i);
        btn.dataset.state = status;
        btn.setAttribute("aria-label", `Episode ${entry.number}, ${entry.name}, ${status}`);
        btn.setAttribute("aria-pressed", String(i === item.selected));
        btn.append(
          node("span", "episode-number", String(entry.number).padStart(2, "0")),
          node("small", "episode-mark", marks[status]),
        );
        grid.append(btn);
      }
      elements.push(grid);
    }
    const selected = node("div", "selection-head");
    selected.append(
      node(
        "strong",
        "selection-title",
        item.kind === "series" ? `${code(file.number)} · ${file.name}` : "Local copy",
      ),
      node(
        "span",
        "selection-meta",
        copyReading(file, Date.now()).label,
      ),
    );
    elements.push(selected);
    const actions = node("div", "detail-actions");
    if (!file.local) {
      const get = action(
        file.requested ? "Request in progress" : file.removed ? "Get again" : "Get copy",
        "get",
        true,
      );
      get.disabled = Boolean(file.requested);
      actions.append(get);
    }
    if (item.kind === "series") {
      actions.append(
        action(
          item.followed ? "Stop following" : "Follow series",
          item.followed ? "stop following" : "follow",
        ),
      );
      if (state.undo?.id === item.id) actions.append(action("Undo", "undo"));
    }
    if (file.local) actions.append(action("Remove file", "remove file"));
    elements.push(actions);
    if (file.local) {
      const record = node("details", "file-record");
      record.append(
        node("summary", "", "File record"),
        node("code", "", file.path),
        node(
          "p",
          "",
          `Verified ${new Date(file.verified).toLocaleString()} · ${
            fmtSize(file.size)
          } · Demo copy`,
        ),
      );
      elements.push(record);
    }
    if (preview) {
      const removal = node("section", "remove-preview");
      const total = preview.files.reduce((sum, f) => sum + f.size, 0);
      removal.append(
        node(
          "strong",
          "",
          `Remove ${preview.files.length} local ${
            preview.files.length === 1 ? "file" : "files"
          } · ${fmtSize(total)}?`,
        ),
      );
      const list = node("ul", "preview-files");
      preview.files.forEach((entry) => list.append(node("li", "", entry.path)));
      removal.append(
        list,
        action("Cancel", "cancel"),
        action("Confirm removal", "confirm removal"),
      );
      elements.push(removal);
    }
    $("detail").replaceChildren(...elements);
    $("prompt-context").textContent = fileTitle(item, file);
  }
  function drawActivity() {
    const icons = { arrival: "✓", rule: "↻", request: "↓", remove: "−", edit: "✎", add: "+" };
    const rows = state.events.slice(0, 3).map((entry) => {
      const row = node("button", "activity-row");
      row.type = "button";
      row.dataset.eventItem = entry.id;
      row.dataset.index = String(entry.index);
      const mark = node("span", "event-mark", icons[entry.type] ?? "·");
      mark.dataset.type = entry.type;
      mark.setAttribute("aria-hidden", "true");
      const main = node("span", "event-body");
      main.append(
        node("strong", "event-title", entry.title),
        node("span", "event-note", entry.note),
      );
      const time = node("time", "", dateFormat.format(entry.at));
      time.dateTime = new Date(entry.at).toISOString();
      row.append(mark, main, time);
      return row;
    });
    $("activity").replaceChildren(...rows);
    $("feed-count").textContent = String(rows.length);
    const day = new Date().setHours(0, 0, 0, 0);
    if ($("arrivals-count")) {
      $("arrivals-count").textContent = String(
        state.events.filter((e) => e.type === "arrival" && e.at >= day).length,
      );
    }
  }
  function render() {
    const focus = document.activeElement;
    const key = focus?.dataset &&
      Object.entries(focus.dataset).find(([k]) =>
        ["command", "episode", "item", "eventItem"].includes(k)
      );
    const container = focus?.closest("#detail,#shelf,#activity");
    const recordOpen = $("detail").querySelector(".file-record")?.open &&
      $("detail").dataset.scope === scope();
    drawShelf();
    drawDetail();
    drawActivity();
    $("detail").dataset.scope = scope();
    if (recordOpen && $("detail").querySelector(".file-record")) {
      $("detail").querySelector(".file-record").open = true;
    }
    if (container && key) {
      [...container.querySelectorAll("button")].find((b) =>
        b.dataset[key[0]] === key[1] && !b.disabled
      )?.focus({ preventScroll: true });
    }
    const item = current();
    document.dispatchEvent(
      new CustomEvent("nightshift:selection", {
        detail: {
          id: item.id,
          title: item.title,
          kind: item.kind,
          year: item.year,
          genre: item.genre,
          holdings: holdings(item),
          position: state.items.indexOf(item) + 1,
          collectionSize: state.items.length,
          selectedEpisode: item.kind === "series" ? unit().number : null,
        },
      }),
    );
    publishReading(copyReading(unit(), Date.now()));
  }
  function acquire(item, files) {
    const next = files.filter((file) => !file.local && !file.requested);
    if (!next.length) {
      return files.some((file) => file.requested)
        ? "That request is already in progress."
        : `Already on disk. ${holdings(item)}.`;
    }
    for (const file of next) file.requested = Date.now();
    const subject = next.length === 1
      ? fileTitle(item, next[0])
      : `${item.title} · ${next.length} episodes`;
    event(item, next[0], "request", subject, "Request accepted");
    return `${subject} queued. You can keep browsing.`;
  }
  function prepareRemoval(item, files) {
    const local = files.filter((file) => file.local);
    if (!local.length) return "There are no local files in that selection.";
    preview = {
      id: item.id,
      files: local.map((file) => ({
        number: file.number,
        path: file.path,
        size: file.size,
        verified: file.verified,
      })),
    };
    return `Review ${local.length} ${
      local.length === 1 ? "file" : "files"
    } in ${item.title} before confirming removal.`;
  }
  function confirmRemoval() {
    if (!preview || preview.id !== current().id) {
      return "Choose Remove file first to review the selection.";
    }
    const item = current(), frozen = preview.files;
    preview = null;
    const files = frozen.map((p) =>
      item.files.find((f) =>
        f.number === p.number && f.local && f.verified === p.verified && f.path === p.path
      )
    );
    if (files.some((f) => !f)) return "The selection changed. Review the files again.";
    for (const file of files) {
      file.local = false;
      file.removed = true;
    }
    event(
      item,
      files[0],
      "remove",
      item.title,
      `${files.length} local ${files.length === 1 ? "copy" : "copies"} removed`,
    );
    return `Removed ${files.length} ${files.length === 1 ? "file" : "files"} · ${
      fmtSize(files.reduce((sum, f) => sum + f.size, 0))
    }. Delivery history retained.`;
  }
  function follow(want) {
    const item = current();
    if (item.kind !== "series") return "Select a series to change its follow rule.";
    if (want === item.followed) {
      return want ? "Already following this series." : "Future episodes are already opt-in.";
    }
    state.undo = { id: item.id, before: item.followed };
    item.followed = want;
    const note = want ? "Following future episodes" : "Stopped following";
    event(item, unit(), "rule", item.title, note);
    return `${note} · ${item.title}. ${holdings(item)}.`;
  }
  function selectMatch(text) {
    const q = text.toLowerCase();
    const exact = state.items.find((it) => it.title.toLowerCase() === q);
    const matches = state.items.filter((it) => it.title.toLowerCase().includes(q));
    const item = exact || (matches.length === 1 && matches[0]);
    if (!item) {
      return matches.length
        ? "Choose from " + matches.map((it) => it.title).join(", ") + "."
        : `No shelf title matches “${text}”.`;
    }
    choose(item);
    return null;
  }
  // Windows are half-open except for receipts timestamped exactly at the current reading.
  // Transfer minutes count simultaneous downloads once per wall-clock interval.
  function activeTime(intervals) {
    intervals.sort((a, b) => a[0] - b[0]);
    let ms = 0, previousEnd = 0;
    for (const [start, end] of intervals) {
      ms += Math.max(0, end - Math.max(previousEnd, start));
      previousEnd = Math.max(previousEnd, end);
    }
    return ms;
  }
  function statsSubject(item, index) {
    const file = item.files[index];
    return {
      id: item.id,
      index,
      title: item.title,
      kind: item.kind,
      episode: item.kind === "series" ? code(file.number) : null,
      episodeTitle: item.kind === "series" ? file.name : null,
    };
  }
  function statsSnapshot(range = "24h") {
    if (!Object.hasOwn(rangeSpecs, range)) range = "24h";
    const [duration, count] = rangeSpecs[range], end = Date.now(), start = end - duration;
    const width = duration / count;
    const buckets = Array.from({ length: count }, (_, i) => ({
      start: start + i * width,
      end: start + (i + 1) * width,
      bytes: 0,
      transfers: 0,
      activeMs: 0,
    }));
    const intervals = buckets.map(() => []);
    const active = [], recent = [];
    const items = new Map(state.items.map((item) => [item.id, item]));
    let localBytes = 0, totalCopies = 0, localCopies = 0, next = null, hasUnknownTime = false;
    const bucketIndex = (at) => Math.min(count - 1, Math.max(0, Math.floor((at - start) / width)));
    function account(span) {
      if (span.from > end || span.to < start) return;
      if (span.from === span.to) {
        buckets[bucketIndex(span.to)].bytes += span.bytes;
        hasUnknownTime = true;
        return;
      }
      const first = bucketIndex(span.from), last = bucketIndex(span.to);
      for (let i = first; i <= last; i++) {
        const bucket = buckets[i];
        const a = Math.max(span.from, bucket.start), b = Math.min(span.to, bucket.end);
        if (b <= a) continue;
        bucket.bytes += bytesAt(span, b) - bytesAt(span, a);
        intervals[i].push([a, b]);
      }
    }
    for (const item of state.items) {
      item.files.forEach((file, index) => {
        totalCopies++;
        if (file.local) {
          localCopies++;
          localBytes += byteSize(file);
        }
        if (file.requested !== null) {
          const span = requestedTransfer(file);
          const reading = copyReading(file, end);
          const bytes = bytesAt(span, end);
          active.push({
            ...statsSubject(item, index),
            phase: reading.phase,
            bytes,
            totalBytes: span.bytes,
            percent: Math.floor(100 * bytes / span.bytes),
          });
          account(span);
        } else if (!file.local && !next) next = statsSubject(item, index);
      });
    }
    for (const row of state.events) {
      if (row.type !== "arrival" || !row.transfer) continue;
      account(row.transfer);
      if (row.at < start || row.at > end) continue;
      buckets[bucketIndex(row.at)].transfers++;
      const item = items.get(row.id);
      if (item?.files[row.index]) {
        recent.push({
          ...statsSubject(item, row.index),
          at: row.at,
          bytes: row.transfer.bytes,
          activeMs: row.transfer.to - row.transfer.from || null,
        });
      }
    }
    let bytes = 0, transfers = 0, activeMs = 0;
    buckets.forEach((b, i) => {
      b.activeMs = activeTime(intervals[i]);
      bytes += b.bytes;
      transfers += b.transfers;
      activeMs += b.activeMs;
    });
    recent.sort((a, b) => b.at - a.at);
    return {
      range,
      start,
      end,
      bytes,
      transfers,
      activeMs,
      coveragePct: totalCopies ? Math.round(100 * localCopies / totalCopies) : null,
      localCopies,
      totalCopies,
      localBytes,
      buckets,
      active,
      recent,
      next,
      hasUnknownTime,
      partialHistory: start <= (state.historyAfter || 0),
    };
  }
  function invalidateStats() {
    document.dispatchEvent(new CustomEvent("nightshift:stats"));
  }
  window.NightShiftStats = Object.freeze({
    snapshot: statsSnapshot,
    open(id, index) {
      const item = state.items.find((item) => item.id === id);
      if (!Number.isInteger(index) || !item?.files[index]) return false;
      choose(item, index);
      render();
      return true;
    },
    request(id, index) {
      const item = state.items.find((item) => item.id === id);
      const file = item?.files[index];
      if (!Number.isInteger(index) || !file || file.local || file.requested) return false;
      const reply = acquire(item, [file]);
      render();
      say(reply, "Get " + fileTitle(item, file));
      invalidateStats();
      return true;
    },
  });
  function statsAnswer(command) {
    const periods = [
      ["1h", "the past hour", / (?:(?:in|over|for) )?(?:the )?(?:past|last) (?:hour|60 minutes)$/],
      [
        "24h",
        "the past 24 hours",
        / (?:today|(?:(?:in|over|for) )?(?:the )?(?:past|last) (?:day|24 hours))$/,
      ],
      [
        "7d",
        "the past 7 days",
        / (?:this week|(?:(?:in|over|for) )?(?:the )?(?:past|last) (?:week|7 days))$/,
      ],
    ];
    const lower = command.toLowerCase();
    const period = periods.find(([, , suffix]) => suffix.test(lower));
    const question = period ? lower.replace(period[2], "") : lower;
    const [range, label] = period || periods[1];
    let metric;
    if (/^(?:stats|show (?:my |the )?(?:library )?(?:stats|statistics))$/.test(question)) {
      metric = "summary";
    } else if (
      /^how much data (?:did (?:we|i) transfer|(?:has|did) the library transfer|was (?:transferred|received))$/
        .test(question)
    ) {
      metric = "bytes";
    } else if (
      /^how many (?:transfers|deliveries) (?:finished|completed|were (?:completed|verified)|did (?:we|i) (?:finish|complete))$/
        .test(question)
    ) {
      metric = "transfers";
    } else if (
      /^(?:how long were transfers active|how (?:long|many minutes) did (?:the )?transfers take)$/
        .test(question)
    ) {
      metric = "activeMs";
    } else if (
      !period &&
      /^(?:how much|what (?:percentage|percent)) of (?:my|the) library is on disk$/.test(question)
    ) {
      metric = "coverage";
    } else return null;

    const params = new URLSearchParams();
    if (range !== "24h") params.set("range", range);
    if (metric === "transfers" || metric === "activeMs") params.set("metric", metric);
    location.hash = params.size ? "stats?" + params : "stats";
    document.dispatchEvent(new Event("nightshift:showstats"));
    const reading = statsSnapshot(range);
    const copies = `${reading.localCopies} of ${reading.totalCopies} copies`;
    if (metric === "coverage") {
      return reading.totalCopies
        ? `${copies} are on disk (${reading.coveragePct}%), using ${
          fmtSize(reading.localBytes / 1024 ** 3)
        }.`
        : "Your library is empty.";
    }
    const prefix = reading.partialHistory
      ? `From the retained records for ${label}, `
      : `In ${label}, `;
    const deliveries = reading.transfers + (reading.transfers === 1 ? " delivery" : " deliveries");
    if (metric === "transfers") return prefix + `your library verified ${deliveries}.`;
    if (metric === "activeMs") {
      if (reading.hasUnknownTime && !reading.activeMs) {
        return `Transfer duration is unknown for ${label}.`;
      }
      const amount = reading.activeMs > 0 && reading.activeMs < minute
        ? (reading.activeMs / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " s"
        : (reading.activeMs / minute).toLocaleString(undefined, { maximumFractionDigits: 1 }) +
          " min";
      return prefix + "transfers were active for " + (reading.hasUnknownTime ? "at least " : "") +
        amount + ".";
    }
    const size = reading.bytes >= 1024 ** 3
      ? fmtSize(reading.bytes / 1024 ** 3)
      : reading.bytes >= 1024 ** 2
      ? (reading.bytes / 1024 ** 2).toFixed(1) + " MiB"
      : reading.bytes.toLocaleString() + " B";
    const data = prefix + `your library received ${size}`;
    return metric === "summary"
      ? `${data} and verified ${deliveries}. ${copies} are on disk.`
      : data + ".";
  }
  function run(raw) {
    const cmd = raw.trim().replace(/\s+/g, " ").replace(/[?.!]+$/, "").trim();
    if (/^(?:commands|help|\?)$/i.test(raw.trim())) {
      return "Try “Show stats”, “What arrived?”, “Get the missing episodes and follow this series”, “find orbit”, “add movie Blue Hour”, “rename to …” or “remove file”.";
    }
    if (!cmd) return "";
    const stats = statsAnswer(cmd);
    if (stats !== null) return stats;
    let match;
    if (
      /^(?:what (?:has )?arrived(?: recently| today)?|show (?:recent )?arrivals|recent arrivals|what.s new)$/i
        .test(cmd)
    ) {
      const since = / today$/i.test(cmd) ? new Date().setHours(0, 0, 0, 0) : 0;
      const arrivals = state.events.filter((e) => e.type === "arrival" && e.at >= since).slice(
        0,
        3,
      );
      const reports = arrivals.map((e) => {
        const item = state.items.find((i) => i.id === e.id);
        const file = item.files[e.index];
        const label = item.kind === "series"
          ? fileTitle(item, file) + " “" + file.name + "”"
          : item.title;
        return label + (file.local ? " is on disk." : " arrived and was later removed.");
      });
      return reports.join(" ") || "No arrivals recorded yet.";
    }
    if (
      /^(?:show (?:me )?(?:the )?(?:gap|gaps|missing episodes)(?: in this season)?|what(?: is|.s) missing(?: from this season)?|which episodes (?:are missing|do i need))$/i
        .test(cmd)
    ) {
      const item = current();
      if (item.kind === "movie") return item.title + " · " + holdings(item) + ".";
      const gaps = item.files.filter((file) => !file.local);
      if (!gaps.length) return "Every episode in season 1 is on disk.";
      return gaps.map((file) =>
        code(file.number) + " “" + file.name + "”" +
        (file.requested ? " is in progress." : " is missing.")
      ).join(" ");
    }
    if (
      /^(?:get|request|download) (?:the |all |all the )?missing episodes(?:,? (?:and|then) follow (?:this|the) (?:series|show)| and follow it)$/i
        .test(cmd)
    ) {
      const item = current();
      if (item.kind !== "series") return "Select a series first.";
      const request = acquire(item, item.files);
      const rule = follow(true);
      return request + " " + rule;
    }
    if (
      /^(?:show (?:my |the )?(?:shelf|collection|library)|list (?:titles|movies|series)|my shelf)$/i
        .test(cmd)
    ) {
      clearFilter();
      if (/movies$/i.test(cmd)) filter = "movies";
      else if (/series$/i.test(cmd)) filter = "series";
      const visible = state.items.filter((item) =>
        filter === "all" || (filter === "movies" ? item.kind === "movie" : item.kind === "series")
      );
      return visible.map((item) => item.title).join(" · ") || "No titles here yet.";
    }
    if ((match = cmd.match(/^add (?:a )?(?:movie|film)\s+(.+)$/i))) {
      const title = match[1].trim();
      if (title.length > 100) return "Use a title of 100 characters or fewer.";
      const exists = state.items.find((i) => i.title.toLowerCase() === title.toLowerCase());
      if (exists) {
        choose(exists);
        return `${exists.title} is already on your shelf.`;
      }
      const item = {
        id: "own-" + crypto.randomUUID(),
        title,
        kind: "movie",
        year: null,
        genre: "",
        followed: false,
        selected: 0,
        files: [{
          name: title,
          number: 1,
          size: 2.4,
          path: `Movies/${title.replace(/[\\/]/g, "-")}.mkv`,
          local: false,
          removed: false,
          verified: null,
          requested: null,
        }],
      };
      state.items.unshift(item);
      choose(item);
      clearFilter();
      event(item, unit(), "add", title, "Added to shelf");
      return `${title} is on your shelf. Choose Get copy when you want the file.`;
    }
    if ((match = cmd.match(/^(?:find|search(?: for)?)\s+(.+)$/i))) {
      query = match[1];
      filter = "all";
      $("search").value = query;
      const count = state.items.filter((i) =>
        i.title.toLowerCase().includes(query.toLowerCase())
      ).length;
      return `${count} ${count === 1 ? "title matches" : "titles match"} “${query}”.`;
    }
    if (
      /^(?:show (?:my |the )?(?:holdings|status)|what do i have(?: here| in this season)?|how many (?:are )?on disk)$/i
        .test(cmd)
    ) return current().title + " · " + holdings(current()) + ".";
    if ((match = cmd.match(/^(?:open|select|show)\s+(.+)$/i))) {
      const error = selectMatch(match[1]);
      if (error) return error;
      clearFilter();
      return `${current().title} · ${holdings(current())}.`;
    }
    if (/^(?:status|what do i have|what.s on disk|holdings)$/i.test(cmd)) {
      const it = current();
      return `${it.title} · ${holdings(it)}.` +
        (it.kind === "series"
          ? it.followed ? " Following future episodes." : " Future episodes are opt-in."
          : "");
    }
    if ((match = cmd.match(/^rename(?: (?:this|title))? to\s+(.+)$/i))) {
      const name = match[1].trim();
      if (name.length > 100) return "Use a title of 100 characters or fewer.";
      const item = current(), old = item.title;
      item.title = name;
      event(item, unit(), "edit", name, `Renamed from ${old}`);
      return `Display title changed to ${name}. Existing filenames stay the same.`;
    }
    if (
      /^(?:follow(?: this (?:series|show)| series| future episodes)?|follow new episodes)$/i.test(
        cmd,
      )
    ) return follow(true);
    if (/^(?:stop following(?: this (?:series|show))?|unfollow(?: series)?)$/i.test(cmd)) {
      return follow(false);
    }
    if (/^undo$/i.test(cmd)) {
      if (state.undo?.id !== current().id) {
        return "There is no follow change to undo for this title.";
      }
      const before = state.undo.before;
      state.undo = null;
      current().followed = before;
      event(
        current(),
        unit(),
        "rule",
        current().title,
        before ? "Follow restored" : "Follow undone",
      );
      return before
        ? "Following future episodes again."
        : "Follow undone. Future episodes are opt-in.";
    }
    if (/^(?:remove|delete) (?:this |the )?(?:local )?(?:file|copy)$/i.test(cmd)) {
      return prepareRemoval(current(), [unit()]);
    }
    if (/^(?:remove|delete) (?:season|series) files$/i.test(cmd)) {
      return current().kind === "series"
        ? prepareRemoval(current(), current().files)
        : "Select a series first.";
    }
    if (/^confirm removal$/i.test(cmd)) return confirmRemoval();
    if (/^cancel$/i.test(cmd)) {
      const old = preview;
      preview = null;
      return old ? "Removal cancelled. Your files are intact." : "No removal is pending.";
    }
    if (/^get (?:all |the )?missing episodes$/i.test(cmd)) {
      return current().kind === "series"
        ? acquire(current(), current().files)
        : "Select a series first.";
    }
    if (
      (match = cmd.match(
        /^(?:get|restore|download|request)\s+(?:(.+?)\s+)?(?:episode\s*|e|s01e)0*(\d+)(?:\s+again)?$/i,
      ))
    ) {
      if (match[1]) {
        const error = selectMatch(match[1]);
        if (error) return error;
      }
      if (current().kind !== "series") return "Select a series to request an episode.";
      const index = Number(match[2]) - 1;
      if (!current().files[index]) return "That episode is outside this season.";
      choose(current(), index);
      return acquire(current(), [unit()]);
    }
    if (
      /^(?:get|restore|download|request)(?: (?:this|this one|this episode|this movie|it|copy|file))?(?: again)?$/i
        .test(cmd)
    ) return acquire(current(), [unit()]);
    return "Try “help” for the commands available in this local shelf.";
  }
  function clearFilter() {
    filter = "all";
    query = "";
    $("search").value = "";
  }
  function execute(cmd) {
    if (!cmd.trim()) return;
    const message = run(cmd);
    render();
    say(message, cmd);
    invalidateStats();
    document.dispatchEvent(
      new CustomEvent("nightshift:changed", { detail: { command: cmd, reply: message } }),
    );
  }
  function reconcile() {
    const phases = [];
    let completed = false;
    const now = Date.now();
    for (const item of state.items) {
      for (const file of item.files) {
        if (file.requested === null) continue;
        if (now - file.requested < transferDuration) {
          phases.push(item.id + ":" + file.number + ":" + copyReading(file, now).label);
          continue;
        }
        const span = requestedTransfer(file);
        file.verified = file.requested + transferDuration;
        file.requested = null;
        file.local = true;
        file.removed = false;
        completed = true;
        event(item, file, "arrival", fileTitle(item, file), "Verified and filed", span);
        state.reply = `${fileTitle(item, file)} is on disk. ${holdings(item)}.`;
      }
    }
    const signature = phases.join("|");
    if (completed || signature !== phaseSignature) {
      phaseSignature = signature;
      if (completed) {
        say(state.reply);
        render();
      } else if (unit().requested) {
        const reading = copyReading(unit(), now);
        $("detail").querySelector(".selection-meta").textContent = reading.label;
        publishReading(reading);
      }
      invalidateStats();
    }
  }
  $("filters").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-filter]");
    if (btn) {
      filter = btn.dataset.filter;
      drawShelf();
    }
  });
  $("search").addEventListener("input", (event) => {
    query = event.target.value;
    drawShelf();
  });
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.dataset.step) {
      const pos = state.items.indexOf(current());
      const next = (pos + Number(btn.dataset.step) + state.items.length) % state.items.length;
      choose(state.items[next]);
      render();
    } else if (btn.dataset.item || btn.dataset.eventItem) {
      const item = state.items.find((it) => it.id === (btn.dataset.item || btn.dataset.eventItem));
      if (!item) return;
      const index = Number(btn.dataset.index);
      choose(item, item.files[index] ? index : item.selected);
      render();
    } else if (btn.dataset.episode !== undefined) {
      choose(current(), Number(btn.dataset.episode));
      render();
    } else if (btn.dataset.command) execute(btn.dataset.command);
  });
  $("prompt").addEventListener("input", () => {
    state.drafts[scope()] = $("prompt").value;
    save();
  });
  $("command-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const cmd = $("prompt").value.trim();
    if (!cmd) return;
    state.drafts[scope()] = "";
    $("prompt").value = "";
    execute(cmd);
  });
  $("prompt").value = state.drafts[scope()] ?? "";
  drawTurns();
  render();
  reconcile();
  save();
  invalidateStats();
  setInterval(reconcile, 400);
})();
