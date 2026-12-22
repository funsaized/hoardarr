// ASCII, punctuation and the terminal drawing alphabet consist of single
// code points. Defer ICU startup until a name or edit needs segmentation.
const simple = /^[\x20-\x7e\u00a0-\u00ff\u2010-\u2027›\u2190-\u21ff\u2500-\u25ff✓]*$/;
let breaker;
export function split(s) {
  if (simple.test(s)) return [...s];
  breaker ??= new Intl.Segmenter("en", { granularity: "grapheme" });
  return Array.from(breaker.segment(s), (x) => x.segment);
}
const wide =
  /[\u1100-\u115F\u2329\u232A\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}\p{Emoji_Presentation}\ufe0f]/u;
const narrow = (s) => simple.test(s) && !wide.test(s);
export const cells = (s) =>
  narrow(s) ? s.length : split(s).reduce((n, g) => n + 1 + Number(wide.test(g)), 0);
export function shorten(s, w) {
  if (cells(s) <= w) return s;
  let a = split(s),
    l = "",
    r = "";
  while (a.length && cells(r + a.at(-1)) <= Math.floor((w - 1) / 2)) r = a.pop() + r;
  while (a.length && cells(l + r + a[0]) < w) l += a.shift();
  return l + "…" + r;
}
export function wrap(s, w) {
  let lines = [""],
    n = 0;
  for (const g of split(s)) {
    let size = 1 + Number(wide.test(g));
    if (g === "\n" || n + size > w) {
      lines.push("");
      n = 0;
    }
    if (g !== "\n") {
      lines[lines.length - 1] += g;
      n += size;
    }
  }
  return lines;
}
export const safe = (s) =>
  s
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "�");
const substitutes = {
  "╭": "+",
  "╮": "+",
  "╰": "+",
  "╯": "+",
  "▪": "-",
  "◆": "*",
  "○": "o",
  "▏": "#",
  "▎": "#",
  "▍": "#",
  "▉": "#",
  "▋": "#",
  "▐": "|",
  "▀": "#",
  "▄": "#",
  "█": "#",
  "▌": "|",
  "░": ".",
  "▊": "#",
  "✓": "[OK]",
  "›": ">",
  "…": "~",
  "↑": "Up",
  "↓": "Dn",
  "←": "Left",
  "→": "Right",
  "╱": "/",
  "╲": "\\",
  "·": "*",
  "│": "|",
  "┼": "+",
  "┬": "+",
  "┴": "+",
  "─": "-",
  "━": "=",
  "╸": "=",
  "╺": "=",
};
const palette = {
  midnight: ["0D1127", 17],
  deep: ["172349", 18],
  indigo: ["2D2866", 54],
  plum: ["302052", 54],
  grape: ["502677", 55],
  iris: ["7346AE", 97],
  orchid: ["B35CC2", 133],
  flare: ["F178A4", 211],
  peach: ["FFAC91", 216],
  sugar: ["FFF4BE", 230],
  apricot: ["FF9663", 209],
  coral: ["FF745F", 203],
  cherry: ["F02F6C", 197],
  sea: ["183C63", 24],
  blue: ["27578E", 25],
  lagoon: ["259BA6", 37],
  foam: ["B1FFEA", 159],
  sky: ["11132B", 17],
  shadow: ["584795", 61],
  dusk: ["383453", 60],
  frost: ["528BBE", 67],
  chrome: ["EEE6FF", 189],
  glint: ["FFFFFF", 231],
  sun: ["FFB38C", 216],
  rose: ["FF527F", 204],
  edge: ["FF59B4", 205],
  ice: ["79E6FF", 117],
  warn: ["FFD166", 221],
  mint: ["67E4B7", 79],
  lavender: ["CAADFF", 183],
  violet: ["AB71FF", 141],
};
function style(role, color, theme) {
  let [fg, bg, attr] = role.split("/");
  if (theme === "light" && !bg) {
    fg = { ice: "shadow", mint: "sky", warn: "shadow", edge: "sky" }[fg] || fg;
  }
  let params = ["0"];
  for (let [i, key] of [fg, bg].entries()) {
    if (!palette[key] || color === "mono") continue;
    const [hex, index] = palette[key];
    params.push(
      (i ? "48" : "38") +
        (color === "true"
          ? ";2;" +
            hex
              .match(/../g)
              .map((x) => parseInt(x, 16))
              .join(";")
          : ";5;" + index),
    );
  }
  if (color === "mono" && fg === "sky" && bg) params.push("7");
  if (attr) params.push(attr);
  return "\x1b[" + params.join(";") + "m";
}
export class Screen {
  constructor(w, h, options = {}) {
    this.w = w;
    this.h = h;
    this.options = options;
    this.rows = Array.from({ length: h }, () => Array(w).fill(" "));
    this.roles = Array.from({ length: h }, () => Array(w).fill(""));
  }
  // Only rows with a multi-code-point emoji need the legacy width repair.
  joined = [];
  targets = [];
  clearRows(from, end, width, role) {
    for (let y = from; y < end; y++) {
      this.rows[y].fill(" ", 0, width);
      this.roles[y].fill(role, 0, width);
      if (width === this.w) this.joined[y] = false;
    }
  }
  target(x, y, w, h, data) {
    if (this.options.mouse) this.targets.push({ x, y, w, h, data });
  }
  hit(x, y) {
    return this.targets.findLast((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)
      ?.data;
  }
  put(x, y, s, role = "", limit = this.w - x) {
    if (y < 0 || y >= this.h) return;
    let end = Math.min(x + limit, this.w);
    s = String(s);
    if (this.options.ascii) s = [...s].map((g) => substitutes[g] ?? g).join("");
    // Borders and poster pixels occupy one cell. Repair a wide glyph at either
    // boundary once, without allocating a grapheme array for every pixel.
    if (x >= 0 && narrow(s)) {
      end = Math.min(end, x + s.length);
      if (end <= x) return;
      const row = this.rows[y];
      if (x && row[x] === "") row[x - 1] = " ";
      if (row[end] === "") row[end] = " ";
      this.roles[y].fill(role, x, end);
      for (let i = x; i < end; i++) row[i] = s[i - x];
      return;
    }
    if (s.includes("\u200d")) this.joined[y] = true;
    for (let g of split(s)) {
      let n = 1 + Number(wide.test(g));
      if (x + n > end) break;
      if (x >= 0) {
        if (/^\p{M}/u.test(g)) g = "◌" + g;
        if (this.rows[y][x] === "" && x) this.rows[y][x - 1] = " ";
        if (this.rows[y][x + n] === "") this.rows[y][x + n] = " ";
        this.rows[y][x] = g;
        this.roles[y][x] = role;
        if (n === 2) {
          this.rows[y][x + 1] = "";
          this.roles[y][x + 1] = role;
        }
      }
      x += n;
    }
  }
  line(y) {
    return this.rows[y].join("");
  }
  text() {
    return this.rows.map((r) => r.join("").trimEnd()).join("\n");
  }
  ansi(previous, inline = false) {
    if (
      previous?.w !== this.w ||
      previous?.h !== this.h ||
      previous?.options.theme !== this.options.theme
    ) {
      previous = null;
    }
    let out = previous || inline ? "" : "\x1b[0m\x1b[2J",
      last = "",
      styles = new Map();
    for (let y = 0; y < this.h; y++) {
      let at = -1;
      // Older terminals advance once per pictograph in a joined emoji.
      const resetLine = !inline &&
        previous &&
        (previous.joined[y] || this.joined[y]) &&
        previous.line(y) !== this.line(y);
      if (resetLine) {
        out += "\x1b[0m\x1b[" + (y + 1) + ";1H\x1b[2K";
        last = "";
      }
      if (inline && y) out += "\n";
      for (let x = 0; x < this.w; x++) {
        const g = this.rows[y][x],
          role = this.roles[y][x];
        if (
          g === "" ||
          (!inline &&
            g === (resetLine ? " " : (previous?.rows[y][x] ?? " ")) &&
            role === (resetLine ? "" : (previous?.roles[y][x] ?? "")))
        ) {
          continue;
        }
        if (!inline && x !== at) out += "\x1b[" + (y + 1) + ";" + (x + 1) + "H";
        if (role !== last) {
          if (!styles.has(role)) {
            styles.set(role, style(role, this.options.color, this.options.theme));
          }
          out += styles.get(role);
          last = role;
        }
        if (!previous && g === " ") {
          const start = x;
          while (this.rows[y][x + 1] === " " && this.roles[y][x + 1] === role) x++;
          out += " ".repeat(x - start + 1);
        } else out += g;
        at = g.includes("\u200d") ? -1 : x + (this.rows[y][x + 1] === "" ? 2 : 1);
      }
    }
    return out + (last ? "\x1b[0m" : "");
  }
}
