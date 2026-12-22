// Optional offline comparison. Pass a directory containing Ink 7.1.0 and React 19.2.8.
import { Writable } from "node:stream";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import trace from "./fixtures/trace.json" with { type: "json" };
import { Decoder } from "../../terminal/input.mjs";
import { freshDecisions, input, start, tick } from "../../terminal/model.mjs";
import { render } from "../../terminal/view.mjs";
const load = createRequire(resolve(process.argv[2] || ".", "package.json"));
const compare = process.argv[2] !== "--cells";
const el = compare && load("react").createElement;
const Ink = compare && (await import(load.resolve("ink")));
let frames = [],
  writes = [];
for (
  let [renderer, ink] of [
    ["cell", false],
    ["Ink", true],
  ]
) {
  if (ink && !compare) continue;
  let bytes = 0,
    art = 0,
    latency = [],
    chunks = [],
    late = 0;
  const out = new Writable({
    write(chunk, encoding, cb) {
      bytes += chunk.length;
      chunks.push(chunk);
      cb();
    },
  });
  out.isTTY = true;
  let root,
    last,
    decoder = new Decoder(),
    m = start(freshDecisions()),
    origin = performance.now();
  for (
    let [i, [t, arg, height]] of [
      ...trace,
      ...Array.from({ length: 47 }, (_, i) => [(i + 1) * 40]),
    ]
      .sort((a, b) => a[0] - b[0])
      .entries()
  ) {
    let wait = origin + t - performance.now();
    if (wait > 0) await pause(wait);
    if (wait < -40) late++;
    let then = performance.now();
    tick(m, t);
    if (height) {
      m.w = out.columns = arg;
      m.h = out.rows = height;
    } else if (arg) {
      for (let e of decoder.feed(Buffer.from(arg), m.intro || null, arg === "\x1b")) input(m, e);
    }
    let screen = render(m);
    if (ink) {
      const tree = el(Ink.Text, { wrap: "truncate" }, screen.ansi(null, true));
      if (root) root.rerender(tree);
      else {
        root = Ink.render(tree, {
          stdout: out,
          interactive: true,
          incrementalRendering: true,
          patchConsole: false,
          exitOnCtrlC: false,
          maxFps: 1000,
          alternateScreen: true,
        });
      }
      await root.waitUntilRenderFlush();
    } else {
      out.write(screen.ansi(last));
      last = screen;
    }
    if (t < 1920) art = bytes;
    if (arg && !height) latency.push(performance.now() - then);
    if (!ink) frames.push(screen.text());
    else if (screen.text() !== frames[i]) throw Error("Mismatched input");
    writes.push([
      renderer,
      t,
      m.w,
      m.h,
      Buffer.concat(chunks).toString(),
      screen.text(),
      screen.ansi(),
    ]);
    chunks = [];
  }
  root?.unmount();
  latency.sort((a, b) => a - b);
  const p = (q) => latency[Math.ceil(latency.length * q) - 1].toFixed(3);
  console.log({
    renderer,
    bytes,
    art,
    keys: latency.length,
    p50: p(0.5),
    p95: p(0.95),
    p99: p(0.99),
    worst: p(1),
    late,
  });
}
if (process.argv[3]) {
  let fs = await import("node:fs");
  fs.writeFileSync(process.argv[3], JSON.stringify(writes));
}
