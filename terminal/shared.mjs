// A route owns its cached window, never the connection. Late pages cannot change
// another route or an editor. At most two subscriptions (list and Find) per PTY.
import {
  draftLink,
  forgetCards,
  liveDisplay,
  paintReserve,
  remember,
  rows,
  sourceAge,
} from "./model.mjs";
import { editor } from "./input.mjs";

const views = ["tonight", "explore", "library", "queue", "review"];
const sorts = ["delivery", "title", "title-desc"];
export const catalogTarget = (token, movies = false) =>
  typeof token === "string" && /^[me]-[1-9]\d{0,15}$/.test(token) &&
  (!movies || token[0] === "m") && Number.isSafeInteger(Number(token.slice(2)));
const safe = /^[a-zA-Z0-9:-]{1,128}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const clean = (s) =>
  typeof s === "string" &&
  s.length <= 512 &&
  !/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(s);
function observed(s) {
  if (typeof s !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(s)) return false;
  const time = Date.parse(s);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === s.slice(0, 19);
}
function valid(row) {
  return (
    row &&
    safe.test(row.id) &&
    typeof row.id === "string" &&
    clean(row.title) &&
    clean(row.label) &&
    (row.evidence === undefined || clean(row.evidence)) &&
    (row.recent === undefined || row.recent === true) &&
    row.label.length <= 120 &&
    typeof row.phase === "string" && safe.test(row.phase) &&
    (row.subtitle === undefined || clean(row.subtitle)) &&
    (row.key === undefined || (typeof row.key === "string" && safe.test(row.key))) &&
    (row.year == null || Number.isSafeInteger(row.year)) &&
    (row.delivered === undefined ||
      (Number.isFinite(Date.parse(row.delivered)) && clean(row.delivered))) &&
    (row.hash === undefined || (typeof row.hash === "string" && /^[a-f0-9]{40}$/.test(row.hash)))
  );
}
const catalogDisplay = 20000 - paintReserve;
function observedSince(frame, prior) {
  const age = Date.now() - Date.parse(frame.observedAt);
  const start = age < 0 ? -Infinity : performance.now() - age;
  // A duplicate sample or a second page is still the original observation.
  return frame.observedAt === prior?.observedAt ? Math.min(prior.since ?? start, start) : start;
}
// A saved route and a Find preview each have their own source observation.
// Neither inherits the other window's lease or survives a write fence.
function confirmedWindow(m, p, lifetime) {
  if (!p || m.shared.status || m.shared.revoked || p.freshness !== "current") return false;
  const age = sourceAge(Date.parse(p.observedAt), p.since);
  return (
    age >= 0 && age < lifetime &&
    p.evidence === m.shared.evidence &&
    (!m.shared.revision || p.revision === m.shared.revision)
  );
}
export function currentWindow(m, p) {
  return confirmedWindow(m, p, catalogDisplay);
}
export function freshness(m) {
  const h = m.shared,
    p = m.route.window;
  if (!p) return h.status || "Checking";
  const state = h.status ||
    (p.freshness === "historical" ? "Historical" : currentWindow(m, p) ? "Current" : "Stale");
  if (state === "Current") return state;
  const stamp = p.observedAt.startsWith(new Date().toISOString().slice(0, 10))
    ? p.observedAt.slice(11, 19) + "Z"
    : p.observedAt.slice(0, 10);
  return state + " " + stamp;
}
export function attach(m, path, name, repaint, now) {
  const root = path.slice(0, path.lastIndexOf("/"));
  const st = Deno.lstatSync(root);
  if (
    !st.isDirectory ||
    st.uid !== Deno.uid() ||
    st.mode & 0o077 ||
    Deno.realPathSync(root) !== root ||
    (name && !/^[\w-]{1,40}$/.test(name))
  ) {
    throw Error("Expected a private terminal socket and a simple session name");
  }
  const h = (m.shared = { samples: new Map(), status: "Checking", evidence: 0 });
  m.readyAt = Infinity;
  let socket,
    retry,
    debounce,
    expiry,
    saveTimer,
    connected,
    stopped,
    boot,
    binding,
    seq = 0;
  let list,
    preview,
    delay = 100,
    pendingText;
  const file = name && root + "/client-" + name;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!binding || !file || m.forgotten) return;
    const { place, id, marks, q, sort, filter, strip } = m.route;
    const draft = m.stack.findLast((s) => s.kind === "Ask") || m.draft;
    const tmp = file + "." + Deno.pid;
    try {
      Deno.writeTextFileSync(
        tmp,
        JSON.stringify({
          binding,
          preferences: m.installed
            ? { zone: m.zone, mode: m.mode, theme: m.theme, ascii: m.ascii, plain: m.plain }
            : undefined,
          place,
          id,
          marks,
          q,
          sort,
          filter,
          seed: m.seed,
          collection: m.route.collection,
          refinement: m.route.refinement,
          strip,
          shelf: m.route.shelf,
          activeOnly: !!m.route.activeOnly,
          queueLine: m.route.queueLine,
          draft: draft &&
            {
              value: draft.ed.value,
              pos: draft.ed.pos,
              ids: draft.ids,
              link: draft.link,
              submitted: draft.submitted,
              labels: draft.labels,
              seed: draft.seed,
              gen: draft.gen,
              query: draft.query,
              filter: draft.filter,
              short: draft.short,
              second: draft.second,
            },
        }),
        { createNew: true, mode: 0o600 },
      );
      Deno.renameSync(tmp, file);
    } catch {
      m.notice = "Session could not be saved";
    }
  }
  function restore() {
    if (!file) return;
    try {
      const info = Deno.lstatSync(file);
      if (!info.isFile || info.mode & 0o077 || info.uid !== Deno.uid() || info.size > 65536) return;
      const r = JSON.parse(Deno.readTextFileSync(file));
      if (
        r.binding !== binding ||
        !Number.isInteger(r.place) ||
        !views[r.place] ||
        !sorts[r.sort] ||
        !Array.isArray(r.marks) ||
        !r.marks.every((id) => safe.test(id)) ||
        (r.id && !safe.test(r.id)) ||
        !clean(r.q ?? "") ||
        !clean(r.filter)
      ) {
        return;
      }
      if (m.installed && r.preferences) {
        const { mode, theme, ascii, plain, zone } = r.preferences;
        if (typeof zone === "string" && zone.length <= 120) {
          try {
            new Intl.DateTimeFormat("en", { timeZone: zone });
            m.zone = zone;
          } catch {}
        }
        if (["Still", "Skip", "Always"].includes(mode) && !m.modeOverride) m.mode = mode;
        if (["inherit", "dark", "light"].includes(theme)) m.theme = theme;
        if (ascii === true) m.ascii = true;
        if (plain === true) m.plain = true;
      }
      if (m.commands && !m.installed && r.seed === "m-4001") m.seed = m.route.seed = r.seed;
      Object.assign(m.route, {
        place: r.place,
        ...(m.commands && r.place === 1 && Array.isArray(r.collection) && r.collection.length > 0 &&
            r.collection.length <= 20 && r.collection.every((v) => catalogTarget(v, true))
          ? { collection: r.collection, refinement: r.refinement === true }
          : {}),
        id: r.id,
        marks: r.marks,
        q: r.q,
        filter: r.filter,
        sort: r.sort,
        strip: !!r.strip,
        shelf:
          r.place === 2 && m.commands && /^(?:shows|s-[1-9]\d{0,15}(?::\d{1,6})?)$/.test(r.shelf)
            ? r.shelf
            : undefined,
        activeOnly: r.place === 3 && !!r.activeOnly,
        queueLine: Number.isSafeInteger(r.queueLine) && r.queueLine >= 0 ? r.queueLine : undefined,
      });
      m.intro = null;
      if (
        r.draft &&
        r.draft.ids.every((id) => safe.test(id)) &&
        typeof r.draft.value === "string" &&
        !/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(r.draft.value)
      ) {
        const ed = editor(r.draft.value);
        if (Number.isSafeInteger(r.draft.pos) && r.draft.pos >= 0 && r.draft.pos <= ed.pos) {
          ed.pos = r.draft.pos;
        }
        const d = r.draft;
        const link = draftLink(d.link);
        if (d.link !== undefined && (!link || d.ids.length)) {
          m.notice = "Draft context invalid · no message sent";
          return;
        }
        m.draft = {
          kind: "Ask",
          ed,
          ids: d.ids,
          link,
          submitted: typeof d.submitted === "string" && /^[a-f0-9-]{36}$/.test(d.submitted)
            ? d.submitted
            : undefined,
          labels: Array.isArray(d.labels) && d.labels.every(clean) ? d.labels : undefined,
          seed: !m.installed && d.seed === "m-4001" ? d.seed : undefined,
          gen: Number.isSafeInteger(d.gen) ? d.gen : 0,
          query: clean(d.query) ? d.query : "",
          filter: clean(d.filter) ? d.filter : "",
          short: d.short === true,
          second: d.second === true,
        };
      }
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) m.notice = "Session unavailable";
    }
  }
  function send(obj) {
    socket.send(JSON.stringify({ v: 2, ...obj }) + "\n");
  }
  function cancel(slot) {
    if (slot && connected) send({ op: "cancel", queryId: slot.id });
  }
  function open(route, view, q, offset, anchor) {
    const id = crypto.randomUUID();
    const query = { view, sort: sorts[route.sort ?? 1], q, offset, anchor, limit: 30 };
    if (view === "explore" && route.collection) query.collection = route.collection;
    if (view === "library" && route.shelf) query.shelf = route.shelf;
    if (view === "queue" && route.activeOnly) query.activeOnly = true;
    send({ op: "read", queryId: id, consistency: "available", query });
    return {
      route,
      id,
      q,
      activeOnly: !!route.activeOnly,
      sort: route.sort,
      offset,
      lastAnchor: anchor,
    };
  }
  let editing = false;
  function sync(edit = false) {
    if (edit && file && binding) {
      // A sustained stream of input must not postpone saving indefinitely.
      // Flush when leaving Ask, including a park or review.
      const active = m.stack.at(-1)?.kind === "Ask";
      if (editing && !active) save();
      else if (active) saveTimer ??= setTimeout(save, 120);
      else {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 120);
      }
      editing = active;
    }
    const r = m.route,
      field = m.stack.findLast((s) => s.kind === "Find"),
      term = field?.ed.value.trim();
    m.ready = !!r.window || !!r.show;
    if (r.window && list?.route !== r) {
      remember(r.window.items, m);
      timers();
    }
    if (!connected) return;
    if (!r.show) {
      const at = r.window?.ids.indexOf(r.id) ?? -1;
      const page = at < 0 ? (r.window?.offset ?? 0) : Math.floor((r.window.start + at) / 30) * 30;
      if (
        list?.route !== r ||
        list.sort !== r.sort || list.activeOnly !== !!r.activeOnly ||
        r.jump !== undefined ||
        (!list.pending && page !== list.offset)
      ) {
        cancel(list);
        list = open(
          r,
          views[r.place],
          r.q || "",
          r.jump ?? page,
          r.jump === undefined ? r.id : undefined,
        );
        list.pending = true;
        list.jump = r.jump;
        list.origin = r.id;
        delete r.jump;
      }
    } else {
      cancel(list);
      list = null;
    }
    if (preview && (preview.q !== term || preview.route !== field)) {
      cancel(preview);
      preview = null;
    }
    if (term !== pendingText || (!preview && term && !debounce)) {
      clearTimeout(debounce);
      debounce = null;
      pendingText = term;
      if (term && term.length <= 300) {
        debounce = setTimeout(() => {
          debounce = null;
          if (connected) preview = open(field, "explore", term, 0);
        }, 80);
      }
    }
  }
  function timers() {
    clearTimeout(expiry);
    const remaining = (p) => catalogDisplay - sourceAge(Date.parse(p?.observedAt), p?.since);
    const delays = [
      remaining(m.route.window),
      remaining(preview?.route.window),
      ...[...h.samples.values()].map((s) => liveDisplay - sourceAge(s.time, s.since)),
    ];
    const next = Math.min(...delays.filter((ms) => ms > 0));
    if (Number.isFinite(next)) {
      expiry = setTimeout(
        () => {
          timers();
          repaint();
        },
        Math.ceil(next),
      );
    }
  }
  function receive(f) {
    if (
      f.v !== 2 || !uuid.test(f.boot) || !Number.isSafeInteger(f.throughSeq) || f.throughSeq < 0
    ) throw Error();
    if (f.kind === "ready" && !connected) {
      if (
        !uuid.test(f.installation) || !uuid.test(f.generation) ||
        !["paged", "session"].includes(f.reader) || typeof f.reset !== "boolean"
      ) throw Error();
      h.evidence++;
      h.revision = undefined;
      h.confirmedAt = h.fencedThrough = -Infinity;
      h.revoked = false;
      const identity = f.installation + "/" + f.generation;
      if (binding && binding !== identity) {
        Object.assign(m, {
          history: [],
          stack: [],
          route: { place: 0, marks: [], sort: 0, filter: "" },
          draft: null,
        });
        h.samples.clear();
        forgetCards();
        repaint();
      }
      const initial = !binding;
      const changed = binding !== identity;
      binding = identity;
      if (initial && !m.stack.length && !m.gen) restore();
      // A replacement host can disable writes on the same generation.
      if (m.owner) {
        m.ownerCommands = f.ownerCommands === true;
        m.ownerAsk = f.ownerAsk === true;
        for (const sheet of m.stack) if (sheet.phase === "confirm") sheet.yes = false;
      }
      if (changed) m.commands?.bind(f.installation, f.generation);
      h.paged = f.reader === "paged";
      connected = true;

      boot = f.boot;
      seq = f.throughSeq;
      delay = 100;
      sync(initial && !!(m.stack.length || m.gen));
      return;
    }
    // Only events advance the cursor. A page cannot stand in for a lost
    // invalidation, and replaying an event cannot release a write fence.
    const event = f.kind === "catalog" || f.kind === "live";
    if (!connected || f.boot !== boot || f.throughSeq !== seq + Number(event)) throw Error();
    seq = f.throughSeq;
    send({ op: "ack", boot, seq });
    if (f.kind === "heartbeat") return;
    if (f.kind === "catalog") {
      if (f.invalidated !== undefined && f.invalidated !== true) throw Error();
      h.revoked = !!f.invalidated;
      if (f.invalidated) {
        h.evidence++;
        // A later catalog event permits a new reading. It cannot promote
        // the same pre-invalidation source observation to Current again.
        h.fencedThrough = h.confirmedAt;
        for (const slot of [list, preview]) {
          const page = slot?.route.window;
          if (page?.freshness === "current") page.freshness = "stale";
        }
        repaint();
      }
      return;
    }
    if (!["page", "delta", "unavailable", "live"].includes(f.kind)) throw Error();
    if ((f.kind === "live" || f.kind === "page") !== (f.samples !== undefined)) throw Error();
    const slot = f.kind === "live"
      ? undefined
      : [list, preview].find((s) => s && s.id === f.queryId);
    if (!slot && f.kind !== "live") return;
    if (f.samples) {
      if (!Array.isArray(f.samples) || f.samples.length > 64) throw Error();
      const next = new Map();
      for (const s of f.samples) {
        if (
          !/^[a-f0-9]{40}$/.test(s.hash) ||
          next.has(s.hash) ||
          (s.status !== undefined && !["downloading", "seeding", "paused"].includes(s.status)) ||
          (s.seed !== undefined && typeof s.seed !== "boolean") ||
          !Number.isSafeInteger(s.bytes) ||
          !Number.isSafeInteger(s.total) ||
          s.total <= 0 ||
          s.bytes < 0 ||
          s.bytes > s.total ||
          !observed(s.observedAt)
        ) {
          throw Error();
        }
        const old = h.samples.get(s.hash);
        if (old && old.time > Date.parse(s.observedAt) && old.time <= Date.now()) {
          next.set(s.hash, old);
          continue;
        }
        let pulse = old?.pulse;
        if (
          old && s.observedAt !== old.observedAt && s.total === old.total && s.bytes > old.bytes &&
          !m.ssh && m.mode !== "Still"
        ) pulse = m.pulse = now();
        next.set(s.hash, {
          ...s,
          pulse,
          time: Date.parse(s.observedAt),
          since: observedSince(s, old),
          percent: Math.floor((100 * s.bytes) / s.total),
        });
      }
      h.samples = next;
    }
    if (f.kind !== "live") {
      const r = slot.route;
      if (f.kind === "unavailable") {
        if (r.window?.freshness === "current") r.window.freshness = "stale";
        if (slot === list) h.status = r.window ? "Stale" : "Unavailable";
        else r.error = true;
        repaint();
        return;
      }
      if (
        (f.recovery !== undefined && !clean(f.recovery)) ||
        !uuid.test(f.revision) ||
        !observed(f.observedAt) ||
        !["current", "historical", "stale"].includes(f.freshness) ||
        ![f.total, f.offset, f.titles, f.unread, f.transfers, f.decisions].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        )
      ) {
        throw Error();
      }
      // A live tick or duplicate page after a fence cannot revalidate a
      // window. Only the service's catalog publication can release it.
      const observedAt = Date.parse(f.observedAt);
      if (
        f.freshness === "current" && (
          h.revoked || observedAt <= h.fencedThrough || observedAt > Date.now() ||
          (confirmedWindow(m, r.window, 20000) && observedAt < Date.parse(r.window.observedAt))
        )
      ) throw Error();
      let items;
      if (f.kind === "page") {
        if ([f.previous, f.items, f.next].some((a) => !Array.isArray(a) || a.length > 30)) {
          throw Error();
        }
        items = [...f.previous, ...f.items, ...f.next];
      } else if (
        f.kind === "delta" &&
        slot.base?.revision === f.base &&
        Array.isArray(f.order) &&
        Array.isArray(f.items) &&
        f.order.length <= 90 &&
        f.items.length <= 90
      ) {
        const changed = new Set(f.items.map((x) => x.id));
        if (changed.size !== f.items.length || f.items.some((x) => !f.order.includes(x.id))) {
          throw Error();
        }
        const map = new Map([...slot.base.items, ...f.items].map((x) => [x.id, x]));
        items = f.order.map((id) => map.get(id));
      } else throw Error();
      const start = Math.max(0, f.offset - 30),
        ids = items.map((x) => x?.id);
      if (
        f.offset % 30 || f.offset > Math.max(0, f.total - 1) ||
        items.length !== Math.min(f.total, f.offset + 60) - start ||
        new Set(ids).size !== ids.length ||
        !items.every(valid) || (f.pin && !valid(f.pin)) || (f.lead && !valid(f.lead))
      ) {
        throw Error();
      }
      // Never allow an older checkpoint to overwrite a newer dated window.
      if (
        r.window &&
        f.freshness !== "current" &&
        Date.parse(f.observedAt) < Date.parse(r.window.observedAt)
      ) {
        if (slot === list) h.status = f.freshness === "historical" ? "Historical" : "Stale";
        slot.base = { revision: f.revision, items };
        repaint();
        return;
      }
      slot.base = { revision: f.revision, items };
      remember(f.pin ? [...items, f.pin] : items, m);
      if (f.freshness === "current") {
        h.revision = f.revision;
        h.confirmedAt = Math.max(h.confirmedAt, observedAt);
      }
      r.window = {
        ...f,
        items,
        ids,
        start,
        q: slot.q,
        evidence: h.evidence,
        since: observedSince(f, r.window),
      };
      slot.offset = f.offset;
      slot.pending = false;
      if (slot === list) {
        h.status = "";
        m.ready = true;
        const jump = slot.jump;
        delete slot.jump;
        if (jump !== undefined && slot.origin === r.id) {
          r.id = ids[Math.max(0, Math.min(ids.length - 1, jump - start))];
        } else if (!r.id) r.id = rows(m)[0];
        else if (!ids.includes(r.id) && slot.lastAnchor !== r.id && f.pin?.id !== r.id) {
          // The pointer may have moved locally since the subscription opened.
          slot.lastAnchor = r.id;
          list.sort = undefined;
        }
      } else r.error = false;
    }
    timers();
    repaint();
  }
  async function connect() {
    if (stopped) return;
    const controller = new AbortController();
    let conn,
      alarm,
      pending = 0,
      writes = Promise.resolve();
    const destroy = () => {
      clearTimeout(alarm);
      if (controller.signal.aborted) return;
      controller.abort();
      conn?.close();
    };
    function watchdog(ms) {
      clearTimeout(alarm);
      alarm = setTimeout(destroy, ms);
    }
    const encoder = new TextEncoder();
    socket = {
      destroy,
      send(text) {
        if (controller.signal.aborted) return;
        if (++pending > 64) return destroy();
        // Serialize partial writes and keep failures local to this connection.
        writes = writes
          .then(async () => {
            let data = encoder.encode(text);
            while (data.length && !controller.signal.aborted) {
              data = data.subarray(await conn.write(data));
            }
            pending--;
          })
          .catch(destroy);
      },
    };
    try {
      watchdog(5000);
      conn = await Deno.connect({ transport: "unix", path, signal: controller.signal });
      if (controller.signal.aborted) {
        conn.close();
        return;
      }
      send({ op: "subscribe", resume: boot ? { boot, seq } : undefined });
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let buf = new Uint8Array(16384),
        used = 0;
      for (;;) {
        const n = await conn.read(buf.subarray(used));
        if (n === null) break;
        let start = 0;
        const chunk = buf.subarray(0, used + n);
        for (let end = chunk.indexOf(10, used); end !== -1; end = chunk.indexOf(10, start)) {
          receive(JSON.parse(decoder.decode(chunk.subarray(start, end))));
          if (connected) watchdog(31000);
          start = end + 1;
        }
        used = chunk.length - start;
        if (start) buf.copyWithin(0, start, chunk.length);
        if (used === buf.length) {
          if (used >= 1048576) throw Error("Oversized reply");
          const next = new Uint8Array(used * 2);
          next.set(buf);
          buf = next;
        }
      }
    } catch {
      // Discard the stream on framing, transport or handshake failure.
    } finally {
      destroy();
      if (!stopped) {
        connected = false;
        list = preview = null;
        clearTimeout(debounce);
        debounce = null;
        h.status = binding ? "Reconnecting" : "Unavailable";
        repaint();
        retry = setTimeout(connect, delay);
        delay = Math.min(1200, delay * 2);
      }
    }
  }
  return {
    start: connect,
    save,
    sync,
    close() {
      stopped = true;
      save();
      clearTimeout(expiry);
      clearTimeout(retry);
      clearTimeout(debounce);
      socket?.destroy();
    },
  };
}
