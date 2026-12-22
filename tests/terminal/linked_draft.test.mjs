import assert from "node:assert/strict";
import test from "node:test";
import {
  ask,
  draftLink,
  freshDecisions,
  go,
  input,
  start,
  tick,
  top,
} from "../../terminal/model.mjs";
import { render } from "../../terminal/view.mjs";

const parent = "msg-" + "f".repeat(64);
const incident = "incident:" + "a".repeat(64);
function installed() {
  const m = start(freshDecisions("friday"), { motion: "Skip" });
  tick(m, 1920);
  m.owner = true;
  m.installed = true;
  m.shared = { samples: new Map(), evidence: 1, paged: false };
  m.commands = { actions: [] };
  return m;
}
const press = (m, key) => input(m, { key });

test("invalid or ambiguous thread context is not turned into an unlinked draft", () => {
  const m = installed();
  for (
    const link of [
      {},
      { parent: "" },
      { previous: parent, parent },
      { subject: "a\n" },
      { parent: "msg-1" },
      { subject: 42 },
      { subject: "a".repeat(161) },
      { previous: 1 },
      { subject: [incident] },
      { subject: "abc\x1b[2J" },
    ]
  ) {
    assert.equal(draftLink(link), undefined);
    ask(m, undefined, link);
    assert.equal(top(m), undefined);
  }
  assert.deepEqual(draftLink({ previous: parent, unexpected: true }), {
    previous: parent,
    subject: undefined,
    parent: undefined,
  });
});

test("a parked reply keeps its original thread when invoked from an incident", () => {
  const m = installed();
  ask(m, undefined, { parent, subject: "m-1" });
  input(m, { key: "Paste", text: "Draft \u2605" });
  const original = top(m);
  press(m, "Esc");
  ask(m, undefined, { subject: incident });
  assert.equal(top(m), original);
  assert.equal(top(m).link.subject, "m-1");
  assert.equal(top(m).link.parent, parent);
  assert.equal(top(m).ed.value, "Draft \u2605");
  assert.match(m.notice, /original subject/);
  press(m, "^R");
  press(m, "Down");
  press(m, "Enter");
  assert.equal(top(m), original);
  assert.deepEqual(top(m).ids, []);
  assert.equal(top(m).link, undefined);
  assert.equal(top(m).ed.value, "Draft \u2605");
});

test("changing places never discards the text or turns an incident into the selected row", () => {
  const m = installed();
  ask(m, undefined, { subject: incident });
  input(m, { key: "Paste", text: "Explain this provider outage" });
  go(m, 2, "m-99");
  ask(m, "m-99");
  assert.equal(top(m).link.subject, incident);
  assert.equal(top(m).ed.value, "Explain this provider outage");
  for (const [w, h] of [[80, 24], [100, 30], [144, 44]]) {
    m.w = w;
    m.h = h;
    const screen = render(m);
    assert.match(screen.text(), /incident:aaaa/);
  }
});
