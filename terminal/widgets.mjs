import { artwork } from "./posters.mjs";
import { filmGrid } from "./layout.mjs";
import { cells, shorten } from "./screen.mjs";
import { movie, reading, state, title, top, windowCard } from "./model.mjs";

export const hot = "edge//1",
  cold = "shadow",
  selected = "sky/ice/1";
export function frame(s, x, y, w, h, label, note = "", lit = true) {
  const edge = lit ? hot : cold;
  s.put(x, y, "╭" + "─".repeat(w - 2) + "╮", edge);
  s.put(x, y + h - 1, "╰" + "─".repeat(w - 2) + "╯", edge);
  for (let i = 1; i < h - 1; i++) {
    s.put(x, y + i, "│", edge);
    s.put(x + w - 1, y + i, "│", edge);
  }
  if (note) s.put(x + w - cells(note) - 4, y, " " + note + " ", "ice");
  s.put(x + 2, y, " " + shorten(label, w - 8 - cells(note)) + " ", lit ? "sky/edge/1" : "ice");
}
export function keycaps(s, y, x = 0, end = s.w) {
  if (s.options.ascii) return;
  const line = s.rows[y].slice(x, end).join("");
  for (let match of line.matchAll(/(?:^ *|  +)(\S+)(?= )/gu)) {
    let k = match[1];
    if (k.length > 7) continue;
    let start = match.index + match[0].length - k.length;
    s.put(x + cells(line.slice(0, start)), y, k, "sky/ice/1");
  }
}
export function gauge(
  s,
  x,
  y,
  width,
  ratio,
  phase = -1,
  colors = ["violet", "edge", "rose", "sun"],
) {
  const units = Math.max(0, Math.min(width * 8, Math.floor(width * ratio * 8)));
  const whole = units >> 3;
  const peak = phase >= 0 && phase < 1 ? phase * (whole + 4) - 2 : -10;
  for (let i = 0; i < width; i++) {
    let c = i < whole ? "█" : i === whole && units % 8 ? " ▏▎▍▌▋▊▉"[units % 8] : "░";
    let d = Math.abs(i - peak);
    let color = c === "░" ? cold : d < 1 ? "glint" : d < 2 ? "ice" : colors[
      Math.min(colors.length - 1, Math.floor((i * colors.length) / Math.max(1, whole)))
    ];
    s.put(x + i, y, c, color);
  }
}
export function progress(s, m, x, y, width, percent, animate, pulse) {
  const start = m.shared ? pulse : m.pulse;
  const phase = animate && Number.isFinite(start) && m.mode !== "Still" && !m.ssh
    ? (m.now - start) / 480
    : -1;
  gauge(s, x, y, width, percent / 100, phase);
  s.put(x + width + 1, y, percent + "%", "ice//1");
}
export function pipeline(s, m, x, y, w) {
  const d = m.d;
  const labels = w >= 48
    ? ["Choose", "Receive", "Seed", "Copy", "Verify"]
    : w >= 36
    ? ["Pick", "Get", "Seed", "Copy", "Check"]
    : ["Pick", "Get", "Seed", "Copy", "OK"];
  let pos = !d.pin ? 0 : d.stage < 3 ? 1 : d.stage === 3 ? 2 : d.stage < 5 || d.block ? 3 : 4;
  const gap = Math.min(12, Math.floor((w - labels[4].length - 2) / 4));
  labels.forEach((name, i) => {
    let done = i < pos || !!d.receipt,
      now = i === pos && !done;
    let role = done ? "mint" : now ? (d.block ? "warn" : "ice//1") : cold;
    let symbol = done ? "✓" : now ? (d.block ? "!" : "◆") : "○";
    s.put(x + i * gap, y, (s.options.ascii && done ? "x" : symbol) + " " + name, role);
    if (i < 4) {
      s.put(
        x + i * gap + name.length + 3,
        y,
        "─".repeat(Math.max(0, gap - name.length - 4)),
        done ? "mint" : cold,
      );
    }
  });
}

export function filmstrip(s, m, ids, x, y, w, height) {
  const id = m.route.id,
    idx = ids.indexOf(id);
  if (idx < 0 || height < 4) return;
  const { columns: n, tracks } = filmGrid(m, ids.length);
  // Page by whole rows, so moving the pointer doesn't shuffle the surrounding art.
  const first = tracks === 2
    ? Math.floor(idx / (2 * n)) * 2 * n
    : Math.min(Math.max(0, idx - Math.floor(n / 2)), ids.length - n);
  const step = Math.floor(w / n),
    cw = step - 1;
  const compact = height < 7;
  const pitch = Math.floor((height - 1) / tracks);
  const h = compact ? height - 1 : Math.min(9, pitch - (tracks === 2 ? 5 : 3));
  const focused = !top(m) && m.focus === 0;
  if (!compact) {
    s.put(x, y, "─".repeat(w), cold);
    s.put(x + 1, y, " FILMSTRIP ", focused ? "sky/edge/1" : "ice");
    if (!m.ascii && ids.length > 1 && ids.length <= w - 28) {
      const start = x + Math.floor((w - ids.length) / 2);
      s.put(start - 1, y, " ", "");
      ids.forEach((item, i) =>
        s.put(
          start + i,
          y,
          i === idx ? "◆" : m.route.marks.includes(item) ? "✓" : "·",
          i === idx ? "edge" : m.route.marks.includes(item) ? "mint" : "lavender",
        )
      );
      s.put(start + ids.length, y, " ", "");
    }
    const p = m.shared && !m.route.filter && !m.route.show && m.route.window;
    const number = " " + (idx + 1 + (p?.start || 0)) + " / " + (p?.total || ids.length) + " ";
    s.put(x + w - Math.max(10, number.length) - 1, y, number.padStart(10, "─"), "ice");
  }
  for (let i = 0; i < Math.min(tracks * n, ids.length - first); i++) {
    const rowY = y + Math.floor(i / n) * pitch;
    const item = ids[first + i],
      cx = x + (i % n) * step,
      on = item === id;
    s.target(
      cx,
      compact ? rowY : rowY + 1,
      cw,
      compact ? height : Math.min(h + 4, y + height - rowY - 1),
      { id: item },
    );
    const captionStyle = on ? (focused ? selected : "ice//4") : "";
    const mark = m.route.marks.includes(item) ? (m.ascii ? "x" : "✓") : " ";
    const caption = ((on ? "›" : " ") + mark + shorten(title(item), cw - 2)).padEnd(cw);
    if (compact) {
      artwork(s, item, cx, y, cw, h);
      s.put(cx, y + h, caption, captionStyle, cw);
      continue;
    }
    const holes = " ▪ ".repeat(Math.ceil(cw / 3)).slice(0, cw - 2);
    const sprockets = on ? "▌" + holes + "▐" : " " + holes + " ";
    const rim = on && focused ? "edge/sky" : "lavender/sky";
    s.put(cx, rowY + 1, sprockets, rim);
    artwork(s, item, cx, rowY + 2, cw, h);
    s.put(cx, rowY + h + 2, sprockets, rim);
    s.put(cx, rowY + h + 3, caption, captionStyle, cw);
    if (rowY + h + 4 < y + height) {
      s.put(
        cx + 2,
        rowY + h + 4,
        shorten((movie(item)[1] || "----") + " · " + state(m, item), cw - 2),
        on ? "ice" : "",
        cw - 2,
      );
    }
  }
}
export function queue(s, m, ids, x, y, w, end) {
  const summary = m.shared && m.route.window?.recovery;
  const capacity = Math.max(2, end - y - 1 - (summary ? 1 : 0));
  const detail = ids.map((id) =>
    m.shared
      ? (!!reading(m, id) && !windowCard(m.route.window, id)?.delivered ||
        ["Pending", "Probing", "Isolated", "Owner pause", "Paused", "Admitted", "Resumed"].includes(
          windowCard(m.route.window, id)?.label,
        ))
      : id === "ferry" || id === "radio" || id === "paper"
  );
  let offset = 0,
    idx = ids.indexOf(m.route.id),
    need = 0;
  for (let i = 0; i <= idx; i++) need += detail[i] ? 2 : 1;
  while (need > capacity) need -= detail[offset++] ? 2 : 1;
  if (m.shared && idx >= 0) {
    const route = m.route;
    const goal = route.queueAnchor === route.id || route.queueAnchor === undefined
      ? route.queueLine
      : undefined;
    if (goal !== undefined) {
      offset = idx;
      need = detail[idx] ? 2 : 1;
      while (offset > 0) {
        const extra = detail[offset - 1] ? 2 : 1;
        if (need + extra > capacity || need + extra - (detail[idx] ? 2 : 1) > goal) break;
        need += extra;
        offset--;
      }
    }
    route.queueLine = need - (detail[idx] ? 2 : 1);
    route.queueAnchor = route.id;
  }
  const lit = m.focus === 0 && !top(m);
  s.put(x, y, "─".repeat(w), cold);
  s.put(
    x + 2,
    y,
    m.shared
      ? (m.route.activeOnly ? " ACTIVE ONLY · A All " : " TRANSFERS · A Active only ")
      : " TRANSFERS ",
    lit ? "sky/edge/1" : "ice",
  );
  s.put(x + w - 12, y, (" " + ids.length + " jobs ").padStart(11, "─"), "ice");
  y++;
  if (summary && y < end) s.put(x + 1, y++, shorten(summary, w - 2), "ice", w - 2);
  for (let i = offset; i < ids.length && y < end; i++) {
    let id = ids[i],
      d = m.d,
      focus = i === idx,
      info = state(m, id);
    s.target(x, y, w, detail[i] && y + 1 < end ? 2 : 1, { id });
    const isRadio = id === "radio";
    if (m.shared && info.startsWith("Now in Recent")) {
      s.put(x, y++, "› " + shorten(title(id), w - 33) + " · " + info, "warn", w);
      continue;
    }
    if (isRadio && d.stage === 5 && d.conflict && !d.alternate) info = "Checking destination";
    if (isRadio && d.receipt) info = "✓ Verified 00:14";
    s.put(x, y, focus ? "›" : " ", hot);
    if (m.route.marks.includes(id)) s.put(x + 1, y, m.ascii ? "x" : "✓", "ice");
    s.put(x + 3, y, shorten(title(id), w - 32), focus && lit ? selected : "");
    s.put(
      x + w - 27,
      y,
      shorten(info, 26),
      info.includes("✓") ? "mint" : /pause|conflict|Isolated/i.test(info) ? "warn" : "ice",
      26,
    );
    y++;
    if (!detail[i] || y >= end) continue;
    if (m.shared) {
      const live = reading(m, id);
      const row = windowCard(m.route.window, id);
      if (
        !live ||
        ["Pending", "Probing", "Isolated", "Owner pause", "Paused", "Admitted", "Resumed"].includes(
          row?.label,
        )
      ) {
        s.put(x + 3, y++, shorten(row?.evidence || "", w - 4), "ice", w - 4);
        continue;
      }
      progress(s, m, x + 3, y, w - 33, live.percent, !live.stale, live.pulse);
      s.put(
        x + w - 23,
        y++,
        (live.stale ? "Saved " : "Seen ") + live.observedAt.slice(11, 19) + " UTC",
        live.stale ? "warn" : "",
        22,
      );
      continue;
    }
    const pct = id === "ferry"
      ? 64
      : isRadio && [1, 2].includes(d.stage)
      ? (d.stage === 1 ? 64 : 99)
      : 0;
    if (pct) {
      progress(s, m, x + 3, y, w - 33, pct, isRadio);
      s.put(
        x + w - 23,
        y,
        isRadio
          ? d.pin + " · simulated"
          : m.preset === "offline"
          ? "Last growth 21:04"
          : "+16 MiB in 4s",
        "",
        22,
      );
    } else if (isRadio) pipeline(s, m, x + 3, y, w - 4);
    else {
      s.put(
        x + 3,
        y,
        d.resumed ? "384 MiB kept · resumed" : "384 MiB kept · : Check transfer again",
        "warn",
        w - 4,
      );
    }
    y++;
  }
}
