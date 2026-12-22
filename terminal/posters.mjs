import { card } from "./model.mjs";
// Two vertical pixels per cell. Sample the same scenery for a contact sheet,
// a panoramic Agent header and a taller print on the detail sheet.
const dusk = ["midnight", "plum", "grape", "iris", "orchid", "flare", "peach"];
const polar = ["midnight", "deep", "sea", "blue", "lagoon", "mint", "foam"];
const twilight = ["midnight", "indigo", "shadow", "iris", "violet", "lavender", "chrome"];
const disc = ["sugar", "sun", "apricot", "coral", "rose", "cherry"];
const ink = "midnight";
const band = (colors, t) =>
  colors[Math.max(0, Math.min(colors.length - 1, Math.floor(t * colors.length)))];
const skyline = (x, seed) => 5 + ((Math.floor(x / 3) * 7 + seed) % 6);

function scene(id, u, v, seed, aspect) {
  const x = u * 32,
    y = v * 16,
    ix = Math.floor(x),
    iy = Math.floor(y);
  const polarSky = id === "snow" || id === "white" || id === "glass" || id === "august";
  const sky = polarSky
    ? polar
    : id === "ferry" || id === "moon" || id === "clock"
    ? twilight
    : dusk;
  const star = (ix * 23 + iy * 17 + seed) % 73 === 0 && y < 6;
  const skyColor = star ? "chrome" : band(sky, (y + 0.5) / 12);
  const dist = (cx, cy) => Math.hypot((x - cx) * aspect, y - cy);
  const sun = (cy, r) => band(disc, (y - cy + r) / (2 * r));
  const wave = Math.sin(x * 0.9 + iy * 7) + Math.sin(x * 0.25 - iy * 0.8);
  if (id === "sunset") {
    if (y > 10) {
      const depth = (y - 10) / 6;
      const dx = Math.abs(x - 16) / (depth + 0.21);
      if (iy === 10 || iy === 12 || iy === 15) return iy === 10 ? "edge" : "iris";
      return dx % 8 < 1.6 ? "orchid" : "indigo";
    }
    if (y > Math.min(5 + x * 0.55, 5 + (32 - x) * 0.6) + Math.sin(x * 0.65)) return "deep";
    if (dist(16, 7) < 6.3 && (iy < 6 || iy % 2 === 0)) return sun(7, 6.3);
    return skyColor;
  }
  if (id === "snow" || id === "white") {
    // Snow cornices and the blue shadow faces of two overlapping ridges.
    const main = 2.3 + Math.abs(x - 10) * 0.9;
    const ridge = Math.min(
      main,
      5 + Math.abs(x - 21) * 0.73,
      5.5 + Math.abs(x - 1),
      6 + Math.abs(x - 30),
    );
    const hill = 13 + 0.85 * Math.sin(x * 0.32) + 1.15 * Math.sin(x * 0.13);
    if (y >= hill) return ink;
    if (y >= hill - 1.4) return "deep";
    if (y >= ridge) {
      const lit = main === ridge ? x < 10 : x < 6 || (x > 15 && x <= 21) || (x > 25 && x < 30);
      const delta = y - ridge;
      if (delta < 1.15 + Math.sin(2 * x) * 0.72 && ridge < 10) return lit ? "glint" : "ice";
      if (!lit) return delta < 2.6 + Math.cos(x * 0.7) ? "iris" : "indigo";
      return band(["foam", "ice", "frost", "blue"], delta / 6);
    }
    if (dist(23, 4.7) < 3.2) return "foam";
    if (y > 5.5 + Math.cos(x * 0.4) * 1.25) return "lagoon";
    return skyColor;
  }
  if (id === "quay" || id === "ferry" || id === "august") {
    const ferry = id === "ferry",
      lake = id === "august",
      cx = lake ? 11 : 23;
    const beam = ferry ? "ice" : lake ? "mint" : "sun";
    if (y >= 11) {
      if (Math.abs(x - cx + wave) < 4 - (y - 11) * 0.48 && iy % 2) return beam;
      if ((ix + iy * 3) % 9 < 2) return ferry ? "iris" : lake ? "sea" : "grape";
      return y < 13 ? "indigo" : ink;
    }
    if (lake) {
      if (y > 8.9 + 1.15 * Math.sin(0.4 * x) + 0.5 * Math.cos(0.87 * x)) return "deep";
      if (y > 7 + Math.sin(0.45 * x) && x > 18) return "sea";
    } else if (!ferry) {
      if (y >= 8.7 + x * 0.14 + Math.sin(x * 0.68) * 0.6) return ink;
      const tower = Math.abs(x - 7);
      if (y > 1 && y < 2.7 && tower < y * 0.81) return ink;
      if (y >= 2.7 && tower < Math.min(2.25, y * 0.17 + 0.55)) {
        if (y < 4) return "sugar";
        return iy === 6 || iy === 9 ? "cherry" : ink;
      }
      if (x >= 8 && Math.abs(y - 3.4) < 0.48 + (x - 8) * 0.085) return "sugar";
    } else {
      if (y >= 8.6 && Math.abs(x - 14) < 11 - (y - 8.6) * 1.4) return ink;
      if (y >= 6.3 && x >= 7 && x < 20) return iy === 7 && ix % 3 !== 0 ? "sugar" : ink;
      if (y >= 4.1 && x >= 10 && x < 12) return ink;
    }
    if (dist(cx, 7) < 5.45) return iy === 8 ? sky[4] : ferry ? "ice" : lake ? "foam" : sun(7, 5.45);
    return skyColor;
  }
  if (id === "glass" || id === "bus" || id === "empty") {
    const top = skyline(x, seed);
    if (y < top) {
      if (ix % 3 === 1 && ix % 4 === 0 && top - y < 1.9) return "glint";
      return dist(23, 4) < 3 ? "sugar" : skyColor;
    }
    if (ix % 3 === 2 || iy === top || iy % 2 === 1) return ink;
    return (ix + iy + seed) % 3 === 0 ? "mint" : "blue";
  }
  if (id === "clock" || id === "wed") {
    const d = dist(16, 8);
    if (d > 5.5 && d < 6.9) return "sun";
    if (d <= 5.5) {
      return (Math.abs(x - 16) < 1 && y <= 8) || (x > 16 && Math.abs(y - 8) < 0.85)
        ? "glint"
        : "deep";
    }
    if (y > 12 + wave) return "indigo";
    return skyColor;
  }
  if (id === "radio") {
    const d = Math.abs(x - 16),
      r = Math.hypot(d, (y - 5) * 1.35);
    if (y > 12 + 1.3 * Math.sin(x * 0.48) && d > 6) return "indigo";
    if (d < 1.6 && Math.abs(y - 4.7) < 1.1) return "sugar";
    if (d > Math.abs(y - 5) && [5, 9, 13].some((a) => Math.abs(r - a) < 0.9)) {
      return r < 6 ? "glint" : r < 10 ? "sun" : "edge";
    }
    if (y > 4.7 && (Math.abs(d - (y - 5) * 0.53) < 0.87 || (iy % 4 === 0 && d < (y - 5) * 0.53))) {
      return "chrome";
    }
    return y >= 14 ? ink : y >= 9 ? "grape" : band(dusk, y / 17);
  }
  if (id === "visitor" || id === "port") {
    const d = Math.abs(x - 16);
    if (dist(16, 8) < 1.45 || (y > 8.5 && y < 14 && d < 1.7)) return ink;
    if (y >= 14) return d <= y - 8 ? "rose" : ink;
    if (d <= 5 && y >= 2) return band(disc, (y - 2) / 12);
    if ((Math.abs(d - 7) < 0.9 && y >= 1) || (d < 8 && iy === 1)) return "orchid";
    return y > 2 && Math.abs(d - 10) < 0.9 && iy % 4 !== 0 ? "grape" : ink;
  }
  const cx = 8 + (seed % 17);
  if (y > 10 + Math.sin(x * 0.5 + seed) * 2) return y > 13 ? ink : "indigo";
  if (Math.abs(y - 6 + (x - cx) * 0.28) < 0.65 && Math.abs(x - cx) < 10) return "glint";
  if (dist(cx, 6) < 4.3) return iy % 3 === 1 ? "orchid" : sun(6, 4.3);
  return skyColor;
}

const levels = [
  "midnight deep",
  "plum indigo sea",
  "grape shadow blue",
  "iris violet frost cherry",
  "lagoon lavender orchid rose flare coral edge",
  "sun peach sugar foam ice glint mint chrome apricot",
];
const intensity = new Map(levels.flatMap((line, i) => line.split(" ").map((name) => [name, i])));
// Keep both halves of a pixel when dimming the art behind a dialog.
const dim = new Map();
for (const [a, i] of intensity) {
  for (const [b, j] of intensity) {
    const tones = ["midnight", "sky", "deep", "indigo", "dusk", "shadow"];
    dim.set(a + "/" + b, tones[i] + "/" + tones[j]);
  }
}
export const dimPoster = (role) => dim.get(role);
// Reuse the opening night's scenery. Catalog keys, unlike the current row
// number or display title, survive sorting, renames and a fresh subscription.
const shelf = [
  "snow",
  "glass",
  "ferry",
  "visitor",
  "august",
  "clock",
  "quay",
  "radio",
  "moon",
  "white",
  "bus",
];
export function artwork(s, id, x, y, w, h) {
  const key = card(id)?.key;
  if (key?.startsWith("e-") || key?.startsWith("s-")) id = "quay";
  else if (/^m-[1-9][0-9]*$/.test(key)) id = shelf[(Number(key.slice(2)) - 1) % shelf.length] ?? id;
  const seed = [...id].reduce((n, c) => n + c.codePointAt(0), 0);
  const aspect = Math.min(1.65, Math.max(0.86, w / (4 * h)));
  const mono = s.options.color === "mono" || s.options.ascii;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const sample = (k) => scene(id, (i + 0.5) / w, (2 * j + k + 0.5) / (2 * h), seed, aspect);
      const a = sample(0),
        b = sample(1);
      if (mono) s.put(x + i, y + j, " .:+=#"[Math.max(intensity.get(a), intensity.get(b))]);
      else s.put(x + i, y + j, a === b ? " " : "▀", a + "/" + b);
    }
  }
}
