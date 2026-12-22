import light from "./light.json" with { type: "json" };
const { frames, mask, bands } = light;
const round = Math.round;
const frac = (n) => Math.max(0, Math.min(1, n));
const stars = Array.from({ length: 36 }, (_, i) => [
  1 + ((i * 29) % 77),
  (i * 7) % 13,
  [2, 5, 9][i % 3],
]);
function sample(x, y) {
  const pixel = mask[y >> 1]?.[x];
  return pixel === "█" || pixel === (y % 2 ? "▄" : "▀");
}
function logo(s, t, w, h) {
  const big = w >= 110,
    width = big ? 104 : 73,
    height = big ? 9 : 6;
  const collapse = frac((t - 1400) / 200);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let u = Math.floor((x * 73) / width),
        v = Math.floor((12 * y) / height);
      const top = sample(u, v),
        bottom = sample(u, Math.floor(((y + 0.5) * 12) / height));
      if (!top && !bottom) continue;
      const pair = Math.min(3, Math.floor(Math.min(u, 72 - u) / 9));
      const f = frac((t - 320 - 65 * pair) / 380);
      if (!f) continue;
      let dx = x + Math.floor((w + 2 - width) / 2),
        dy = round(h * 0.44 - height / 2) + y + round((pair % 2 ? 4 : -4) * (1 - f));
      if (collapse) {
        dx = round(dx * (1 - collapse) + 12 * collapse);
        dy = round(dy * (1 - collapse));
      }
      const glint = t >= 900 && t < 1320 &&
        Math.abs(x + y * 0.6 - ((t - 900) * (width + 5)) / 420) < 1;
      s.put(
        dx,
        dy,
        top && bottom ? "█" : top ? "▀" : "▄",
        (glint ? "glint" : bands[v >> 1]) + "/sky/1",
      );
    }
  }
}
function study(s, n) {
  for (const [y, line] of frames[n].entries()) {
    if (n === 2 && y < 8) continue;
    for (let [x, c] of [...line].entries()) {
      if (c === " ") continue;
      const letter = n === 0 && y >= 7 && y < 13 && (x < 22 || x > 62) && c !== "━";
      const role = letter
        ? bands[y - 7]
        : y >= 14
        ? "edge"
        : c === "━"
        ? "glint"
        : y < 6
        ? "sun"
        : "rose";
      s.put(x, y, c, role + "/sky");
    }
  }
}
export function opening(s, m, t) {
  let w = s.w - 1,
    h = s.h - 4,
    cx = Math.floor(w / 2),
    line = Math.floor(h * 0.72);
  const settled = m.intro.still || m.ssh;
  t = Math.floor(t / 40) * 40;
  if (m.intro.still) t = 1080;
  if (m.ssh && !m.intro.still) t = t < 800 ? 240 : t < 1600 ? 1080 : 1680;
  if (w < 75 || h < 18) {
    s.clearRows(0, h, w, "sky/sky");
    let mid = Math.floor(h / 2);
    for (let [i, row] of ["▄█  ▄█", "█████   ▀▄  HOARDARR  ▄▀", "█   █"].entries()) {
      s.put(cx - 12, mid - 2 + i, row, bands[i * 2] + "/sky/1");
    }
    s.put(0, mid + 2, "━".repeat(w), "edge/sky");
  } else {
    const wipe = round(
      (t < 1680 ? 0.4 * frac((t - 1400) / 280) : 0.4 + 0.6 * frac((t - 1680) / 240)) * h,
    );
    const clear = wipe;
    s.clearRows(clear, h, w, "sky/sky");
    if (w === 79 && h === 20 && (t === 240 || (t >= 900 && t <= 1400) || t === 1680)) {
      study(s, t === 240 ? 0 : t === 1680 ? 2 : 1);
    } else {
      const draw = (x, y, c, col) => {
        if (y >= clear && y < h && x >= 0 && x < w) s.put(x, y, c, col + "/sky");
      };
      stars.forEach(([x, y, speed], i) => {
        let a = x - 39,
          b = y - 14,
          r = Math.hypot(a, b),
          k = (speed * t) / 1000 / r;
        let dx = round(cx + (a * w) / 79 + a * k),
          dy = round(line + (b * h) / 20 + b * k);
        if (dx < 0 || dx >= w || dy < 0) {
          dx = cx + round(a / 4);
          dy = line + round(b / 3);
        }
        draw(dx, dy, i < 4 ? "+" : i % 2 ? "·" : ".", i < 4 ? "ice" : "chrome");
      });
      let radius = w >= 110 ? 26 : 18;
      let center = line - 1 + round((1 - frac(t / 700)) * 6 + frac((t - 1400) / 520) * 9);
      for (let y = 0; y <= line; y++) {
        function inside(x, j) {
          let dy = y + j / 2 - center;
          return (
            ((x - cx) / radius) ** 2 + (dy / ((radius * 2) / 3)) ** 2 <= 1 &&
            (dy < -8 || (2 * y + j) % 4 < (dy < -4 ? 3 : 1))
          );
        }
        for (let x = cx - radius; x <= cx + radius; x++) {
          let a = inside(x, 0),
            b = inside(x, 1);
          if (a || b) draw(x, y, a && b ? "█" : a ? "▀" : "▄", y < line / 2 ? "sun" : "rose");
        }
      }
      for (let d = 1; d < h - line; d++) {
        for (let ray = -2; ray <= 2; ray++) {
          let x = round(
            cx + ((ray * cx * 0.5 * d) / (h - line - 1)) * (0.55 + 0.45 * frac(t / 900)),
          );
          draw(x, line + d, !ray ? "│" : ray < 0 ? "╱" : "╲", "edge");
        }
      }
      for (let n = 0; n < 3; n++) {
        let d = round((h - line - 1) / (1 + n - (t % 550) / 550));
        if (d >= 2) draw(1, line + d, "─".repeat(w - 2), "violet");
      }
      if (t < 320) {
        let span = round(cx * frac(t / 240));
        draw(cx - span, 9, "━".repeat(span * 2 + 1), "glint");
        if (t >= 240) draw(cx - span, 10, "─".repeat(span * 2 + 1), "violet");
      } else {
        let len = round(w * 0.24 * frac((t - 320) / 600));
        draw(1, Math.floor(h * 0.44) - 4, "━".repeat(len), "sun");
        draw(w - 1 - len, Math.floor(h * 0.44) + 3, "━".repeat(len), "rose");
      }
      draw(0, line, "━".repeat(w), "edge");
      draw(cx - 1 + round((w >= 110 ? cx - 18 : 0) * frac((t - 1400) / 500)), line, "▀▄▀", "glint");
      if (t >= 1600) draw(2, line, "╸ Agent ╺", "ice");
    }
    if (t >= 320 && t < 1600) {
      // Leave a strip of clear sky behind the word, including the counters.
      if (t >= 880 && t <= 1400) {
        let height = w >= 110 ? 9 : 6,
          width = w >= 110 ? 104 : 73;
        for (let i = 0; i < height; i++) {
          s.put(
            Math.floor((w - width) / 2),
            round(h * 0.44 - height / 2) + i,
            " ".repeat(width + 2),
            "sky/sky",
          );
        }
      }
      logo(s, settled ? 1400 : t, w, h);
    }
  }
  for (let i = 0; i < s.h; i++) if (!(i === 1 && t >= 1600)) s.put(w, i, "│", "shadow");
  let y = s.h - 3;
  if (t >= 1680 && m.ready && m.preset === "friday" && w === 79 && h === 20) {
    s.put(
      1,
      y - 1,
      "21:29  Glass Orchard  Two episodes share that number.          1 pending",
      "warn",
    );
  } else s.put(0, y - 1, " ".repeat(w));
  let status = m.shared
    ? m.fresh +
      (m.owner
        ? " · Your library"
        : m.commands
        ? " · Episode fixture"
        : " · Shared library · read only")
    : !m.ready
    ? "Checking library · no reading yet"
    : m.preset === "friday"
    ? "Live · 2 arrivals · Last Ferry 64% · 1 question"
    : m.fresh + " · " + m.preset;
  let strip = [
    (m.installed ? "  " : "  Demo · ") + status,
    "  Type a title  ▌                            Enter Tonight   Esc Skip",
    "  / Find a title   ^G Ask  Tab Places             : All actions   ? Keys",
  ];
  if (w < 75) {
    ((strip[1] = "  Type a title ▌   Enter Tonight  Esc Skip"),
      (strip[2] = "  / Find  ^G Ask  Tab Places  : Actions ? Keys"));
  }
  if (w < 45) {
    strip = [
      (m.installed ? " Library · " : " Demo · ") + (m.ready ? m.fresh : "Checking"),
      " Type a title ▌  Esc Skip",
      " / Find  ^G Ask : Actions ? Keys",
    ];
  }
  if (m.intro.replay) strip[1] = "  Replay · Esc Return · Current keys active";
  strip.forEach((row, i) => s.put(0, y + i, row.padEnd(w), i ? "ice" : "", w));
}
