// The installation-side client has no catalog, provider or shell transport.
import { currentWindow } from "./shared.mjs";
import { ask, go, hidden, top, windowCard } from "./model.mjs";
import { edit, editor } from "./input.mjs";
import { cells, shorten, split, wrap } from "./screen.mjs";
import { artwork } from "./posters.mjs";
import { createPages, ownerActions } from "./owner-pages.mjs";
import { drawHunt, huntKey } from "./hunt.mjs";
import { call, persist } from "./transport.mjs";

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const visible = (t) =>
  String(t ?? "").replace(
    /[\p{Cc}\p{Cf}]/gu,
    (c) => "\\u" + c.codePointAt(0).toString(16).padStart(4, "0"),
  );
function load(path) {
  try {
    const st = Deno.lstatSync(path);
    if (
      !st.isFile || st.uid !== Deno.uid() || st.nlink !== 1 || st.mode & 0o077 || st.size > 65536
    ) throw Error();
    return JSON.parse(Deno.readTextFileSync(path));
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
}
const brief = (text, run, detail = "") => ({ text, run, detail });
const clamp = (value, max) => Math.max(0, Math.min(value, max));
const finished = (value) => ["complete", "rejected"].includes(value?.state);
const reviewedRevision = (s) => s.recovery?.revision ?? s.frame.revision;
export function commands(m, path, name, flush, repaint) {
  const root = path.slice(0, path.lastIndexOf("/"));
  const commandPath = root + "/command.sock", file = root + "/pending-" + name;
  let binding, saved, busy = false, quarantine = false, sequence = 0, forward = [];
  const request = async (op, input = {}) => {
    const original = binding;
    const result = await call(commandPath, { v: 2, op, input });
    if (!original || binding !== original || result?.error) throw Error();
    return result;
  };
  const selected = (id) => windowCard(m.route.window, id ?? m.route.id);
  const fresh = () => binding && currentWindow(m, m.route.window) && m.w >= 48 && m.h >= 14;
  const push = (model) => {
    forward = [];
    const sheet = {
      kind: "Episode",
      phase: "list",
      i: 0,
      scroll: 0,
      items: [],
      lines: [],
      ...model,
      stamp: ++sequence,
    };
    m.stack.push(sheet);
    return sheet;
  };
  const back = () => {
    const prior = top(m);
    if (prior?.kind !== "Episode") return;
    prior.yes = false;
    if (prior.phase === "list" && !prior.help) forward.push(prior);
    m.stack.pop();
  };
  const close = () => {
    while (top(m)?.kind === "Episode") m.stack.pop();
    forward = [];
  };
  const move = (place, id) => {
    close();
    go(m, place, id);
  };
  const panel = (heading, lines = [], items = [], extra = {}) =>
    push({ heading, lines, items: items.filter(Boolean), ...extra });
  const explain = (heading, lines) => panel(heading, lines);
  const form = (heading, lines, label, submit, initial = "") =>
    panel(heading, lines, [], { phase: "edit", ed: editor(initial), submit, label });
  const read = (heading, op, input, show) => {
    const sheet = panel(heading, ["Reading…"], [], { phase: "loading" });
    const run = () => read(heading, op, input, show);
    request(op, input).then((data) => {
      if (top(m) !== sheet) return;
      m.stack.pop();
      try {
        show(data);
        const target = top(m);
        if (target?.kind === "Episode" && target.phase === "list") target.refresh = run;
      } catch {
        explain(heading, ["Incomplete reading. Reopen after checking the service."]);
      }
      repaint();
    }).catch(() => {
      if (top(m) !== sheet) return;
      Object.assign(sheet, {
        phase: "list",
        lines: ["Unavailable · check access and service health."],
        items: [brief("Read again", () => {
          back();
          run();
        })],
      });
      repaint();
    });
  };
  function done(value, frame) {
    const matched = value?.key === frame.key && (!value.op || value.op === frame.op);
    if (!matched) value = { key: frame.key, state: "unknown" };
    if (finished(value)) {
      if (value.state === "complete" && ["messages.put", "titles.request"].includes(frame.op)) {
        // Only consume the exact editor submitted with this key. A parked
        // draft or a later edit may share the same text on another subject.
        const consumed = (s) =>
          s?.submitted === frame.key && s.ed?.value.trim() === frame.input.text?.trim();
        const index = m.stack.findIndex(consumed);
        if (index >= 0) m.stack.splice(index, 1);
        if (consumed(m.draft)) m.draft = null;
        flush();
      }
      try {
        persist(root, file, { binding, last: frame.key });
        saved = { binding, last: frame.key };
      } catch {
        quarantine = true;
      }
    }
    return value;
  }
  function result(value, frame) {
    const state = value?.state || "unknown", info = value?.result ?? {};
    const lines = [frame.op + " · " + state, "Key  " + frame.key];
    if (value?.started) lines.push("Started  " + value.started);
    if (value?.finished) lines.push("Finished  " + value.finished);
    if (!finished(value)) {
      lines.push(
        "Keep this key. Check the original effect before another write.",
        "Leaving this terminal does not cancel a submitted operation.",
      );
    }
    if (info.error) lines.push("Review required · " + info.error);
    if (info.next) lines.push(info.next);
    const choices = state === "complete" ? pages.outcome(frame, info, lines) : [];
    if (state === "rejected" && frame.op === "briefs.save" && frame.input?.revision) {
      choices.push(brief("Compare revisions", () => pages.reconcile(frame.input)));
    }
    if (!finished(value) && saved?.frame?.key === frame.key && !busy) {
      if (
        (info.notRecorded || state === "reserved") &&
        ["messages.put", "titles.request", "arrivals.ack"].includes(frame.op)
      ) {
        choices.push(brief("Review the same key", () => recover(frame.key, "retry")));
      }
      if (info.notRecorded) {
        choices.push(brief("Withdraw if not started", () => recover(frame.key, "withdraw")));
      }
    }
    choices.push(
      brief("Check this key", () => status(frame.key)),
      brief("Operation journal", () => pages.desk("owner.operations")),
    );
    return panel(
      state === "complete"
        ? "Recorded"
        : state === "rejected"
        ? "Not applied"
        : "Awaiting reconciliation",
      lines,
      choices,
    );
  }
  function recover(key, action) {
    if (!m.ownerCommands) return readOnly();
    if (!fresh() || busy || quarantine || saved?.frame?.key !== key) return status(key);
    const { frame, context } = saved;
    const label = action === "withdraw" ? "Withdraw if not started" : "Finish same command";
    const lines = [
      frame.op,
      "Key  " + frame.key,
      action === "withdraw"
        ? "Close this key only if intake has not started. If already started, keep the original result."
        : "The same request may still be in transit. Send the original details with the same key. A completed effect will not run again.",
      ...JSON.stringify(frame.input, null, 2).split("\n"),
    ];
    panel(label, lines, [], {
      phase: "confirm",
      label,
      frame,
      context,
      recovery: { action, revision: m.route.window.revision },
      yes: false,
    });
  }
  function status(key = saved?.frame?.key || saved?.last) {
    if (quarantine) {
      return explain("Session held", [
        "Account, installation or generation changed.",
        "Inspect the old command record before reusing this session.",
      ]);
    }
    if (!key) return pages.desk("owner.operations");
    const frame = saved?.frame?.key === key ? saved.frame : null;
    const context = saved?.context;
    return read("Command status", "operations.status", { key }, (value) => {
      if (frame && saved?.frame?.key === key) value = done(value, frame);
      if (value.state === "historical") return pages.facts("Previous operation", value.result);
      result(
        value,
        frame ? { ...frame, context } : { key, op: value.op || "Operation", input: {} },
      );
    });
  }
  async function send(sheet) {
    if (!m.ownerCommands) return readOnly();
    if (busy || quarantine || !fresh() || m.route.window.revision !== reviewedRevision(sheet)) {
      return;
    }
    if (sheet.recovery ? saved?.frame !== sheet.frame : !!saved?.frame) return;
    const frame = sheet.frame;
    const outgoing = sheet.recovery ? { ...frame, recovery: sheet.recovery } : frame;
    const origin = !sheet.recovery && ["messages.put", "titles.request"].includes(frame.op)
      ? m.stack.findLastIndex((s) => s.submission && s.submission === frame.input.text?.trim())
      : -1;
    try {
      if (
        new TextEncoder().encode(JSON.stringify(outgoing)).length >=
          (sheet.recovery ? 32768 : 32600)
      ) throw Error();
      if (sheet.chatEditor) sheet.chatEditor.submitted = frame.key;
      if (origin > 0) {
        const editor = m.stack[origin - 1];
        if (editor.ed?.value.trim() === frame.input.text.trim()) editor.submitted = frame.key;
      }
      flush();
      const envelope = { binding, frame, context: sheet.context };
      persist(root, file, envelope);
      saved = envelope;
    } catch {
      sheet.note = "Cannot save key. Nothing sent.";
      sheet.yes = false;
      return;
    }
    // After handing off the command, Back must never offer the previous
    // “Nothing sent” menu or an old resolution as a second submission.
    if (origin >= 0) m.stack.splice(origin, m.stack.indexOf(sheet) - origin);
    sheet.phase = "sending";
    sheet.yes = false;
    busy = true;
    sheet.lines = sheet.chatEditor ? ["You", frame.input.text, "Sending…"] : [
      "Saving · reply unconfirmed",
      "Key  " + frame.key,
      "You can detach now. Reattach to check this key.",
    ];
    sheet.scroll = 0;
    const original = binding;
    let value;
    try {
      value = await call(commandPath, outgoing);
    } catch {}
    busy = false;
    if (binding !== original || frame.key !== saved?.frame?.key) return;
    value = done(value, frame);
    if (top(m) === sheet) {
      m.stack.pop();
      if (sheet.chatEditor && value.state === "complete" && value.result?.id) {
        const composer = sheet.chatEditor;
        delete composer.submitted;
        composer.ed = editor();
        m.stack.push(composer);
        followChat(composer, frame.input, value.result.id);
      } else result(value, { ...frame, context: sheet.context });
    } else m.notice = "Check the command journal · : Operations";
    repaint();
  }
  function sendChat(composer, text, subject) {
    if (composer.live) {
      m.notice = "Wait for the current reply";
      return;
    }
    m.notice = "";
    const link = composer.link || {};
    const input = { text, subject, previous: link.previous, parent: link.parent, askAgent: true };
    const sheet = review("Agent", "messages.put", input, [], { chatEditor: composer });
    if (sheet?.frame) void send(sheet);
  }
  function resumeChat(row) {
    const link = { previous: row.id, subject: row.subject };
    const draft = m.draft;
    ask(m, undefined, link);
    if (!draft) followChat(top(m), row, row.id, row);
  }
  function followChat(composer, input, id, reading) {
    const turns = composer.turns ??= [];
    const turn = { user: input.text, agent: "", status: "Waiting for agent…" };
    turns.push(turn);
    if (turns.length > 30) turns.shift();
    composer.link = { previous: id, subject: input.subject };
    composer.ids = [];
    composer.chatId = id;
    composer.chatScroll = 0;
    composer.due = m.now;
    composer.interval = 350;
    let nextRead = Date.now() + 3500, sawDone = false;
    function finish(row) {
      if (!row.reply && !row.retryHold) return false;
      turn.agent = [row.reply?.text, ...(row.reply?.choices || [])].filter(Boolean).join("\n");
      turn.status = row.retryHold ? "Reply failed. Ctrl+T opens retry." : "";
      composer.link = row.state === "question" && !row.answeredBy
        ? { parent: id, subject: input.subject }
        : { previous: id, subject: input.subject };
      delete composer.live;
      flush();
      return true;
    }
    if (reading && finish(reading)) return;
    composer.live = async () => {
      const { event } = await request("messages.progress", { id }).catch(() => ({}));
      if (top(m) !== composer || composer.chatId !== id) return;
      if (event?.text) turn.agent = event.text;
      if (event && !event.done) turn.status = event.phase;
      // Progress is memory-backed. Consult durable state only on completion or a missed event.
      if ((!event?.done || sawDone) && Date.now() < nextRead) return;
      sawDone = !!event?.done;
      nextRead = Date.now() + 4000;
      const row = await request("messages.get", { id });
      if (top(m) !== composer || composer.chatId !== id) return;
      composer.note = "";
      finish(row);
    };
    flush();
  }
  function readOnly() {
    return explain("Read only", [
      "This connection can inspect the library and journal.",
      "No command sent. Ask the operator to enable owner commands.",
    ]);
  }
  function review(label, op, input, lines, extra = {}) {
    if (busy || saved?.frame || quarantine) return status();
    if (!m.ownerCommands) return readOnly();
    if (!fresh()) {
      return explain("Review unavailable", [
        "Wait for a current reading at 48 × 14 or larger. No change sent.",
      ]);
    }
    const frame = {
      v: 2,
      op,
      input,
      key: crypto.randomUUID(),
      ...binding,
      revision: m.route.window.revision,
    };
    return panel(label, lines, [], { phase: "confirm", frame, label, yes: false, ...extra });
  }
  function forget() {
    if (busy || saved?.frame || quarantine) return status();
    const session = panel(
      "Forget session",
      [
        "Remove this terminal’s local draft, position and preferences.",
        "Accepted commands and receipts stay in Swamp.",
      ],
      [],
      { phase: "confirm", label: "Forget and exit", local: true },
    );
    session.commit = () => {
      for (const item of [root + "/client-" + name, file]) {
        try {
          Deno.removeSync(item);
        } catch (e) {
          if (!(e instanceof Deno.errors.NotFound)) {
            return session.note = "Session file unavailable";
          }
        }
      }
      m.forgotten = true;
      m.exit = true;
    };
  }
  function hunt(target, comparison) {
    read(
      "Releases",
      comparison ? "release.edition" : "release.saved",
      comparison ? { key: comparison } : { target },
      (data) => {
        if (!data.hunt || data.hunt.target !== target) throw Error();
        panel("Releases", [], [], {
          phase: "review",
          hunt: true,
          result: data,
          command: { target, key: comparison },
          restriction: data.restriction,
        });
      },
    );
  }
  const pages = createPages({
    m,
    hunt,
    draft: (link) => ask(m, undefined, link),
    flush,
    panel,
    brief,
    form,
    read,
    review,
    sendChat,
    resumeChat,
    selected,
    move,
    status,
    forget,
    explain,
    close,
    request,
    repaint,
  });
  function bind(installation, generation) {
    const changed = binding?.installation !== installation || binding?.generation !== generation;
    binding = { installation, generation };
    if (changed) {
      forward = [];
      pages.syncStats(true);
    }
    try {
      saved = load(file);
      if (saved?.frame) {
        m.intro = null;
        quarantine = saved.binding?.installation !== installation ||
          saved.binding?.generation !== generation ||
          saved.frame?.installation !== installation || saved.frame?.generation !== generation ||
          !uuid.test(saved.frame?.key);
        status();
      } else if (saved && saved.binding?.installation !== installation) saved = undefined;
    } catch {
      quarantine = true;
      status();
    }
  }
  function key(s, k, deliberate, e = {}) {
    if (s.hunt) {
      if (k === "q") {
        m.exit = true;
        return;
      }
      if (k === "v") return status();
      if (k === ":" && !s.help && s.phase !== "confirm") return pages.index();
      if (k === "[" && !s.help) return back();
      const r = s.result, h = r.hunt;
      if (k === "/" && !s.inspect && !s.help && s.phase === "review" && deliberate) {
        if (r.provider === "offline") {
          return explain("Sources unavailable", [
            "Review saved evidence. Fresh queries require the configured protected search.",
          ]);
        }
        const notice = r.provider === "demo"
          ? "Use one synthetic query on each disconnected source."
          : "One metadata query per enabled source, using the protected provider. Source limits apply.";
        return review("Search now", "release.compare", { target: h.target, fresh: true }, [
          h.title,
          h.target,
          notice,
          "Save a comparison for five minutes. No acquisition, new permission or paid inference.",
        ]);
      }
      const valid = () =>
        !!r.key && !s.restriction && fresh() &&
        (!s.reviewRevision || s.reviewRevision === m.route.window.revision);
      const prior = s.phase;
      if (s.restriction && k === "Enter" && !s.inspect && !s.help) {
        return explain("Suggestions only", [
          s.restriction,
          "Use i to compare evidence. No choice was sent.",
        ]);
      }
      huntKey(
        m,
        s,
        k,
        deliberate,
        (command) => {
          if (command.op !== "release.apply" || saved?.frame || quarantine || busy) return status();
          const { target, review, edition, ifMatch, mode, infoHash } = command;
          s.frame = {
            v: 2,
            op: "release.pin",
            input: { target, review, edition, ifMatch, mode, infoHash },
            key: command.key,
            ...binding,
            revision: s.reviewRevision,
          };
          s.hunt = false;
          void send(s);
        },
        status,
        valid,
      );
      if (s.phase === "confirm" && prior !== "confirm") s.reviewRevision = m.route.window.revision;
      if (s.phase !== "confirm") s.reviewRevision = undefined;
      return;
    }
    if (s.phase === "edit" && !s.help) {
      if (k === "Esc") return back();
      if (k === "F1") {
        s.help = true;
        return;
      }
      if (k === "Enter") {
        if (!deliberate) return;
        s.note = "";
        try {
          return s.submit(s.ed.value.trim());
        } catch {
          s.note = "Check this value and try again.";
          return;
        }
      }
      s.note = edit(s.ed, e.key, e.text) ?? "";
      return;
    }
    if (k === "q") {
      m.exit = true;
      return;
    }
    if (k === "?" || k === "F1" || s.help && k === "Esc") {
      s.yes = false;
      s.help = !s.help;
      return;
    }
    if (s.help) return;
    if (k === "Esc" || k === "[" || k === "Left" && s.phase !== "confirm") return back();
    if (k === "]" && forward.length && s.phase === "list") {
      m.stack.push(forward.pop());
      return;
    }
    if (k === ":" && s.phase === "list") return pages.index();
    if (k === "v" && s.phase !== "confirm") return status();
    if (k === "R" && s.refresh) {
      m.stack.pop();
      return s.refresh();
    }
    if (k === "PgDn" || k === "PgUp" || k === "End" || k === "Home") {
      s.scroll = clamp(
        k === "End"
          ? s.end
          : k === "Home"
          ? 0
          : s.scroll + (k === "PgDn" ? 1 : -1) * Math.max(1, s.height - 1),
        s.end,
      );
      s.yes = false;
      return;
    }
    if (s.phase === "confirm") {
      if (!s.local && !m.ownerCommands) {
        s.yes = false;
        if (k === "Enter" || k === "Right") return readOnly();
        return;
      }
      const valid = fresh() && (s.local || reviewedRevision(s) === m.route.window.revision);
      if (k === "Down" || k === "Up" || k === "j" || k === "k") {
        s.scroll = clamp(s.scroll + (["Down", "j"].includes(k) ? 1 : -1), s.end);
        s.yes = false;
        return;
      }
      if (k === "R" && s.frame?.op === "briefs.save" && s.frame.input.revision) {
        s.yes = false;
        return pages.reconcile(s.frame.input);
      }
      if (!valid) {
        s.yes = false;
        s.note = "Reading changed. Go back and review again.";
        return;
      }
      if (k === "Left") {
        s.yes = false;
        return;
      }
      if (!deliberate || s.scroll !== s.end) return;
      if (k === " " && s.check) {
        s.checked = !s.checked;
        s.yes = false;
        return;
      }
      if (k === "Right" && (!s.check || s.checked)) {
        s.yes = true;
        return;
      }
      if (k === "Enter") {
        if (!s.yes) return back();
        if (s.local) return s.commit();
        void send(s);
      }
      return;
    }
    if (s.phase !== "list") return;
    if (k === "Down" || k === "Up" || k === "j" || k === "k" || k === "Tab" || k === "S-Tab") {
      const d = ["Up", "k", "S-Tab"].includes(k) ? -1 : 1;
      if (s.items.length) s.i = (s.i + d + s.items.length) % s.items.length;
      else s.scroll = clamp(s.scroll + d, s.end);
      return;
    }
    if ((k === "Enter" || k === "Right") && deliberate) return s.items[s.i]?.run();
    if (/^[1-5]$/.test(k)) return move(Number(k) - 1);
    if (k === "a") {
      return s.attached && selected(s.attached)
        ? ask(m, s.attached)
        : s.ask
        ? s.ask()
        : pages.ask("", { ids: [] });
    }
    if (k === "t") return pages.desk("history");
  }
  function mouse(s, e) {
    if (s.hunt && !s.help && s.phase === "review" && !s.inspect) {
      if (
        e.button === 0 && e.target?.edition === s.result.hunt.edition &&
        s.result.hunt.rows[e.target.release]
      ) s.i = e.target.release;
      if (e.button === 64 || e.button === 65) key(s, e.button === 64 ? "Up" : "Down", false);
      return;
    }
    if (s.help || s.phase !== "list") return;
    if (e.button === 0 && e.target?.stamp === s.stamp && Number.isInteger(e.target.index)) {
      s.i = e.target.index;
    } else if (e.button === 64 || e.button === 65) key(s, e.button === 64 ? "Up" : "Down", false);
  }
  function tick(now) {
    const s = top(m);
    if (!s?.live || s.fetching || s.help || now < (s.due ??= now + (s.interval || 5000))) return;
    s.fetching = true;
    s.due = now + (s.interval || 5000);
    s.live().catch(() => {
      s.note = "Disconnected · last known events";
    }).finally(() => {
      s.fetching = false;
      if (top(m) === s) repaint();
    });
  }
  return {
    thread: pages.thread,
    actions: ownerActions,
    syncStats: pages.syncStats,
    tick,
    bind,
    draw,
    key,
    mouse,
    desk: pages.desk,
    ask(text, s) {
      if (hidden(m, s.ids).length) return;
      return pages.ask(text, s);
    },
    manage: (id, hunt) => pages.open(id, hunt, true),
    open: pages.open,
    receipt(id) {
      if (saved?.frame || busy || quarantine) return status();
      const item = selected(id);
      if (item?.delivered) return pages.files(item.key, item.delivered);
      if (saved?.last) return status();
      return pages.desk("owner.deliveries");
    },
    get saved() {
      return !!saved;
    },
  };
}

export function draw(screen, m, s) {
  if (s.hunt) return drawHunt(screen, m, s);
  const { w, h } = m, width = w - 4;
  const put = (y, text, role = "") => screen.put(2, y, visible(text), role, width);
  const compact = w < 72;
  put(0, "HOARDARR  ▀▄▀   " + shorten(s.heading, Math.max(10, width - 34)), "ice//1");
  screen.put(
    Math.max(2, w - m.fresh.length - 3),
    0,
    m.fresh,
    m.fresh === "Current" ? "mint" : "warn",
  );
  put(1, "━".repeat(Math.max(0, width)), "edge");
  if (w < 48 || h < 14) {
    s.yes = false;
    put(3, "Enlarge for actions");
    put(h - 1, "Esc Back   q Detach");
    return;
  }
  if (s.help) {
    [
      "Keys",
      "↑ ↓  Move    Enter  Open    Esc  Back",
      "]  Forward    :  Actions    R  Refresh",
      "PgUp / PgDn  Read all evidence",
      "Right then Enter  Confirm a reviewed choice",
      "Left  Return to Back    Space  Check export",
      "v  Check command    t  Threads",
      "q  Detach. Scheduled work continues.",
      "F1 or ?  Close help",
    ].forEach((line, i) => put(2 + i, line, i ? "" : "ice//1"));
    return;
  }
  const items = s.items;
  const listHeight = items.length
    ? Math.min(items.length, Math.max(3, Math.floor((h - 8) * .57)))
    : 0;
  const extra = s.phase === "confirm" ? 3 : s.phase === "edit" ? 2 : items.length ? 2 : 0;
  const height = s.height = Math.max(1, h - 6 - listHeight - extra);
  const posterHeight = s.poster && !m.plain && h >= 22 ? Math.min(7, height - 4) : 0;
  if (posterHeight > 0) artwork(screen, s.poster, 2, 2, Math.min(width, 42), posterHeight);
  const inset = Math.max(0, posterHeight);
  const text = s.lines.flatMap((line) => wrap(visible(line), width));
  s.end = Math.max(0, text.length - height + inset);
  s.scroll = clamp(s.scroll, s.end);
  text.slice(s.scroll, s.scroll + height - inset).forEach((line, i) =>
    put(i + 2 + inset, line, i === 0 ? "ice" : "")
  );
  if (s.end) {
    put(
      2 + height,
      "PgUp / PgDn   " + (s.scroll + 1) + "–" + Math.min(s.scroll + height, text.length) + " of " +
        text.length,
      "lavender",
    );
  }
  if (listHeight) {
    const offset = clamp(s.i - Math.floor(listHeight / 2), items.length - listHeight);
    items.slice(offset, offset + listHeight).forEach(({ text }, i) => {
      const at = i + offset, y = h - 4 - listHeight + i;
      put(
        y,
        (s.i === at ? "›  " : "   ") + shorten(visible(text), width - 4),
        s.i === at ? "edge//1" : "",
      );
      screen.target(1, y, w - 2, 1, { stamp: s.stamp, index: at });
    });
    const active = items[s.i];
    put(
      h - 4,
      (s.i + 1) + "/" + items.length + "  " +
        shorten(visible(active?.detail || active?.text), width - 12),
      "lavender",
    );
  }
  if (s.phase === "edit") {
    const chars = split(s.ed.value),
      left = visible(chars.slice(0, s.ed.pos).join("")),
      right = visible(chars.slice(s.ed.pos).join(""));
    let tail = left;
    if (cells(tail) > width - 6) tail = split(tail).slice(-width + 7).join("");
    while (cells(tail) > width - 6) tail = split(tail).slice(1).join("");
    put(h - 6, s.label, "lavender");
    put(h - 5, "› " + (tail !== left ? "…" : "") + tail + "▌" + right, "ice//1");
  }
  if (s.phase === "confirm") {
    const valid = currentWindow(m, m.route.window) &&
      (s.local || m.ownerCommands && reviewedRevision(s) === m.route.window.revision);
    if (!valid || s.scroll !== s.end) s.yes = false;
    if (s.check) put(h - 6, (s.checked ? "[x] " : "[ ] ") + s.check, "warn");
    put(h - 5, s.yes ? " Back     [ " + s.label + " ]" : "[ Back ]    " + s.label, "edge//1");
    put(
      h - 4,
      !s.local && !m.ownerCommands
        ? "Read only · Esc Back"
        : !valid
        ? s.frame?.op === "briefs.save" && s.frame.input.revision
          ? "Rule may have changed · R Compare revisions"
          : "Reading changed · return for fresh evidence"
        : s.scroll < s.end
        ? "Review all evidence with PgDn"
        : s.check && !s.checked
        ? "Space   Check before confirming"
        : "← → Choose    Enter Confirm",
      "ice",
    );
  }
  put(h - 3, s.note || "", "warn");
  put(
    h - 2,
    s.phase === "edit"
      ? "Enter Review   Esc Back   ^U Clear   F1 Keys"
      : s.phase === "confirm"
      ? "Esc Back   PgDn Evidence   ? Keys   q Detach"
      : listHeight
      ? (compact
        ? "↑↓ Move  Enter Open  Esc Back  ? Keys"
        : "↑↓ Move   Enter Open   Esc Back   ] Forward   : Actions   ? Keys")
      : "↑↓ Scroll   Esc Back   ? Keys   q Detach",
    "ice",
  );
  put(
    h - 1,
    s.phase === "edit"
      ? ""
      : "Session  " + m.sessionName + "    " + (s.phase === "sending" ? "Saving" : "q Detach"),
    "lavender",
  );
}
