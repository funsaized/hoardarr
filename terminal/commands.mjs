import { call, persist } from "./transport.mjs";
import { checkHunt, drawHunt, huntFrame, huntKey } from "./hunt.mjs";
import { catalogTarget, currentWindow } from "./shared.mjs";
import { go, hidden, windowCard } from "./model.mjs";
import { wrap } from "./screen.mjs";

const text = "Get Fixture S01E02";
const uuid = /^[0-9a-f-]{36}$/;
const hash = /^[0-9a-f]{64}$/;
const target =
  /^(?:[me]-[1-9]\d{0,15}|review-tracked-[a-f0-9]{32}-episodes|tracked-[a-f0-9]{32}-status)$/;
const curator = (c) => c && ["curator.compose", "curator.review", "curator.apply"].includes(c.op);
const library = (c) =>
  curator(c) || c && ["library.review", "library.apply"].includes(c.op) && target.test(c.target);
const printable = (t) =>
  String(t).replace(
    /[\p{Cc}\p{Cf}]/gu,
    (c) => "\\u" + c.codePointAt(0).toString(16).padStart(4, "0"),
  );
const safe = (v) => typeof v === "string" && /^[ -~]{1,500}$/.test(v);
const canonical = (o) =>
  JSON.stringify(
    o,
    (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
        : v,
  );

export function commands(m, path, name, flush, repaint) {
  if (!name || !/^[\w-]{1,40}$/.test(name)) throw Error("Name the command session");
  const root = path.slice(0, path.lastIndexOf("/"));
  const file = root + "/command-" + name;
  try {
    if (Deno.lstatSync(file).isFile) m.intro = null;
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  const lock = Deno.openSync(file + ".lock", { create: true, write: true, mode: 0o600 });
  if (!lock.tryLockSync(true)) throw Error("Choose a separate command session");
  let binding, saved, unresolved = false, active, busy = false;
  const show = () => {
    if (active && m.stack.includes(active)) return active;
    active = { kind: "Episode", phase: "checking", i: 0, scroll: 0 };
    m.stack.push(active);
    return active;
  };
  function valid() {
    return currentWindow(m, m.route.window) && m.w >= 48 && m.h >= 14;
  }
  function verify(r, c) {
    if (r.v !== 2 || r.key !== c.key || !uuid.test(c.key)) throw Error();
    if (["absent", "denied", "unknown", "conflict"].includes(r.state)) return;
    if (canonical(r.command) !== canonical(c) || !hash.test(r.digest)) throw Error();
    if (huntFrame(c)) return checkHunt(r, c);
    if (library(c)) {
      if (
        r.changes !== undefined && (c.op !== "curator.apply" || r.state !== "rejected" ||
          !Array.isArray(r.changes) || r.changes.length > 32 ||
          !r.changes.every((line) => typeof line === "string" && line.length <= 512))
      ) throw Error();
      if (
        r.collection &&
        (!Array.isArray(r.collection) || !r.collection.length || r.collection.length > 20 ||
          !r.collection.every((t) => catalogTarget(t, true)))
      ) throw Error();
      if (
        r.archive &&
        (!["queued", "running", "cancelled", "completed", "needs-review"].includes(
          r.archive.status,
        ) ||
          !Number.isSafeInteger(r.archive.removed) || r.archive.removed < 0)
      ) throw Error();
      if (
        r.state === "review" &&
        (c.op === "library.review" ||
          curator(c) && Array.isArray(r.slots) && r.slots.length === r.library.choices.length &&
            r.slots.every((v) => hash.test(v))) &&
        hash.test(r.library.ifMatch) &&
        Number.isFinite(Date.parse(r.library.expires)) && r.library.lines.length <= 1000 &&
        r.library.lines.every((t) => typeof t === "string" && t.length <= 4096) &&
        r.library.choices.length <= 100 && r.library.choices.every((t) =>
          typeof t === "string" && t.length <= 128
        )
      ) return;
      if (
        ["reserved", "rejected"].includes(r.state) ||
        (r.state === "accepted" && typeof r.outcome === "string")
      ) return;
      throw Error();
    }
    if (
      r.state === "review" && r.review.candidates.length === 2 &&
      r.review.candidates.every((v) =>
        safe(v.title) && v.title.length <= 26 &&
        Number.isSafeInteger(v.tmdbId) && Number.isInteger(v.year)
      )
    ) return;
    if (r.state === "reserved" || r.state === "rejected") return;
    if (!/^r-[a-f0-9]{64}$/.test(r.requestId)) throw Error();
    if (r.state === "accepted") return;
    const f = r.receipt;
    if (
      r.state !== "complete" || !/^e-\d+$/.test(r.subject) || !safe(f.path) ||
      !safe(f.verifiedAt) ||
      !Number.isSafeInteger(f.bytes) || !hash.test(f.sha256) || !hash.test(f.manifest)
    ) throw Error();
  }
  async function send(command, status = false, preference) {
    if (busy) return;
    const sheet = show(), owner = binding;
    Object.assign(sheet, {
      hunt: huntFrame(command),
      sort: 0,
      filter: false,
      anchor: null,
      inspect: false,
      library: library(command),
      command,
      help: false,
      exported: false,
      result: null,
      phase: status ? "checking" : "sending",
      yes: false,
      scroll: 0,
    });
    busy = unresolved = true;
    try {
      const { key, installation, generation } = command;
      if (!status) {
        flush();
        persist(root, file, command);
        saved = command;
      }
      const r = await call(
        root + "/command.sock",
        status ? { v: 2, key, installation, generation, op: "command.status" } : command,
      );
      if (owner !== binding) throw Error();
      verify(r, command);
      unresolved = !["review", "accepted", "complete", "rejected"].includes(r.state);
      const prefix = { plus: "+ ", minus: "- ", undo: "undo " }[preference];
      const selected = prefix
        ? r.library?.choices.findIndex((label) => label.startsWith(prefix))
        : 0;
      if (command.op === "curator.apply" && r.state === "accepted") {
        if (r.outcome === "+ The Snow Line") m.route.seed = m.seed = "m-4001";
        if (
          ["forget The Snow Line", "Forget all taste", "- The Snow Line", "undo The Snow Line"]
            .includes(r.outcome)
        ) m.route.seed = m.seed = undefined;
      }
      Object.assign(sheet, { phase: r.state, result: r, i: Math.max(0, selected || 0) });
    } catch {
      sheet.phase = "unknown";
    } finally {
      busy = false;
      repaint();
    }
  }
  function status() {
    if (!saved || busy) return;
    if (saved.installation !== binding.installation || saved.generation !== binding.generation) {
      show().phase = "quarantine";
      return;
    }
    void send(saved, true);
  }
  function bind(installation, generation) {
    binding = { installation, generation };
    try {
      const st = Deno.lstatSync(file);
      if (!st.isFile || st.uid !== Deno.uid() || st.mode & 0o077 || st.size > 32768) throw Error();
      const candidate = JSON.parse(Deno.readTextFileSync(file));
      if (
        !uuid.test(candidate.key) || !uuid.test(candidate.installation) ||
        !uuid.test(candidate.generation) ||
        !(huntFrame(candidate) || library(candidate) || candidate.op === "episode.review" ||
          (candidate.op === "episode.get" &&
            safe(candidate.input.candidate.title) && candidate.input.candidate.title.length <= 26 &&
            Number.isSafeInteger(candidate.input.candidate.tmdbId) &&
            Number.isInteger(candidate.input.candidate.year)))
      ) {
        throw Error();
      }
      saved = candidate;
      unresolved = true;
      m.intro = null;
      status();
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) {
        unresolved = true;
        show().phase = "quarantine";
      }
    }
  }
  function desk(section, id, preference) {
    if (unresolved) return status();
    if (!binding || !valid()) return m.notice = "Need Current and 48x14 for review";
    const row = windowCard(m.route.window, id), target = row?.key || row?.id;
    if (section === "taste" && !/^m-[1-9]\d*$/.test(target)) return m.notice = "Select a film";
    void send(
      {
        v: 2,
        ...binding,
        key: crypto.randomUUID(),
        op: "curator.review",
        section,
        ...section === "taste" ? { target } : {},
      },
      false,
      preference,
    );
  }
  function ask(value, draft) {
    if (unresolved) return status();
    if (!binding) return m.notice = "Waiting for identity";
    if (value !== text || m.route.marks.length) {
      if (!valid() || !value.trim()) return m.notice = "Need Current and text for review";
      const ids = draft.ids;
      if (
        hidden(m, ids).length || ids.length > 7 ||
        m.route.marks.length && canonical(ids) !== canonical(m.route.marks)
      ) {
        return m.notice = "Review visible marks first · limit 7";
      }
      const subjects = ids.map((id) => windowCard(m.route.window, id)?.key || id);
      if (!subjects.every((t) => /^m-[1-9]\d*$/.test(t))) {
        return m.notice = "Choose a visible movie";
      }
      if (
        draft.labels &&
        ids.some((id, i) => draft.labels[i] !== windowCard(m.route.window, id)?.title)
      ) {
        return m.notice = "Selection changed · review again";
      }
      void send({
        v: 2,
        ...binding,
        key: crypto.randomUUID(),
        op: "curator.compose",
        input: {
          version: 2,
          text: value,
          subjects,
          seed: draft.seed,
          query: draft.query || "",
          filter: draft.filter || "",
          short: !!draft.short,
          second: !!draft.second,
          revision: draft.gen ?? 0,
        },
      });
      return;
    }
    if (!valid()) return m.notice = "Need Current and 48x14 for review";
    void send({
      v: 2,
      ...binding,
      op: "episode.review",
      key: crypto.randomUUID(),
      input: { text },
    });
  }
  function manage(id, hunt = false) {
    if (unresolved) return status();
    const row = windowCard(m.route.window, id);
    const subject = row?.key || row?.id;
    if (!binding || !valid()) return m.notice = "Need Current and 48x14 for review";
    if (!target.test(subject)) return m.notice = "Choose one movie, episode or open case";
    if (hunt && catalogTarget(subject)) {
      return void send({
        v: 2,
        ...binding,
        op: "release.review",
        target: subject,
        fresh: false,
        key: crypto.randomUUID(),
      });
    }
    if (hunt) return m.notice = "Resolve identity before hunting";
    if (m.route.marks.length) return m.notice = "Clear marks · review one item";
    void send({
      v: 2,
      ...binding,
      op: "library.review",
      target: subject,
      key: crypto.randomUUID(),
    });
  }
  function key(s, k, deliberate) {
    if (s.hunt && k !== "q" && (!busy || k === "Esc")) {
      return huntKey(m, s, k, deliberate, send, status, valid);
    }
    if (k === "Esc") {
      m.stack.pop();
      return;
    }
    if (k === "q") {
      m.exit = true;
      return;
    }
    if (busy) return;
    if (k === "?" || k === "F1") {
      s.yes = false;
      s.help = !s.help;
      return;
    }
    if (s.help) return;
    if (s.library) {
      const r = s.result?.library;
      if (k === "Down" || k === "PgDn") {
        s.scroll = Math.min(s.end, s.scroll + (k === "Down" ? 1 : Math.max(1, m.h - 9)));
      }
      if (k === "Up" || k === "PgUp") {
        s.scroll = Math.max(0, s.scroll - (k === "Up" ? 1 : Math.max(1, m.h - 9)));
      }
      if (s.phase !== "review" && s.phase !== "confirm") {
        if (k === "v" || k === "Enter") status();
        return;
      }
      if (
        s.result?.collection && valid() && deliberate && s.phase === "review" &&
        s.scroll === s.end &&
        Date.parse(r.expires) > Date.now() && (k === "v" || k === "Enter" && !r.choices.length)
      ) {
        const refine = s.command.section === "refine";
        go(m, 1);
        Object.assign(m.route, {
          collection: s.result.collection,
          seed: refine ? m.seed : undefined,
          q: refine ? "Mystery + another genre · 89 min max" : "Different lineup",
          refinement: refine,
        });
        return;
      }
      if (!r?.choices.length || !valid() || !deliberate || Date.parse(r.expires) <= Date.now()) {
        return;
      }
      if (s.phase === "review") {
        if (k === "Tab") s.i = (s.i + 1) % r.choices.length;
        if (k === "Enter" && s.scroll === s.end) {
          Object.assign(s, { phase: "confirm", yes: false, exported: false });
        }
        return;
      }
      const remove = r.choices[s.i] === "Remove local copy",
        hold = r.choices[s.i] === "Get once · hold Radio Salt";
      if (k === " " && (remove || hold)) {
        s.exported = !s.exported;
        s.yes = false;
      }
      if (k === "Right" && (!(remove || hold) || s.exported) && s.scroll === s.end) s.yes = true;
      if (k === "Left" || s.scroll !== s.end) s.yes = false;
      if (k === "Enter") {
        if (!s.yes) {
          s.phase = "review";
          return;
        }
        if (curator(saved)) {
          if (saved.op === "curator.compose" && hidden(m).length) return;
          void send({
            v: 2,
            ...binding,
            key: crypto.randomUUID(),
            op: "curator.apply",
            review: saved.key,
            choice: s.i,
            ifMatch: s.result.slots[s.i],
          });
        } else if (!m.route.marks.length && (!remove || s.exported)) {
          void send({
            v: 2,
            ...binding,
            key: crypto.randomUUID(),
            op: "library.apply",
            target: saved.target,
            review: saved.key,
            choice: s.i,
            ifMatch: r.ifMatch,
            ...(remove ? { exportConfirmed: true } : {}),
          });
        }
      }
      return;
    }
    if (s.phase === "review") {
      if (k === "Down") s.i = 1;
      if (k === "Up") s.i = 0;
      if (k === "Enter" && deliberate && valid()) {
        const r = s.result.review;
        s.next = {
          v: 2,
          ...binding,
          key: crypto.randomUUID(),
          op: "episode.get",
          target: r.target,
          slot: 0,
          ifMatch: r.ifMatch,
          input: {
            resolutionId: saved.key,
            evidence: r.evidence,
            candidate: r.candidates[s.i],
            selection: { scope: "episode", season: 1, episode: 2 },
          },
        };
        s.phase = "confirm";
        s.yes = false;
      }
    } else if (s.phase === "confirm") {
      if (k === "Right" && deliberate && valid()) s.yes = true;
      if (k === "Left") s.yes = false;
      if (k === "Enter" && deliberate) {
        if (!s.yes) {
          s.phase = s.retry ? "absent" : "review";
          return;
        }
        if (valid() && !m.route.marks.length && s.next.generation === binding.generation) {
          void send(s.next);
        } else s.yes = false;
      }
    } else if (k === "Enter" && deliberate && ["absent", "reserved"].includes(s.phase) && valid()) {
      if (saved.op === "episode.review") void send(saved);
      else Object.assign(s, { next: saved, phase: "confirm", retry: true, yes: false });
    } else if (k === "Enter" || k === "v") status();
    else if (k === "Down") s.scroll++;
    else if (k === "Up") s.scroll = Math.max(0, s.scroll - 1);
  }
  return {
    draw: episodeSheet,
    desk,
    manage,
    bind,
    ask,
    status,
    receipt(id) {
      const row = windowCard(m.route.window, id);
      if (unresolved || saved && (!row?.recent || saved.op === "episode.get")) return status();
      return manage(id);
    },
    key,
    lock,
    get saved() {
      return !!saved;
    },
  };
}

export function episodeSheet(screen, m, s) {
  if (s.hunt) return drawHunt(screen, m, s);
  const { w, h } = m, r = s.result;
  const put = (y, t, role = "") => screen.put(2, y, t, role, w - 4);
  put(
    0,
    "HOARDARR  ▀▄▀   Demo / " +
      (curator(s.command) ? "Personal curator" : s.library ? "Library" : "Episode") + "   " +
      m.fresh,
    "ice",
  );
  put(1, "━".repeat(w - 4), "edge");
  if (w < 48 || h < 14) {
    s.yes = false;
    put(3, "Enlarge for actions");
    put(h - 1, "Esc Back   q Quit");
    return;
  }
  if (s.library) return librarySheet(put, m, s);
  put(3, text, "ice");
  let lines = [], keys = "Enter Check key";
  if (s.help) {
    lines = [
      "Up / Down   Compare years or scroll",
      "Enter       Review the selected episode",
      "Right       Move from Back to Get once",
      "Enter       Confirm the named choice",
      "v           Check the saved key",
      "?           Return",
    ];
  } else if (s.phase === "review") {
    lines = [
      "Two series match. Choose the year.",
      "",
      ...r.review.candidates.map((c, i) => (s.i === i ? "› " : "  ") + c.year + "   " + c.title),
    ];
    keys = "↑↓ Year   Enter Review";
  } else if (s.phase === "confirm") {
    const c = s.next.input.candidate;
    if (!currentWindow(m, m.route.window)) s.yes = false;
    lines = [
      "Review   " + c.title + " (" + c.year + ")",
      "Series " + c.tmdbId + "   S01E02 only   No follow",
      "One simulated download · size unknown",
      "",
      s.yes ? "  Back     [ Get once ]" : "[ Back ]     Get once",
    ];
    keys = "←→ Choose   Enter Confirm";
  } else if (["accepted", "complete"].includes(s.phase)) {
    const f = r.receipt;
    lines = [
      f
        ? "Verified   " + r.subject + "   " + f.bytes + " bytes"
        : "Accepted · waiting for delivery",
      "Request " + r.requestId,
      "Key " + r.key,
      ...(f
        ? [f.verifiedAt, "Library / " + f.path, "SHA-256", f.sha256, "Manifest", f.manifest]
        : []),
    ];
    keys = "↑↓ Scroll   Enter Check key";
  } else {
    const labels = {
      checking: "Checking saved key",
      sending: "Saving · reply unconfirmed",
      denied: "Command disabled or unavailable",
      absent: "Key absent · Enter to review retry",
      reserved: "Reserved · Enter to review recovery",
      unknown: "Unknown · hold for reconciliation",
      quarantine: "Binding changed · key quarantined",
      conflict: "Key conflict · hold for reconciliation",
      rejected: r?.reason === "chosen"
        ? "Already chosen on another terminal"
        : r?.reason === "expired"
        ? "Review expired · Ask again"
        : "Choice changed · Ask for fresh review",
    };
    lines = [labels[s.phase] || labels.unknown];
  }
  const rows = lines.flatMap((line) => wrap(line, w - 4));
  s.scroll = Math.min(s.scroll, Math.max(0, rows.length - h + 7));
  rows.slice(s.scroll, s.scroll + h - 7).forEach((line, i) =>
    put(
      5 + i,
      line,
      line.startsWith("Verified")
        ? "mint"
        : line.includes("[") || line.startsWith("›")
        ? "edge//1"
        : "",
    )
  );
  put(h - 2, keys, "ice");
  put(h - 1, "Esc Back   ? Keys   q Detach", "ice");
}

function librarySheet(put, m, s) {
  const r = s.result, review = r?.library;
  const { w, h } = m, height = h - 9;
  const action = review?.choices[s.i],
    remove = action === "Remove local copy",
    hold = action === "Get once · hold Radio Salt";
  const labels = {
    sending: "Saving · reply unconfirmed",
    checking: "Checking saved key",
    unknown: "Unknown · hold for reconciliation",
    reserved: "Reserved · inspect before recovery",
    conflict: "Key conflict · hold for reconciliation",
    quarantine: "Binding changed · key quarantined",
    rejected: "Evidence changed or expired · review again",
    denied: "New controls disabled",
    absent: "Key absent · inspect before retry",
  };
  put(2, printable(s.command.target || s.command.section || "Owner") + " · " + s.phase, "ice");
  const lines = s.help
    ? [
      curator(s.command)
        ? "Down / PgDn   Inspect choices and evidence"
        : "Down / PgDn   Inspect all files and hashes",
      "Tab   Change action",
      "Enter   Review from Back",
      "Space   Confirm checked export",
      "Right then Enter   Confirm choice",
      "v   Check key after sending",
      "?   Return",
    ]
    : review
    ? review.lines
    : [
      r?.archive
        ? "Archive " + r.archive.status + " · " + r.archive.removed + " bytes removed"
        : r?.outcome || labels[s.phase],
      ...(r?.changes ?? []),
      "Key " + s.command.key,
      r?.requestId ? "Request " + r.requestId : "",
      r?.archiveId ? "Archive " + r.archiveId : "",
    ];
  const rows = lines.flatMap((line) => wrap(printable(line), w - 4));
  s.end = Math.max(0, rows.length - height);
  s.scroll = Math.min(s.scroll, s.end);
  rows.slice(s.scroll, s.scroll + height).forEach((line, i) => put(i + 3, line));
  const bottom = s.scroll === s.end;
  if (
    !currentWindow(m, m.route.window) || !bottom || s.help ||
    Date.parse(review?.expires) <= Date.now()
  ) s.yes = false;
  if (!s.help && action) {
    if (s.phase === "confirm") {
      if (hold) put(h - 6, (s.exported ? "[x]" : "[ ]") + " Hold for my choice", "warn");
      if (remove) {
        put(h - 6, (s.exported ? "[x]" : "[ ]") + " I exported and checked these files", "warn");
      }
      put(h - 5, s.yes ? " Back   [ " + action + " ]" : "[ Back ]   " + action, "edge//1");
    } else put(h - 5, (s.i + 1) + "/" + review.choices.length + " · " + action, "edge//1");
  }
  put(
    h - 4,
    s.help
      ? "? Return"
      : !bottom
      ? "↓ PgDn · more evidence"
      : !action
      ? review
        ? s.result.collection ? "Enter Open results   Esc Back" : "No action available · Esc Back"
        : "v Check key"
      : Date.parse(review.expires) <= Date.now()
      ? "Expired · Esc for fresh review"
      : s.phase === "confirm"
      ? (remove || hold ? "Space Check   " : "") + "←→ Choose   Enter Confirm"
      : "Tab Action   Enter Review" + (r?.collection ? "   v Browse" : " "),
    "ice",
  );
  put(h - 2, "↑↓ Scroll   Esc Back   ? Keys   q Detach", "ice");
}
