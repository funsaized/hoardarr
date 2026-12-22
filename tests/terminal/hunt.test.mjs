import test from "node:test";
import assert from "node:assert/strict";
import { Screen } from "../../terminal/screen.mjs";
import { drawHunt, huntKey } from "../../terminal/hunt.mjs";
import { input } from "../../terminal/model.mjs";
function pane() {
  const rows = Array.from(
    { length: 200 },
    (_, i) => ({
      name: "Radio.Salt.1986.1080p.WEB-DL-" + i + ".mkv",
      infoHash: i.toString(16).padStart(40, "0"),
      sizeBytes: 200 - i,
      seeders: 200 - i,
      source: i % 2 ? "Pier" : "Beam",
      reasons: i < 150 ? [] : ["too-large"],
      variants: [],
    }),
  );
  const observedAt = new Date().toISOString(), edition = crypto.randomUUID();
  const h = {
    target: "m-3",
    title: "Radio Salt",
    rows,
    recommendation: rows[0].infoHash,
    sources: { Pier: true, Beam: true, Coast: false },
    observedAt,
    expires: new Date(Date.now() + 300000).toISOString(),
    edition,
    claims: [],
    prior: [],
    attemptsLeft: 3,
    floor: 0,
  };
  const s = {
    i: 0,
    kind: "Episode",
    command: {},
    hunt: true,
    result: { hunt: h },
    phase: "review",
  };
  const m = {
    mouse: true,
    stack: [s],
    w: 80,
    h: 24,
    route: {
      marks: ["keep"],
      filter: "untouched",
      window: { freshness: "current", since: performance.now(), observedAt },
    },
    shared: {},
  };
  const calls = [];
  function render(w = 80, height = 24) {
    m.w = w;
    m.h = height;
    const screen = new Screen(w, height, { mouse: true, ascii: true });
    drawHunt(screen, m, s);
    return screen;
  }
  const key = (k, deliberate = true) =>
    huntKey(
      m,
      s,
      k,
      deliberate,
      (c) => calls.push(c),
      () => {},
      () => !m.shared.revoked && m.w >= 48 && m.h >= 14,
    );
  m.commands = { key: (_, k, d) => key(k, d) };
  return { m, s, h, calls, render, key };
}
test("sort, filter and the mouse preserve the hash pair across twenty-row pages", () => {
  const { s, m, h, calls, render, key } = pane();
  key("PgDn");
  assert.equal(s.i, 20);
  key(" ");
  key("PgDn");
  for (let i = 0; i < 5; i++) {
    key("s");
    assert.equal(s.i, 40);
    assert.equal(h.recommendation, h.rows[0].infoHash);
  }
  key("f");
  const screen = render(120, 40);
  assert.equal(screen.targets.length, 20);
  input(m, { key: "Mouse", target: { release: 9, edition: crypto.randomUUID() }, button: 0 });
  assert.equal(s.i, 40);
  input(m, { key: "Mouse", target: screen.targets[2].data, button: 0 });
  assert.equal(s.i, 42);
  assert.equal(s.anchor, h.rows[20].infoHash);
  key("Enter", false);
  assert.equal(s.phase, "review");
  key("Esc");
  assert.deepEqual(m.route.marks, ["keep"]);
  assert.equal(m.route.filter, "untouched");
  assert.equal(calls.length, 0);
});
test("guard confirmation through clipping, source loss, expiry and command keys", () => {
  const { s, m, h, calls, render, key } = pane();
  key("Down");
  key("Enter");
  render(48, 14);
  key("Right");
  assert(!s.yes);
  key("PgDn");
  key("PgDn");
  key("Right");
  assert(s.yes);
  render(47, 13);
  assert(!s.yes);
  render();
  key("Right");
  m.shared.revoked = true;
  render();
  key("Enter");
  assert(!s.yes);
  m.shared.revoked = false;
  h.expires = "2000-01-01T00:00:00.000Z";
  key("Right");
  key("Enter");
  assert.equal(calls.length, 0);
  h.expires = new Date(Date.now() + 300000).toISOString();
  key("Right");
  key("Enter");
  assert.equal(calls[0].infoHash, h.rows[1].infoHash);
  assert.equal(calls[0].edition, h.edition);
});

test("the release picker accepts local catalog IDs and rejects imprecise numeric targets", async () => {
  const { huntFrame } = await import("../../terminal/hunt.mjs");
  const frame = (target) => huntFrame({ op: "release.review", target });
  assert.ok(frame("m-4701691078562741"));
  assert.ok(frame("e-9007199254740991"));
  assert.ok(!frame("s-4701691078562741"));
  assert.ok(!frame("m-9007199254740992"));
  assert.ok(!frame("m-9007199254740993"));
});
