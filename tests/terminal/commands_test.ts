import { strict as assert } from "node:assert";
import { Request as Read } from "../../src/owner/protocol.ts";
import {
  permittedOperations,
  Request,
  TerminalFrame,
  terminalOperations,
} from "../../src/library_contract.ts";
import { commandDigest, Get, Intake } from "../../extensions/models/_lib/terminal_command.ts";

const common = {
  v: 2,
  key: crypto.randomUUID(),
  installation: crypto.randomUUID(),
  generation: crypto.randomUUID(),
};
const frame = {
  ...common,
  op: "episode.get",
  target: "msg-" + "a".repeat(64),
  ifMatch: "b".repeat(64),
  slot: 0,
  input: {
    resolutionId: crypto.randomUUID(),
    evidence: "c".repeat(64),
    selection: { scope: "episode", season: 1, episode: 2 },
    candidate: { title: "Hoardarr Fixture Series", year: 2026, tmdbId: 1 },
  },
};
Deno.test("write operations have no route through subscribers, v1 or unknown endpoints", () => {
  for (const role of ["observer", "board", "operator", "adapter.local", "terminal", "unknown"]) {
    assert.deepEqual(terminalOperations(role, true), []);
    for (const op of terminalOperations("terminal-owner", true)) {
      assert(!permittedOperations(role).includes(op));
      assert(!Read.safeParse({ ...frame, op }).success);
      assert(!Request.safeParse({ ...frame, op }).success);
    }
  }
  assert.deepEqual(terminalOperations("terminal-owner", false), ["command.status"]);
});
Deno.test("strict v2 command union rejects widening, caller authority and privileged text", () => {
  const get = Get.parse(frame);
  assert.equal(
    commandDigest(get),
    commandDigest(
      Get.parse({
        ...get,
        input: {
          ...get.input,
          candidate: { tmdbId: 1, year: 2026, title: get.input.candidate.title },
        },
      }),
    ),
  );
  for (
    const patch of [
      { actor: "board" },
      { role: "operator" },
      { slot: 1 },
      { v: 3 },
      { input: { ...get.input, defer: true } },
      { input: { ...get.input, selection: { scope: "series" } } },
      { ifMatch: "short" },
      { op: "messages.put" },
    ]
  ) {
    assert(!TerminalFrame.safeParse({ ...get, ...patch }).success);
  }
  for (
    const text of [
      "/brief save {}",
      "Get these",
      "Get Fixture S01E02\n",
      "Get Fixture S01E02 and follow",
    ]
  ) {
    assert(!TerminalFrame.safeParse({ ...common, op: "episode.review", input: { text } }).success);
  }
  for (
    const patch of [
      { generation: crypto.randomUUID() },
      { target: "msg-" + "d".repeat(64) },
      { ifMatch: "d".repeat(64) },
      { key: crypto.randomUUID() },
      { installation: crypto.randomUUID() },
      { input: { ...get.input, evidence: "d".repeat(64) } },
    ]
  ) {
    assert.notEqual(commandDigest(get), commandDigest(Get.parse({ ...get, ...patch })));
  }
});

Deno.test("library commands bind review, subject, choice and export confirmation", () => {
  const review = { ...common, op: "library.review", target: "m-3" };
  assert(TerminalFrame.safeParse(review).success);
  const apply = {
    ...review,
    op: "library.apply",
    key: crypto.randomUUID(),
    review: review.key,
    ifMatch: "a".repeat(64),
    choice: 0,
  };
  const parsed = Intake.parse(apply);
  for (
    const patch of [
      { actor: "owner" },
      { target: "m-0" },
      { target: "m-3/other" },
      { target: "" },
      { review: undefined },
      { choice: -1 },
      { choice: 100 },
      { choice: 0.5 },
      { ifMatch: undefined },
      { exportConfirmed: false },
      { path: "/tmp/other" },
      { files: [] },
      { hash: "b".repeat(40) },
      { action: "remove" },
    ]
  ) assert(!TerminalFrame.safeParse({ ...apply, ...patch }).success);
  for (
    const patch of [
      { key: crypto.randomUUID() },
      { review: crypto.randomUUID() },
      { generation: crypto.randomUUID() },
      { installation: crypto.randomUUID() },
      { ifMatch: "b".repeat(64) },
      { target: "e-3" },
      { choice: 1 },
      { exportConfirmed: true },
    ]
  ) {
    assert.notEqual(commandDigest(parsed), commandDigest(Intake.parse({ ...apply, ...patch })));
  }
  for (const candidate of [review, apply]) {
    assert(!Read.safeParse(candidate).success);
    assert(!Request.safeParse(candidate).success);
  }
});

Deno.test("a release decision binds one reviewed hash and carries no provider instructions", () => {
  const review = { ...common, op: "release.review", target: "m-3", fresh: true };
  const apply = {
    ...common,
    key: crypto.randomUUID(),
    op: "release.apply",
    target: "m-3",
    mode: "choose",
    review: review.key,
    edition: crypto.randomUUID(),
    ifMatch: "c".repeat(64),
    infoHash: "a".repeat(40),
  };
  const parsed = Intake.parse(apply);
  for (const c of [review, apply]) {
    assert(TerminalFrame.safeParse(c).success);
    assert(!Read.safeParse(c).success && !Request.safeParse(c).success);
    for (
      const patch of [
        { actor: "owner" },
        { provider: "fixture" },
        { locator: "private" },
        { authorization: "x" },
        { target: "s-1" },
        { target: "e-0" },
        { grant: true },
        { quota: 1 },
        { ignorePolicy: true },
      ]
    ) {
      assert(!TerminalFrame.safeParse({ ...c, ...patch }).success);
    }
  }
  for (
    const patch of [
      { target: "e-105" },
      { mode: "switch" },
      { edition: crypto.randomUUID() },
      { review: crypto.randomUUID() },
      { generation: crypto.randomUUID() },
      { installation: crypto.randomUUID() },
      { infoHash: "b".repeat(40) },
      { ifMatch: "d".repeat(64) },
    ]
  ) {
    assert.notEqual(commandDigest(parsed), commandDigest(Intake.parse({ ...apply, ...patch })));
  }
});
