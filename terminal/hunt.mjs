import { wrap } from "./screen.mjs";
import { catalogTarget, currentWindow } from "./shared.mjs";

const sorts = ["Policy", "Size", "Seeders", "Source", "Freshness"];
const group = (row) => row?.name.replace(/\.mkv$/i, "").split("-").pop() ?? "?";
const gib = (n) => (n / 1024 ** 3).toFixed(1);
const suffix = (r) => "#" + r.infoHash.slice(-8);
const clean = (t) =>
  String(t).replace(
    /[\p{Cc}\p{Cf}]/gu,
    (c) => "\\u" + c.codePointAt(0).toString(16).padStart(4, "0"),
  );
const expired = (h) => Date.now() >= Date.parse(h.expires) || Date.now() < Date.parse(h.observedAt);
export function huntFrame(c) {
  return c && ["release.review", "release.apply"].includes(c.op) &&
    catalogTarget(c.target);
}
export function checkHunt(r, c) {
  if (
    ["reserved", "rejected"].includes(r.state) ||
    r.state === "accepted" && typeof r.outcome === "string"
  ) return;
  const h = r.hunt;
  if (
    c.op !== "release.review" || r.state !== "review" || h.target !== c.target ||
    h.query !== c.key ||
    !/^[a-f0-9]{64}$/.test(h.ifMatch) || !Number.isFinite(Date.parse(h.expires)) ||
    h.rows.length > 200 ||
    !h.rows.every((x) =>
      /^[a-f0-9]{40}$/.test(x.infoHash) && x.name.length <= 500 && Array.isArray(x.reasons)
    )
  ) throw Error();
}
function order(s, h) {
  const rows = h.rows.filter((x) => !s.filter || !x.reasons.length);
  return rows.sort((a, b) =>
    s.sort === 1
      ? a.sizeBytes - b.sizeBytes
      : s.sort === 2
      ? b.seeders - a.seeders
      : s.sort === 3
      ? a.source.localeCompare(b.source)
      : 0
  );
}
export function huntKey(m, s, k, deliberate, send, status, valid) {
  const h = s.result?.hunt;
  if (k === "Esc") {
    if (s.help || s.phase === "confirm" || s.inspect) {
      Object.assign(s, {
        help: false,
        inspect: false,
        phase: h ? "review" : s.phase,
        yes: false,
        scroll: 0,
      });
    } else m.stack.pop();
    return;
  }
  if (k === "?" || k === "F1" || k === ":") {
    s.help = !s.help;
    s.yes = false;
    return;
  }
  if (s.help) return;
  if (!h) {
    if (k === "v") status();
    if (
      k === "Enter" && deliberate && valid() && (s.phase === "reserved" || s.phase === "absent") &&
      s.command.op === "release.apply"
    ) void send(s.command);
    return;
  }
  const rows = order(s, h), b = h.rows[s.i];
  if (s.inspect || s.phase === "confirm") {
    if (k === "Down" || k === "PgDn") {
      s.scroll = Math.min(s.end, s.scroll + (k === "Down" ? 1 : m.h - 8));
    }
    if (k === "Up" || k === "PgUp") {
      s.scroll = Math.max(0, s.scroll - (k === "Up" ? 1 : m.h - 8));
      s.yes = false;
    }
    if (s.inspect || !deliberate || !valid() || expired(h)) return;
    if (k === "Right" && s.scroll === s.end) s.yes = true;
    if (k === "Left") s.yes = false;
    if (k === "Enter") {
      if (!s.yes) {
        s.phase = "review";
        return;
      }
      const { installation, generation } = s.command;
      void send({
        v: 2,
        key: crypto.randomUUID(),
        op: "release.apply",
        installation,
        generation,
        target: h.target,
        review: h.query,
        edition: h.edition,
        ifMatch: h.ifMatch,
        mode: s.mode,
        ...(["choose", "switch"].includes(s.mode) ? { infoHash: b.infoHash } : {}),
      });
    }
    return;
  }
  if (k === "/" && valid() && deliberate) {
    return void send({ ...s.command, key: crypto.randomUUID(), fresh: true });
  }
  if (k === "s") s.sort = ((s.sort ?? 0) + 1) % sorts.length;
  if (k === "f") {
    s.filter = !s.filter;
    if (s.filter && b?.reasons.length && h.recommendation) {
      s.i = h.rows.findIndex((r) => r.infoHash === h.recommendation);
    }
    if (s.filter && !h.recommendation) s.filter = false;
  }
  if (k === " " && b) s.anchor = b.infoHash;
  if (k === "i" && b) {
    s.inspect = true;
    s.scroll = 0;
    s.end = 0;
  }
  const delta = { Up: -1, Down: 1, j: 1, k: -1, Home: -200, End: 200, PgUp: -20, PgDn: 20 }[k];
  if (delta && rows.length) {
    s.i = h.rows.indexOf(rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(b) + delta))]);
  }
  if (!deliberate || !valid() || expired(h)) return;
  const mode = k === "l" && h.current
    ? "automatic"
    : h.blocker
    ? null
    : k === "h" && !h.active
    ? "hold"
    : k === "Enter" && b && !b.reasons.length
    ? h.active ? "switch" : "choose"
    : null;
  if (mode) Object.assign(s, { phase: "confirm", yes: false, mode, scroll: 0 });
}

export function drawHunt(screen, m, s) {
  const { w, h: height } = m, r = s.result, h = r?.hunt;
  const put = (y, t, role = "") => screen.put(1, y, clean(t), role, w - 2);
  const narrow = w < 76 || height < 22;
  put(0, "HOARDARR  ▀▄▀   " + (m.installed ? "" : "Demo / ") + "Releases   " + m.fresh, "ice");
  if (w < 48 || height < 14) {
    s.yes = false;
    put(3, "Enlarge for actions");
    put(height - 1, "Esc Back   q Quit");
    return;
  }
  put(1, "━".repeat(w - 2), "edge");
  const footer = (keys, more = "Esc Back   : Actions   ? Keys   q Detach") => {
    put(height - 2, keys, "ice");
    put(height - 1, more, "ice");
  };
  if (s.help) {
    [
      "Releases · keyboard and actions",
      m.installed ? "/ Review search sources and cost" : "/ Search offline sources now · $0",
      "Up Down Move   PgUp PgDn Page   s Sort",
      "f Eligible only   Space Compare as A",
      "i All reasons and variants · arrows scroll",
      "h Hold for my choice   l Let Hoardarr choose",
      "Enter Review   Right then Enter Confirm",
      "v Check saved key   Esc Return",
    ].forEach((t, i) => put(i + 2, t));
    return footer("? Close keys");
  }
  if (!h) {
    const message = {
      checking: "Checking saved key",
      sending: "Saving · reply unconfirmed",
      unknown: "Unknown · hold for reconciliation",
      reserved: "Reserved · hold for reconciliation",
      conflict: "Key conflict",
      denied: "New controls disabled",
      quarantine: "Binding changed",
      absent: "Key absent · review again",
    }[s.phase] ?? r?.outcome ?? "Evidence changed · refresh";
    [message, "Key " + s.command.key, "New automation · suggestions only"].flatMap((t) =>
      wrap(t, w - 3)
    ).forEach((t, i) => put(i + 3, t, "ice"));
    const retry = (s.phase === "reserved" || s.phase === "absent") &&
      s.command.op === "release.apply";
    return footer(retry ? "v Check key   Enter Retry same key" : "v Check key");
  }
  const stale = expired(h) || !currentWindow(m, m.route.window) ||
    s.reviewRevision && m.route.window?.revision !== s.reviewRevision;
  if (stale) s.yes = false;
  const rows = order(s, h),
    b = h.rows[s.i],
    a = h.rows.find((x) => x.infoHash === (s.anchor ?? h.recommendation)) ?? b;
  const pos = rows.indexOf(b), page = Math.floor(pos / 20);
  put(2, h.title, "ice//1");
  const stamp = h.observedAt ? h.observedAt.slice(11, 19) + " UTC" : "Saved";
  if (s.phase === "confirm" || s.inspect) {
    const label = {
      automatic: "Let Hoardarr choose",
      hold: "Hold for my choice",
      switch: "Switch to " + group(b),
      choose: "Use " + group(b) + " once",
    }[s.mode];
    const picking = ["choose", "switch"].includes(s.mode);
    const lines = s.inspect
      ? [
        "A · " + a.name,
        a.infoHash,
        "B · " + b.name,
        b.infoHash,
        ...b.variants.map((x) => x.source + " · " + x.seeders + "/" + (x.leechers ?? "?") + " S/L"),
        b.reasons.join(" · ") || "Eligible",
        "Maximum " + h.maxBytes + " bytes",
        "Observed " + h.observedAt,
      ]
      : [
        label + " · " + h.target,
        "Before · " + (h.active || h.current || h.prior[0]?.name || "No transfer"),
        ...(picking
          ? [
            b.name,
            b.infoHash,
            b.source + " · " + h.observedAt,
            "Estimate " + b.sizeBytes + " bytes · reserve twice plus 1048576 scratch",
            "Keep " + h.floor + " bytes free · " + h.attemptsLeft + " attempts left",
            h.active
              ? "Retain " + h.retained + " bytes separately · start at zero"
              : "Lock this attempt · ask if stalled",
          ]
          : [
            s.mode === "automatic"
              ? "Release this instruction · allow policy selection"
              : "Block selection and submission · no add",
          ]),
        h.claims.length + " shared requests",
        ...h.claims,
      ];
    const text = lines.flatMap((t) => wrap(clean(t), w - 3));
    s.end = Math.max(0, text.length - height + 7);
    s.scroll = Math.min(s.scroll, s.end);
    if (s.scroll < s.end) s.yes = false;
    text.slice(s.scroll, s.scroll + height - 7).forEach((t, i) => put(i + 3, t));
    if (!s.inspect) {
      put(
        height - 4,
        stale
          ? "Stale · review again"
          : s.yes
          ? "  Back    [ " + label + " ]"
          : "[ Back ]    " + label,
        "edge//1",
      );
    }
    return footer(
      s.inspect || s.scroll < s.end ? "↑↓ Inspect · PgDn More" : "←→ Choose   Enter Confirm",
    );
  }
  if (!h.sources) {
    put(4, "Dated shortlist · historical only", "edge");
    if (!h.prior.length) put(5, "No saved candidates");
    h.prior.forEach((x, i) => {
      if (height < 18) put(5 + i, x.selectedAt.slice(0, 10) + " " + x.name);
      else {
        put(5 + i * 2, x.selectedAt);
        put(6 + i * 2, x.name);
      }
    });
    put(height - 6, "Choice · " + (h.current || "Automatic selection"));
    put(height - 5, h.blocker || "New automation · suggestions only");
    if (m.installed) {
      put(
        height - 4,
        r.provider === "offline" ? "Protected sources unavailable" : "/ Search sources now · " +
          (r.provider === "demo" ? "offline · $0" : "protected metadata"),
        "ice",
      );
      return footer("i Evidence after a search   Esc Back");
    }
    put(height - 4, "/ Search sources now · offline · $0", "ice");
    return footer("h Hold for my choice   l Let Hoardarr choose");
  }
  put(
    3,
    "Hunt · " + Object.values(h.sources).filter(Boolean).length + " of " +
      Object.keys(h.sources).length + " sources" +
      (h.sources.Coast === false
        ? " · Coast timed out"
        : Object.values(h.sources).includes(false)
        ? " · partial"
        : "") +
      (narrow ? "" : "   " + stamp),
    "edge",
  );
  put(
    4,
    sorts[s.sort ?? 0] + " · " + rows.length + " shown · " + (h.rows.length - rows.length) +
      " hidden" + (h.truncated ? " · capped 200" : "") + " · p" + (page + 1),
    "ice",
  );
  const count = Math.min(20, Math.max(2, height - 17)),
    begin = Math.min(Math.max(page * 20, pos - count + 1), pos);
  if (!narrow) put(5, "    Release            Video    GiB   Source     S/L    Decision", "ice");
  const first = narrow ? 5 : 6;
  rows.slice(begin, Math.min(begin + count, (page + 1) * 20)).forEach((x, i) => {
    const star = x.infoHash === h.recommendation;
    const name = group(x), sl = x.seeders + "/" + (x.leechers ?? "?");
    const decision = star
      ? "Agent pick"
      : x.reasons.length > 1
      ? x.reasons.length + " failures"
      : x.reasons[0] || "Eligible";
    const title = (x === b ? "› " : "  ") + (star ? "* " : "  ") +
      (narrow
        ? name
        : ((x.name.includes("WEBRip") ? "WEBRip" : /web[.-]?dl/i.test(x.name) ? "WEB-DL" : "?") +
          " · " + name).padEnd(19) +
          (x.name.match(/\d+p/)?.[0] ?? "?").padEnd(8));
    put(
      first + i,
      title + " " + gib(x.sizeBytes) + "  " + x.source.padEnd(8) + " " + sl.padEnd(7) + decision,
      x === b ? "edge//1" : "",
    );
    screen.target(1, first + i, w - 2, 1, { release: h.rows.indexOf(x), edition: h.edition });
  });
  if (b) {
    const y = height - (narrow ? 7 : 10);
    for (const [i, x] of [a, b].entries()) {
      put(
        y + i,
        (i ? "B  " : "A  ") + (narrow ? group(x) : x.name) + " " + suffix(x),
        i ? "ice" : "",
      );
    }
    const delta = (a.sizeBytes - b.sizeBytes) / 1024 ** 3;
    put(
      y + 2,
      (delta > 0 ? "B saves " + delta.toFixed(1) + " GiB · " : "") + b.seeders + " seeders · " +
        (b.reasons.join(", ") || "Eligible"),
    );
    if (!narrow) {
      put(
        y + 4,
        h.active
          ? (h.retained ? "Stalled · " : "Active · ") + h.retained / 1048576 +
            " MiB · retain separately · start B at zero"
          : "No transfer yet · " + (h.current ?? "selection remains automatic"),
      );
      put(y + 5, "━━╸ Agent ╺━━━━━━━━━━▀▄▀━━━━━━━━━━━━━━", "edge");
    }
  }
  put(
    height - 4,
    stale
      ? "Expired or stale · refresh before choosing"
      : s.restriction || h.blocker || "Space Compare A · i Checks · h Hold · l Unlock",
    "ice",
  );
  return footer(
    "↑↓ Move   s Sort   f Filter   / New hunt",
    s.restriction
      ? "i Evidence   Esc Back   : Actions   ? Keys"
      : "Enter Preview   Esc Back   : Actions   ? Keys",
  );
}
