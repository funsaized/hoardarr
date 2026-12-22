import { safe, split } from "./screen.mjs";
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const encoder = new TextEncoder();
const utf8 = (s) => decoder.decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
const keys = {
  "\x1f": "^_",
  "\r": "Enter",
  "\n": "^J",
  "\t": "Tab",
  "\x7f": "BS",
  "\b": "BS",
  "\x03": "^C",
  "\x07": "^G",
  "\x10": "^P",
  "\x12": "^R",
  "\x15": "^U",
  "\x1a": "^Z",
  "\x04": "^D",
  "[A": "Up",
  "[B": "Down",
  "[C": "Right",
  "[D": "Left",
  "[H": "Home",
  "[F": "End",
  // tmux/screen and application cursor mode use alternate encodings.
  "[1~": "Home",
  "[4~": "End",
  "[7~": "Home",
  "[8~": "End",
  OH: "Home",
  OF: "End",
  OA: "Up",
  OB: "Down",
  OC: "Right",
  OD: "Left",
  "[Z": "S-Tab",
  "[5~": "PgUp",
  "[6~": "PgDn",
  "[3~": "Del",
  OP: "F1",
  "[11~": "F1",
};
const start = "\x1b[200~",
  stop = "\x1b[201~";
export class Decoder {
  buf = "";
  feed(bytes, stamp, flush = false) {
    if (!this.buf) this.stamp = stamp;
    this.buf += Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
    let events = [];
    const emit = (key, n, text) => {
      events.push({ key, text, stamp: this.stamp });
      this.buf = this.buf.slice(n);
      this.stamp = stamp;
    };
    while (this.buf) {
      const b = this.buf,
        c = b.charCodeAt(0);
      if (b.startsWith(start)) {
        const i = b.indexOf(stop, start.length);
        if (i < 0) {
          if (b.length > 16384) this.buf = start + "x".repeat(4097) + b.slice(-6);
          break;
        }
        emit("Paste", i + stop.length, safe(utf8(b.slice(start.length, i))));
      } else if (c === 27) {
        if (b.length === 1 && !flush) break;
        // Ignore terminal reports, including string controls, as a unit.
        if (/^\x1b[\]P_^]/.test(b)) {
          const end = b.match(/\x07|\x1b\\/);
          if (!end && !flush) break;
          emit("Ignore", end ? end.index + end[0].length : b.length);
        } else if (b[1] === "[" || b[1] === "O") {
          let m = b.match(/^\x1b(?:\[[0-?]*[ -/]*[@-~]|O.)/);
          if (!m && !flush && b.length < 128) break;
          const code = m?.[0].slice(1);
          const mouse = code?.match(/^\[<(0|64|65);([1-9]\d{0,4});([1-9]\d{0,4})M$/);
          if (mouse) {
            emit("Mouse", m[0].length);
            Object.assign(events.at(-1), {
              button: Number(mouse[1]),
              x: Number(mouse[2]) - 1,
              y: Number(mouse[3]) - 1,
            });
          } else emit(keys[code] || "Ignore", m?.[0].length || b.length);
        } else emit("Esc", 1);
      } else if (c < 32 || c === 127) emit(keys[b[0]] || "Ignore", 1);
      else {
        let n = c >= 240 ? 4 : c >= 224 ? 3 : c >= 192 ? 2 : 1;
        if (n > b.length) break;
        let g = utf8(b.slice(0, n));
        emit("Text", n, safe(g));
      }
    }
    return events.filter((e) => e.key !== "Ignore");
  }
}
export function editor(value = "") {
  return { value, pos: split(value).length };
}
export function edit(e, k, text) {
  let a = split(e.value);
  switch (k) {
    case "Left":
      e.pos = Math.max(0, e.pos - 1);
      return;
    case "Right":
      e.pos = Math.min(a.length, e.pos + 1);
      return;
    case "Home":
      e.pos = 0;
      return;
    case "End":
      e.pos = a.length;
      return;
    case "^U":
      Object.assign(e, editor());
      return;
    case "BS":
      if (e.pos) a.splice(--e.pos, 1);
      break;
    case "Del":
      a.splice(e.pos, 1);
      break;
    case "Text":
    case "Paste":
    case "^J": {
      let insert = k === "^J" ? "\n" : text;
      if (encoder.encode(e.value + insert).length > 4096) return "Over 4096 bytes · edit refused";
      if (k === "Paste") e.undo = { value: e.value, pos: e.pos };
      let before = a.slice(0, e.pos).join("") + insert;
      e.value = before + a.slice(e.pos).join("");
      e.pos = split(before).length;
      if (k === "Paste") return "Pasted " + insert.split("\n").length + " lines · Review · ^_ Undo";
      return;
    }
    case "^_":
      if (e.undo) {
        Object.assign(e, e.undo);
        delete e.undo;
      }
      return;
    default:
      return;
  }
  e.value = a.join("");
}
