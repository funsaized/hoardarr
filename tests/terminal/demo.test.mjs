import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import {
  forgetCards,
  freshDecisions,
  hidden,
  input,
  liveSample,
  menu,
  mode,
  published,
  reading,
  registry,
  remember,
  request,
  rows,
  sample,
  source,
  start,
  state,
  tick,
  top,
  windowCard,
} from "../../terminal/model.mjs";
import { Decoder, edit, editor } from "../../terminal/input.mjs";
import { cells, shorten, split } from "../../terminal/screen.mjs";
import { payload, Session } from "../../terminal/session.mjs";
import { render } from "../../terminal/view.mjs";
import { currentWindow, freshness } from "../../terminal/shared.mjs";
import snapshots from "./fixtures/screens.json" with { type: "json" };

function demo(preset = "friday", options = {}) {
  let m = start(freshDecisions(preset), options);
  tick(m, 1920);
  return m;
}
function keys(m, ...keys) {
  for (let key of keys) input(m, split(key).length === 1 ? { key: "Text", text: key } : { key });
}
function action(m, q) {
  keys(m, ":", ...q, "Enter");
}
function marks() {
  let m = demo();
  keys(m, "+", "a", ...sample, "Enter");
  tick(m, 2470);
  keys(m, " ", "Down", " ", "c");
  return m;
}
function reviewed() {
  let m = marks();
  keys(m, "a", ...request, "Enter");
  assert.equal(mode(m), "Waiting");
  tick(m, 3200);
  assert.equal(mode(m), "Preview");
  keys(m, "Enter", " ", "Enter");
  return m;
}
const digest = (x) => createHash("sha256").update(x).digest("hex");
function screens() {
  let shots = {};
  for (
    let [w, h] of [
      [80, 24],
      [120, 36],
      [48, 14],
    ]
  ) {
    for (let color of ["true", "256", "mono", "ascii", "Still"]) {
      let m = start(freshDecisions(), { color, ascii: color === "ascii", motion: color });
      Object.assign(m, { w, h });
      let last,
        bytes = [];
      for (let t = 0; t <= 1920; t += 40) {
        tick(m, t);
        const frame = render(m);
        const ansi = frame.ansi(last);
        assert.ok(frame.text().includes("Demo"));
        assert.ok(!ansi.includes("\n"));
        if (color === "mono") assert.doesNotMatch(ansi, /;[34]8;/);
        if (color === "ascii") assert.doesNotMatch(frame.text(), /[^\x00-\x7f]/);
        bytes.push(digest(frame.ansi()));
        last = frame;
      }
      shots[[w, color]] = digest(bytes.join(""));
    }
  }
  return shots;
}
test("49 full frames at three sizes, palette, ASCII and Still", () => {
  if (process.env.UPDATE_SCREENS === "yes") {
    fs.writeFileSync(
      new URL("./fixtures/screens.json", import.meta.url),
      JSON.stringify(screens(), null, 2) + "\n",
    );
  } else assert.deepEqual(screens(), snapshots);
});
test("Tonight positions and 73-column mask match the study", () => {
  let m = demo(),
    s = render(m);
  assert.equal(s.line(3)[15], "›");
  assert.equal(s.line(3).indexOf("The Snow Line"), 18);
  assert.equal(s.line(14).indexOf("▀▄▀"), 38);
  assert.ok(s.line(22).includes("Ask about The Snow Line (2019)"));
  let art = start(freshDecisions());
  tick(art, 1080);
  assert.equal(render(art).line(6).indexOf("▄"), 6);
});
test("three-frame SSH intro including settle fits 32 KiB", () => {
  for (
    let [w, h] of [
      [80, 24],
      [120, 36],
      [48, 14],
    ]
  ) {
    let m = start(freshDecisions(), { ssh: true, color: "true" }),
      last,
      n = 0;
    Object.assign(m, { w, h });
    for (let t of [0, 550, 800, 1600, 1920]) {
      tick(m, t);
      let s = render(m);
      n += Buffer.byteLength(s.ansi(last));
      last = s;
    }
    assert.ok(n <= 32768, `${w}×${h} intro used ${n} bytes`);
  }
});
test("first byte owns split character and paste across final flip", () => {
  for (let t of [0, 240, 1080, 1680, 1920]) {
    for (let key of ["q", "a"]) {
      const m = start(freshDecisions());
      tick(m, t);
      keys(m, key);
      if (t < 1920) assert.equal(top(m).ed.value, key);
      else if (key === "q") assert.ok(m.exit);
      else assert.equal(mode(m), "Ask");
    }
    for (let raw of ["白", "\x1b[200~a?:/\r\nq\x1b[201~"]) {
      let m = start(freshDecisions());
      tick(m, t);
      let d = new Decoder(),
        b = Buffer.from(raw);
      assert.equal(d.feed(b.subarray(0, 1), m.intro || null).length, 0);
      tick(m, 1950);
      const ev = d.feed(b.subarray(1), null);
      assert.equal(ev.length, 1);
      input(m, ev[0]);
      if (t === 1920 && raw === "白") {
        assert.equal(mode(m), "List");
        continue;
      }
      assert.equal(top(m).ed.value, raw === "白" ? "白" : "a?:/\nq");
    }
  }
});
test("opening shortcuts, Still, Replay, Skip, slow read and reset", () => {
  for (
    let [key, name] of [
      ["/", "Find"],
      ["^G", "Ask"],
      ["Tab", "Destinations"],
      [":", "Actions"],
      ["?", "Keys"],
      ["Enter", "List"],
      ["Esc", "List"],
    ]
  ) {
    let m = start(freshDecisions());
    keys(m, key);
    assert.equal(mode(m), name);
    assert.ok(!m.intro);
  }
  let m = start(freshDecisions(), { motion: "Still", delay: 4000 });
  tick(m, 399);
  assert.ok(m.intro);
  tick(m, 400);
  assert.ok(!m.intro);
  assert.equal(rows(m).length, 0);
  keys(m, "+");
  assert.deepEqual(m.d.votes, {});
  tick(m, 4000);
  keys(m, "Down");
  action(m, "replay intro");
  keys(m, "Esc");
  assert.equal(m.route.id, "quay");
  action(m, "replay intro");
  keys(m, "Down");
  assert.equal(m.route.id, "ferry");
  action(m, "reset demo");
  assert.equal(m.reset, "friday");
});
test("split CSI, paste and unsafe text are inert and reversible", () => {
  let d = new Decoder();
  assert.deepEqual(d.feed(Buffer.from("\x1b[")), []);
  assert.equal(d.feed(Buffer.from("A"))[0].key, "Up");
  const m = demo();
  keys(m, "a");
  const raw = Buffer.from("\x1b[200~:+?q\n\x1b]9;bad\x07\r/\x1b[201~");
  for (let b of raw) for (let e of d.feed(Buffer.from([b]))) input(m, e);
  assert.equal(mode(m), "Ask");
  assert.ok(!render(m).text().includes("\x1b"));
  keys(m, "^_");
  assert.equal(top(m).ed.value, "");
  let e = editor("白夜é👩‍🚀");
  assert.equal(cells(e.value), 7);
  edit(e, "BS");
  assert.equal(e.value, "白夜é");
  assert.ok(cells(shorten("白夜é👩‍🚀 (1999)", 10)) <= 10);
  assert.match(edit(e, "Paste", "q".repeat(4097)), /refused/);
});
test("generations, hidden marks, votes, filters and exact attachment", () => {
  const m = marks();
  assert.deepEqual(m.route.marks, ["radio", "visitor"]);
  assert.equal(m.route.id, "visitor");
  assert.equal(m.route.sources, 2);
  tick(m, 3920);
  assert.equal(m.route.sources, 3);
  keys(m, "a", "?", ":", "+", "/", "Esc", "f", ..."Radio", "Enter", "g");
  assert.equal(mode(m), "Hidden");
  assert.deepEqual(hidden(m), ["visitor"]);
  keys(m, "Down", "Enter");
  assert.equal(rows(m)[1], "visitor");
  keys(m, "a");
  assert.equal(top(m).ed.value, "?:+/");
  keys(m, "Enter");
  assert.equal(mode(m), "Hidden");
  keys(m, "Esc", "Esc", "/", "s", "Enter");
  source(m, m.gen - 1, 3);
  assert.equal(rows(m).length, 0);
  tick(m, 4040);
  assert.equal(m.route.sources, 1);
  keys(m, "u");
  assert.equal(m.d.votes.snow, undefined);
});
test("wide comparison and split queue keep the selected subject", () => {
  let m = marks();
  keys(m, "a", ...request);
  Object.assign(m, { w: 120, h: 36 });
  let s = render(m);
  assert.equal(s.line(5)[83], "│");
  assert.ok(s.line(31).includes("Radio Salt, The Visitor"));
  assert.ok(s.text().includes("B needs an identity"));
  m = demo("offline");
  keys(m, "4");
  Object.assign(m, { w: 48, h: 14 });
  s = render(m);
  assert.match(s.text(), /pause source unknown/);
  keys(m, "a", "q", "Enter");
  assert.equal(mode(m), "Ask");
  for (let h of [7, 8, 13, 14, 21, 22, 36]) {
    for (let w of [31, 32, 47, 48, 75, 76, 112, 120]) {
      Object.assign(m, { w, h });
      assert.ok(render(m).text().includes("Demo"));
    }
  }
});
test("confirmations default to Back and lose authorization on parking", () => {
  let m = reviewed();
  keys(m, "Right", "^P");
  assert.equal(mode(m), "Ask");
  keys(m, "Esc", "Enter");
  assert.ok(!m.d.accepted.radio);
  keys(m, "Enter", "Right");
  m.w = 31;
  keys(m, "Enter");
  assert.ok(!m.d.accepted.radio);
});
test("Friday choices remain independent. No submission on stale evidence or rejected release", () => {
  let m = reviewed();
  keys(m, "Right", "Enter");
  assert.equal(m.d.hold, true);
  assert.deepEqual(m.d.accepted, { radio: true });
  keys(m, "5", "Down", "Enter", "Down", "Enter", "Right", "Enter");
  assert.equal(m.d.choices.friday, "Authorize Fridays");
  keys(m, "4", "r", "Down", "Down", "Enter");
  assert.match(m.notice, /Rejected/);
  keys(m, "Up", "Enter", "Right");
  tick(m, 304000);
  keys(m, "Enter");
  assert.equal(mode(m), "Hunt");
  assert.ok(!m.d.pin);
  assert.match(m.notice, /18 seeders/);
  let b = start(m.d, { resume: true });
  tick(b, 0);
  keys(b, "5", "Enter", "Enter", "Right", "Enter");
  assert.equal(b.d.accepted.visitor, 1978);
  assert.equal(b.d.accepted.radio, true);
});
test("a committed lost answer is recovered once and only equal test bytes yield a receipt", (t) => {
  const session = new Session("unit-" + randomUUID().slice(0, 8));
  t.after(() => fs.rmSync(session.dir, { recursive: true }));
  let m = reviewed();
  keys(m, "Right", "Enter");
  for (let q of ["retained", "inject", "drop"]) action(m, q);
  keys(m, "r", "Down", "Enter", "Right", "Enter");
  assert.equal(m.d.pin, "SOUTH");
  assert.ok(m.d.retained);
  assert.equal(m.d.pending, m.d.key);
  session.save(m.d);
  let stale = session.read();
  m = start(session.read(), { beat: 10 });
  assert.ok(m.lost);
  keys(m, "Enter");
  assert.equal(m.d.key, stale.key);
  session.save(m.d);
  assert.equal(session.save(stale), false);
  for (let n = 0; n <= 6; n++) {
    tick(m, n * 10);
    assert.equal(m.d.stage, Math.min(5, n));
    assert.ok(!m.d.receipt);
  }
  assert.ok(m.publish);
  assert.throws(() => session.publish(m.d), /conflict/);
  published(m, null);
  assert.ok(m.d.block);
  keys(m, "v");
  assert.notEqual(mode(m), "Receipt");
  action(m, "retry");
  keys(m, "Right", "Enter");
  published(m, session.publish(m.d));
  keys(m, "v");
  assert.match(render(m).text(), new RegExp(digest(payload)));
  keys(m, "Esc", "Down", "v");
  assert.notEqual(mode(m), "Receipt");
  assert.equal(m.d.receipt.bytes, payload.length);
  fs.writeFileSync(session.files(m.d)[1], Buffer.alloc(payload.length));
  assert.throws(() => session.receipt(m.d), /conflict/);
});
test("registry, menu completion, presets and deliberate recovery", () => {
  assert.equal(new Set(registry.map((a) => a.id)).size, registry.length);
  for (const p of ["empty", "quiet", "busy", "offline"]) {
    assert.ok(render(demo(p)).text().includes("Demo"));
  }
  let m = demo();
  keys(m, "2", ":", "r", "e", "l", "Tab");
  assert.equal(top(m).ed.value, "Compare releases");
  keys(m, "Enter");
  assert.equal(mode(m), "Hunt");
  keys(m, "Esc", "4", "End", "Up");
  action(m, "resume");
  assert.ok(!m.d.resumed);
  keys(m, "Esc");
  action(m, "stuck");
  action(m, "resume");
  keys(m, "Right", "Enter");
  assert.ok(m.d.resumed);
});

const design = new URL("../../docs/reference/terminal-design.md", import.meta.url);
test(
  "80×24 keyframes agree cell for cell with the four design studies",
  () => {
    const studies = fs
      .readFileSync(design, "utf8")
      .split("## Screen studies")[1]
      .split("```text\n")
      .slice(1, 5);
    const m = start(freshDecisions());
    for (const [i, t] of [240, 1080, 1680, 1920].entries()) {
      tick(m, t);
      const frame = render(m);
      const expected = studies[i].split("\n").slice(0, 24);
      for (const [y, line] of expected.entries()) {
        let demo = line.replace("FRI 18 DEC   ", "Demo 18 DEC  ");
        if (y === 21 && t < 1920) {
          demo = ("  Demo · " + line.slice(2, -1).trimEnd()).padEnd(79) + "│";
        }
        assert.equal(frame.line(y), demo, "Frame " + t + ", row " + (y + 1));
      }
    }
  },
);
test("unknown phrases leave choices alone and filtering keeps the anchor", () => {
  const m = demo();
  keys(m, "a", ..."get everything", "Enter");
  assert.match(m.notice, /Demo understands/);
  assert.deepEqual(m.d.choices, {});
  keys(m, "Esc", "^R");
  assert.equal(mode(m), "List");
  keys(m, "/", "Enter");
  tick(m, 2040);
  const first = m.route.id;
  keys(m, "Down", " ", "f", "^J", "Enter");
  assert.ok(!rows(m).includes("visitor"));
  assert.equal(m.route.id, "visitor");
  keys(m, "F");
  assert.equal(m.route.id, "visitor");
  assert.notEqual(first, m.route.id);
  tick(m, 3920);
  assert.equal(m.route.id, "visitor");
  assert.equal(m.route.sources, 3);
});
test("an abandoned interpretation cannot steal focus and persists as separate choices", () => {
  let m = marks();
  keys(m, "a", ...request, "Enter", "Esc", "i");
  tick(m, 3500);
  assert.equal(mode(m), "Evidence");
  assert.equal(m.d.plans.length, 1);
  assert.equal(m.d.choices.friday, undefined);
  keys(m, "Esc", "5", "Down", "Enter", "Down", "Down", "Enter");
  assert.equal(mode(m), "List");
  assert.deepEqual(rows(m).slice(0, 3), ["radio", "visitor", "friday"]);
});
test("comparison replaces the agent in the split", () => {
  const m = marks();
  Object.assign(m, { w: 48, h: 14 });
  const text = render(m).text();
  assert.match(text, /Second genre/);
  assert.doesNotMatch(text, /Years differ|Agent/);
});

test("filmstrip keeps the same titles and marks across layout and focus changes", () => {
  const m = demo();
  keys(m, "3");
  assert.match(render(m).text(), /FILMSTRIP/);
  keys(m, "Right", " ");
  assert.equal(m.route.id, "quay");
  assert.deepEqual(m.route.marks, ["quay"]);
  for (
    const [w, h] of [
      [48, 14],
      [80, 24],
      [120, 36],
    ]
  ) {
    Object.assign(m, { w, h });
    const screen = render(m);
    assert.ok(screen.roles.flat().includes("sky/ice/1"));
    assert.ok(screen.rows.some((row) => row.includes("▀")));
    assert.match(screen.text(), /Ask about North Quay/);
  }
  keys(m, "Enter");
  assert.equal(mode(m), "Detail");
  keys(m, "Esc", "Left", "b");
  assert.equal(m.route.id, "snow");
  assert.equal(m.route.strip, false);
  assert.deepEqual(m.route.marks, ["quay"]);
  keys(m, "2", "b", " ", "Right", " ", "c");
  assert.equal(m.route.compare, true);
  assert.deepEqual(m.route.marks, ["radio", "visitor"]);
  keys(m, "Esc");
  assert.match(render(m).text(), /FILMSTRIP/);
  keys(m, "a", "b");
  assert.equal(top(m).ed.value, "b");
});

test("wide filmstrip keeps columns aligned as the selection crosses pages", () => {
  const m = demo();
  Object.assign(m, { w: 120, h: 36 });
  keys(m, "2", "b");
  const first = render(m);
  assert.match(first.text(), /Halogen Moon/);
  assert.doesNotMatch(first.text(), /Year +Min +Match/);
  assert.match(first.text(), /Fantasy is its second genre\./);
  keys(m, "Right", "Up");
  assert.equal(m.route.id, "visitor");
  const visitor = render(m).text();
  assert.equal(visitor.match(/70%/g)?.length, 1);
  assert.match(visitor, /LAST FERRY[^\n]*\n[^\n]*70%/);
  keys(m, "Down");
  assert.equal(m.route.id, "moon");
  keys(m, "Down");
  assert.equal(m.route.id, "port");
  assert.match(render(m).text(), /8 \/ 12/);
  keys(m, "Up");
  assert.equal(m.route.id, "moon");
  Object.assign(m, { w: 80, h: 24 });
  keys(m, "Up");
  assert.equal(m.route.id, "august");
});

test("focus leaves the selected poster visible and keycaps stay inside the action row", () => {
  const m = demo();
  const normal = render(m);
  assert.equal(normal.roles[12][18], "ice");
  Object.assign(m, { w: 120, h: 36 });
  const wide = render(m);
  assert.equal(wide.roles[12][3], "");
  assert.equal(wide.roles[12][20], "sky/ice/1");
  keys(m, "2", "b");
  const active = render(m);
  const y = active.rows.findIndex((row) => row.join("").includes("› Radio Salt"));
  assert.ok(y > 0);
  assert.equal(active.roles[y][20], "sky/ice/1");
  keys(m, "Tab");
  const blurred = render(m);
  assert.equal(blurred.roles[y][20], "ice//4");
  assert.equal(blurred.line(y).slice(18, 38), active.line(y).slice(18, 38));
  keys(m, "S-Tab");
  assert.equal(render(m).roles[y][20], "sky/ice/1");
});

test("release gauges follow pin A and the highlighted release after sorting", () => {
  const m = demo();
  keys(m, "2", "r", "Down");
  let screen = render(m);
  assert.match(screen.line(11), /A +NORTH.*2.4 GiB.*42 seeds/);
  assert.match(screen.line(12), /B +SOUTH.*1.8 GiB.*21 seeds/);
  keys(m, " ", "s", "Down");
  screen = render(m);
  assert.match(screen.line(11), /A +SOUTH.*1.8 GiB.*21 seeds/);
  assert.match(screen.line(12), /B +CLOUD.*2.0 GiB.*2 seeds/);
  assert.doesNotMatch(screen.text(), /0.6 GiB smaller/);
});

test("the transfer highlight stays inside measured fill and stops at seeding", () => {
  const m = reviewed();
  keys(m, "Right", "Enter", "r", "Down", "Enter", "Right", "Enter");
  tick(m, 3300);
  tick(m, 5000);
  tick(m, 5080);
  let frame = render(m);
  assert.match(frame.text(), /64% receiving/);
  const fill = frame.line(4);
  assert.ok(frame.roles[4].includes("glint"));
  tick(m, 5240);
  const next = render(m);
  assert.equal(next.line(4), fill);
  assert.notDeepEqual(next.roles[4], frame.roles[4]);
  m.mode = "Still";
  assert.ok(!render(m).roles[4].includes("glint"));
  tick(m, 6700);
  tick(m, 8400);
  frame = render(m);
  assert.match(frame.text(), /100% · Seeding/);
  assert.match(frame.line(4), /Receive.*Seed.*Copy.*Verify/);
  assert.doesNotMatch(frame.line(4), /█/);
  assert.ok(!m.d.receipt);
});

test("ASCII and monochrome retain poster detail and selection", () => {
  const m = demo("friday", { ascii: true, color: "mono" });
  keys(m, "2", "b", "Right");
  const frame = render(m);
  assert.doesNotMatch(frame.text(), /[^\x00-\x7f]/);
  assert.match(frame.text(), /> The Visitor/);
  assert.match(frame.ansi(), /\x1b\[0;7;1m/);
});

test("illustrated details keep evidence readable and leave the caller intact", () => {
  for (
    const [w, h] of [
      [80, 24],
      [120, 36],
    ]
  ) {
    const m = demo("friday", { color: "true" });
    Object.assign(m, { w, h });
    keys(m, "Enter");
    const s = render(m);
    assert.match(s.text(), /Detail \/ Tonight/);
    assert.match(s.text(), /2.1 GiB simulated/);
    assert.match(s.text(), /✓ Verified 18:36/);
    assert.match(s.text(), /a Ask about The Snow Line/);
    assert.match(s.ansi(), /38;2;/);
    assert.ok(s.roles.flat().includes("midnight/midnight"));
    keys(m, "i");
    assert.match(render(m).text(), /Picked 10:03/);
    keys(m, "Esc", "Esc");
    assert.equal(mode(m), "List");
    assert.equal(m.route.id, "snow");
  }
  for (const flags of [{ ascii: true }, { ssh: true }, { plain: true }]) {
    const m = demo();
    Object.assign(m, flags);
    keys(m, "Enter");
    const s = render(m);
    assert.match(s.text(), /Picked 10:03/);
    assert.ok(!s.roles.flat().includes("midnight/midnight"));
    assert.match(s.text(), /2.1 GiB simulated/);
  }
});

test("SGR mouse reports are atomic and never activate a confirmation or editor", () => {
  const d = new Decoder();
  const stamp = { start: 0 };
  assert.deepEqual(d.feed(Buffer.from("\x1b[<0;2"), stamp), []);
  const click = d.feed(Buffer.from("5;22M\x1b[<0;25;22m"), null);
  assert.deepEqual(
    click.map((e) => [e.key, e.button, e.x, e.y, e.stamp]),
    [["Mouse", 0, 24, 21, stamp]],
  );
  assert.deepEqual(d.feed(Buffer.from("\x1b[<32;1;1M\x1b[<0;0;1M")), []);
  const m = demo("friday", { mouse: true });
  Object.assign(m, { w: 120, h: 36 });
  keys(m, "2", "b");
  const s = render(m);
  const target = s.hit(24, 21);
  assert.deepEqual(target, { id: "august" });
  input(m, { ...click[0], target });
  assert.equal(m.route.id, "radio");
  const press = { ...click[0], stamp: null, target };
  input(m, press);
  assert.equal(m.route.id, "august");
  assert.equal(mode(m), "List");
  keys(m, "a");
  input(m, { ...press, target: { place: 0 } });
  assert.equal(mode(m), "Ask");
  assert.equal(top(m).ed.value, "");
  assert.equal(render(m).hit(24, 21), undefined);
  const confirm = reviewed();
  confirm.mouse = true;
  const original = structuredClone(confirm);
  for (const button of [0, 64, 65]) input(confirm, { ...press, button });
  assert.deepEqual(confirm, original);
});

test("Find previews the whole fixture and only Enter starts a new search", () => {
  const m = demo();
  keys(m, " ", "/", ..."salt");
  const before = structuredClone(m.route);
  for (
    const [w, h] of [
      [48, 14],
      [80, 24],
      [120, 36],
    ]
  ) {
    Object.assign(m, { w, h });
    const frame = render(m);
    assert.match(frame.text(), /1 local match/);
    assert.match(frame.text(), /Radio Salt \(1986\)/);
  }
  keys(m, "Tab");
  assert.equal(mode(m), "Completion");
  assert.deepEqual(top(m).matches, ["radio"]);
  assert.match(render(m).text(), /Suggestions \/ salt/);
  keys(m, "Enter");
  assert.equal(mode(m), "Find");
  assert.equal(top(m).ed.value, "Radio Salt");
  assert.deepEqual(m.route, before);
  assert.equal(m.gen, 0);
  keys(m, "^U", ..."1973", "Tab", "Enter");
  assert.equal(top(m).ed.value, "Halogen Moon");
  keys(m, "Enter");
  assert.equal(m.gen, 1);
  assert.equal(m.route.sources, 0);
  tick(m, 2040);
  assert.equal(m.route.id, "moon");
  keys(m, "Esc");
  assert.deepEqual(m.route, before);
});

test("Find keeps missing titles explicit and never inserts a suggestion from a later generation", () => {
  const m = demo();
  keys(m, "/", ..."bogus");
  assert.match(render(m).text(), /No local matches/);
  keys(m, "Tab");
  assert.deepEqual(top(m).matches, []);
  keys(m, "Esc", "Esc", "2", "r", "/", ..."salt");
  assert.doesNotMatch(render(m).text(), /local match/);
  keys(m, "Tab");
  assert.deepEqual(top(m).matches, []);
  keys(m, "Esc", "Esc", "Esc", "/", ..."glass", "Tab");
  assert.deepEqual(top(m).matches, ["glass", "orchard"]);
  keys(m, "Down", "Enter");
  assert.equal(top(m).ed.value, "The Glass Orchard · S02E03");
});

test("Actions keeps Resume under the pointer when its eligibility expires", () => {
  const m = demo();
  keys(m, "4", "End", "Up");
  action(m, "stuck");
  keys(m, ":", "Down");
  const sheet = top(m);
  const active = () => menu(m, sheet)[sheet.i];
  assert.equal(active().id, "resume");
  assert.equal(active().reason, undefined);
  assert.match(render(m).text(), /Read status and network guard/);
  tick(m, m.now + 15001);
  assert.equal(active().id, "resume");
  assert.equal(active().reason, "Check transfer again");
  keys(m, "Enter");
  assert.equal(mode(m), "Actions");
  assert.equal(m.d.resumed, undefined);
  keys(m, "Home");
  assert.equal(active().id, "check");
});

test("fast drawing characters and complex names match Unicode grapheme boundaries", () => {
  const reference = new Intl.Segmenter("en", { granularity: "grapheme" });
  for (
    const value of [
      "› Tonight  ·  ✓ 21:32",
      "▀▄▀   ━━╱╲",
      "🧑🏿‍🚀  é  白夜",
      "क्ष",
      "\r\n",
      "🇨🇦",
      "♟️",
    ]
  ) {
    assert.deepEqual(
      split(value),
      Array.from(reference.segment(value), (g) => g.segment),
    );
  }
});

test("SSH limits Find repaint traffic and keeps every match available under Tab", () => {
  const m = demo("friday", { ssh: true, color: "true" });
  Object.assign(m, { w: 120, h: 36 });
  keys(m, "/", "a");
  let previous = render(m);
  const total = Number(previous.text().match(/(\d+) local matches/)[1]);
  assert.ok(total > 3);
  let bytes = 0;
  for (let i = 0; i < 20; i++) {
    keys(m, i % 2 ? "BS" : "b");
    const s = render(m);
    bytes += Buffer.byteLength(s.ansi(previous));
    previous = s;
  }
  assert.ok(bytes <= 12288, String(bytes));
  keys(m, "Tab");
  assert.equal(top(m).matches.length, total);
});

test("tmux and application cursor keys survive split reads without entering the editor", () => {
  const decoder = new Decoder();
  for (
    const [input, expected] of [
      ["[1~", "Home"],
      ["[4~", "End"],
      ["[7~", "Home"],
      ["[8~", "End"],
      ["OH", "Home"],
      ["OF", "End"],
      ["OA", "Up"],
      ["OB", "Down"],
      ["OC", "Right"],
      ["OD", "Left"],
    ]
  ) {
    const events = [...("\x1b" + input)].flatMap((key) => decoder.feed(Buffer.from(key)));
    assert.deepEqual(events.map((e) => e.key), [expected]);
  }
});

function pagedDemo() {
  const m = demo();
  m.shared = { paged: true, samples: new Map(), status: "Reconnecting" };
  m.route.id = undefined;
  m.route.window = {
    revision: randomUUID(),
    observedAt: "2000-01-01T19:20:07Z",
    freshness: "current",
    ids: [],
    titles: 5000,
    decisions: 1,
    unread: 0,
    transfers: 6,
    total: 0,
  };
  m.fresh = freshness(m);
  return m;
}

test("a saved name is no evidence for the status or transfer of a missing row", () => {
  const m = pagedDemo();
  const hash = "f".repeat(40);
  const row = { id: "m-2", title: "Archive 2", key: "m-2", label: "Verified on disk", hash };
  const selected = { ...row, id: "m-3", key: "m-3", title: "Archive 3", hash: undefined };
  try {
    remember([row, selected], m);
    m.shared.samples.set(hash, { time: Date.now(), percent: 93 });
    Object.assign(m.shared, { status: "", evidence: 1 });
    const page = m.route.window;
    Object.assign(page, {
      items: [selected],
      ids: [selected.id],
      total: 1,
      start: 0,
      evidence: 1,
      observedAt: new Date().toISOString(),
    });
    Object.assign(m.route, { id: row.id, place: 2, marks: [row.id, selected.id], compare: true });
    m.fresh = freshness(m);
    assert.equal(m.fresh, "Current");
    assert.equal(windowCard(page, row.id), undefined);
    assert.equal(reading(m, row.id), undefined);
    assert.equal(state(m, row.id), "Not in this reading");
    assert.equal(state(m, row.id, { items: [row] }), "93% received");
    page.pin = row;
    assert.equal(windowCard(page, row.id), row);
    assert.equal(state(m, row.id), "93% received");
    delete page.pin;
    const comparison = render(m).text();
    assert.match(comparison, /Not in view/);
    assert.doesNotMatch(comparison, /93%/);
  } finally {
    forgetCards();
  }
});

test("the paged badge and last known date fit together during a reconnect", () => {
  const m = pagedDemo();
  for (const [w, h] of [[32, 8], [40, 10], [48, 14], [76, 22], [80, 24], [112, 30], [120, 36]]) {
    Object.assign(m, { w, h });
    const line = render(m).text().split("\n")[0];
    assert.match(line, /Paged\b.* Reconnecting 2000-01-01/);
  }
  m.shared.status = "";
  assert.equal(freshness(m), "Stale 2000-01-01");
  m.route.window.freshness = "historical";
  assert.equal(freshness(m), "Historical 2000-01-01");
  delete m.route.window;
  m.shared.status = "Unavailable";
  assert.equal(freshness(m), "Unavailable");
});

test("a notice in a small shared pane cannot detach a progress figure from its evidence", () => {
  const m = pagedDemo();
  const hash = "e".repeat(40);
  m.shared.status = "";
  m.route.window.lead = { title: "North Quay · S01E01", hash };
  m.notice = "Sort · delivery";
  for (const [w, h] of [[48, 14], [63, 18], [75, 21], [80, 20]]) {
    Object.assign(m, { w, h });
    for (const stale of [false, true]) {
      const time = Date.now() - (stale ? 5000 : 0);
      const observedAt = new Date(time).toISOString();
      m.shared.samples.set(hash, { time, observedAt, percent: 97 });
      const screen = render(m).text();
      assert.match(screen, /Sort · delivery/);
      assert.match(screen, /North Quay.*97%/);
      assert.ok(screen.includes((stale ? "Saved " : "Seen ") + observedAt.slice(11, 19) + " UTC"));
    }
  }
});

test("live transfer progress stays visible during a dated catalog refresh until its own expiry", () => {
  const m = pagedDemo();
  m.shared.status = "";
  m.route.window.lead = { title: "North Quay E01", hash: "a".repeat(40) };
  m.fresh = freshness(m);
  const header = () => render(m).text().split("\n")[0];
  for (const w of [80, 120]) {
    m.w = w;
    const sample = { time: Date.now(), observedAt: new Date().toISOString(), percent: 87 };
    m.shared.samples.set(m.route.window.lead.hash, sample);
    assert.match(header(), /Live E01 87% .*Stale 2000-01-01/);
    sample.time -= 4001;
    assert.doesNotMatch(header(), /Live|87%/);
    assert.match(header(), /Stale 2000-01-01/);
  }
});

test("the last frame before expiry dates the list and transfer together", () => {
  const m = pagedDemo(), page = m.route.window;
  const clock = Date.now;
  const start = clock();
  try {
    const hash = "a".repeat(40);
    page.lead = { title: "North Quay E01", hash };
    m.w = 80;
    Object.assign(m.shared, { status: "", evidence: 10, revision: page.revision });
    Object.assign(page, { evidence: 10, observedAt: new Date(start).toISOString() });
    const time = start + 16000;
    m.shared.samples.set(hash, { time, observedAt: new Date(time).toISOString(), percent: 88 });
    Date.now = () => start + 19959;
    m.fresh = freshness(m);
    assert.equal(m.fresh, "Current");
    assert.match(render(m).text(), /E01 88%/);
    Date.now = () => start + 19960;
    m.fresh = freshness(m);
    assert.match(m.fresh, /^Stale /);
    const screen = render(m).text();
    assert.doesNotMatch(screen.split("\n")[0], /88%|Current/);
    assert.ok(screen.includes("Saved " + new Date(time).toISOString().slice(11, 19) + " UTC"));
  } finally {
    Date.now = clock;
  }
});

test("a backward clock step cannot revive an expired list or transfer", () => {
  const m = pagedDemo(), page = m.route.window;
  Object.assign(m.shared, { status: "", evidence: 1, revision: page.revision });
  const now = Date.now(), tick = performance.now();
  Object.assign(page, {
    observedAt: new Date(now - 19900).toISOString(),
    evidence: 1,
    since: tick - 20000,
  });
  const sample = { time: now - 3900, since: tick - 4000 };
  assert.equal(currentWindow(m, page), false);
  assert.match(freshness(m), /^Stale /);
  assert.equal(liveSample(m, sample), false);
  assert.equal(currentWindow(m, { ...page, since: tick - 19500 }), true);
  assert.equal(liveSample(m, { ...sample, since: tick - 3500 }), true);
});

test("a cached route or preview needs its own unexpired observation of the active revision", () => {
  const m = pagedDemo();
  const p = m.route.window;
  Object.assign(m.shared, { status: "", evidence: 10, revision: p.revision });
  p.observedAt = new Date().toISOString();
  p.evidence = 10;
  assert.equal(freshness(m), "Current");
  for (
    const change of [
      { evidence: 9 },
      { revision: randomUUID() },
      { freshness: "stale" },
      { observedAt: new Date(Date.now() - 20000).toISOString() },
      { observedAt: new Date(Date.now() + 20000).toISOString() },
    ]
  ) {
    assert.equal(currentWindow(m, { ...p, ...change }), false);
  }
  m.shared.evidence++;
  assert.match(freshness(m), /^Stale /);
  m.shared.status = "Reconnecting";
  assert.equal(currentWindow(m, { ...p, evidence: 11 }), false);
});

test("following Recent keeps the selected pin through the next Queue page", () => {
  const m = demo();
  m.shared = { samples: new Map(), status: "" };
  m.ready = true;
  const pin = { id: "m-3", title: "Radio Salt", recent: true, delivered: "2026-12-19T00:14:00Z" };
  const active = { id: "m-4", title: "A Different Film" };
  Object.assign(m.route, { place: 3, id: pin.id, activeOnly: true, queueLine: 1 });
  assert.deepEqual(rows(m), []);
  remember([pin, active], m);
  m.route.window = { pin, ids: [active.id], items: [active] };
  assert.deepEqual(rows(m), [active.id, pin.id]);
  assert.equal(state(m, pin.id), "Now in Recent · Enter follow");
  keys(m, "Enter");
  assert.equal(m.route.activeOnly, false);
  assert.deepEqual(rows(m), [active.id, pin.id]);
  m.route.window = { ids: [active.id, pin.id], items: [active, pin] };
  assert.deepEqual(rows(m), [active.id, pin.id]);
  assert.equal(state(m, pin.id), "Verified 00:14 · Recent");
});

test("Tonight groups demo and installed records at both reading sizes", () => {
  for (const [w, h] of [[80, 24], [150, 42]]) {
    const m = demo();
    Object.assign(m, { w, h });
    assert.match(render(m).text(), /ARRIVED SINCE[\s\S]*IN FLIGHT[\s\S]*YOUR CALL/);
    const items = [
      {
        id: "m-23",
        key: "m-23",
        title: "Restored movie",
        year: 2022,
        section: "arrived",
        phase: "library",
        label: "Verified",
      },
      {
        id: "e-11",
        key: "e-11",
        title: "Next episode",
        section: "flight",
        phase: "download",
        label: "Queued",
      },
      {
        id: "msg-12",
        title: "Review episode choice",
        subtitle: "Which season?",
        section: "decision",
        phase: "decision",
        label: "Question",
      },
    ];
    m.shared = { samples: new Map(), status: "Current" };
    m.installed = true;
    remember(items, m);
    m.route.id = "msg-12";
    m.route.window = {
      ids: items.map((r) => r.id),
      items,
      total: 3,
      revision: "fixture-1",
      observedAt: "2026-12-22T14:00:00.000Z",
      start: 0,
      unread: 1,
      decisions: 1,
      transfers: 1,
    };
    const screen = render(m).text();
    assert.match(
      screen,
      /ARRIVED[\s\S]*Restored movie[\s\S]*IN FLIGHT[\s\S]*Next episode[\s\S]*YOUR CALL[\s\S]*Review episode choice/,
    );
    if (w === 150) {
      m.ssh = true;
      m.route.id = "m-23";
      assert.match(render(m).text(), /FILMSTRIP/);
    }
    forgetCards();
  }
});
