import assert from "node:assert/strict";
import {
  EffectFrame,
  effectInput,
  ownerReads,
  publicValue,
  ReadFrame,
} from "../../src/owner/owner-protocol.ts";
import { operationArguments, parseCommand } from "../../src/owner/operations.ts";
import { PreferenceChange, preferenceChange } from "../../extensions/models/_lib/owner_taste.ts";
import { artworkRevision, ArtworkUpdate } from "../../extensions/models/_lib/artwork.ts";
import { installedChoice } from "../../extensions/models/_lib/release_choice.ts";
import { libraryItemId } from "../../extensions/models/_lib/catalog_identity.ts";
import { ownerTransition, OwnerVerb } from "../../extensions/models/_lib/owner_journal.ts";
import { Request } from "../../src/owner/protocol.ts";
import { parseHandle } from "../../terminal/owner-journal.mjs";
import { parseTitle } from "../../terminal/owner-pages.mjs";

const key = crypto.randomUUID(), installation = crypto.randomUUID();
const at = "2026-12-20T20:25:50.416Z";
const base = {
  key,
  installation,
  generation: libraryItemId(installation, "generation:original"),
  revision: crypto.randomUUID(),
  v: 2,
};
function frame(op: string, input: unknown) {
  return effectInput(EffectFrame.parse({ ...base, op, input }));
}
Deno.test("Installed reads and effects never cross the v2 public read socket", () => {
  for (const op of [...OwnerVerb.options, ...ownerReads]) {
    assert(!Request.safeParse({ v: 2, op, input: {} }).success, op);
    assert(!Request.safeParse({ ...base, op, input: {} }).success, op);
    assert(!ReadFrame.safeParse({ ...base, op, input: {} }).success, op);
  }
  for (const op of OwnerVerb.options) assert(!ReadFrame.safeParse({ v: 2, op }).success);
  for (
    const op of [
      "archives.confirm",
      "history.get",
      "work.claim",
      "work.reply",
      "cases.reply",
      "requests.accept",
      "curator.apply",
      "release.apply",
    ]
  ) {
    assert(!ReadFrame.safeParse({ v: 2, op }).success, op);
    assert.throws(() => frame(op, {}));
  }
  assert(!EffectFrame.safeParse({ ...base, op: "messages.put", actor: "operator" }).success);
  assert(!installedChoice(base, crypto.randomUUID()));
  assert(installedChoice(base, installation));
  assert(!installedChoice({ ...base, generation: key }, installation));
});
Deno.test("Installed owner cannot select a grant or remove without the exact preview", () => {
  for (
    const [op, input] of [
      ["messages.put", { text: " /brief auto" }],
      ["messages.put", { key: "a", text: "a" }],
      ["messages.decide", { choice: { settings: { acquisition: "automatic" } } }],
      ["messages.decide", { choice: { proposal: { selection: { downloadAgain: true } } } }],
      ["briefs.save", { settings: { acquisition: "automatic" } }],
      ["titles.request", { selection: { downloadAgain: true } }],
      ["copies.remove", { id: key }],
      ["copies.remove", { id: key, preview: installation, exported: false }],
      ["release.compare", { target: "m-1", fresh: true, key }],
      ["operations.run", { argv: ["recover"] }],
      ["operations.resolve", { action: "pause", target: "m-1", revision: "a".repeat(40) }],
    ] as const
  ) assert.throws(() => frame(op, input));
  assert.equal(frame("messages.put", { text: "when?" }).key, key);
  assert.equal(frame("follows.finale", { episode: 5 }).key, key);
  assert.deepEqual(frame("operations.preview", {}), {});
  assert.deepEqual(operationArguments("discover", {}), ["plan", "--refresh"]);
  const control = {
    target: "m-3",
    revision: "b".repeat(40),
    control: "c".repeat(64),
    action: "pause",
  };
  assert.deepEqual(frame("operations.resolve", control), control);
  assert(!parseCommand("resolve", control));
});
Deno.test("Reservation never executes a second nonce and a finished effect is immutable", () => {
  const stamp = {
    key,
    installation,
    generation: base.generation,
    revision: base.revision,
    nonce: crypto.randomUUID(),
    op: "messages.put" as const,
    uid: 1000,
    actor: "terminal-owner" as const,
    digest: "f".repeat(64),
  };
  const row = ownerTransition(stamp, undefined, at)!;
  assert.equal(ownerTransition(stamp, row, at), null);
  assert.throws(() => ownerTransition({ ...stamp, nonce: key }, row, at));
  const done = { ...stamp, outcome: { state: "complete" as const, result: { id: "r" } } };
  const finished = ownerTransition(done, row, at)!;
  assert.equal(ownerTransition(done, finished, at), null);
  assert.throws(() =>
    ownerTransition({ ...stamp, outcome: { state: "unknown", result: {} } }, finished, at)
  );
  assert.throws(() => ownerTransition(done, null, at));
});
Deno.test("Only approved local selectors resolve, including transitional links", () => {
  const base = "http://127.0.0.1:9184/?";
  assert.deepEqual(parseHandle(base + "view=library&item=e-1&receipt=" + at), {
    type: "receipt",
    value: "e-1",
    at,
  });
  assert.deepEqual(parseHandle("stats:24h"), { type: "stats", value: "24h" });
  assert.deepEqual(parseHandle("thread:msg-" + "b".repeat(64)), {
    type: "thread",
    value: "msg-" + "b".repeat(64),
  });
  for (
    const input of [
      base + "view=library&item=e-1&item=e-2",
      base + "view=library&item=../../home",
      base + "item=m-1&feature=m-2",
      base + "subject=s-1&op=run",
      base + "view=outside",
      base + "item=e-1#redirect",
      "receipt:m-1@2026-02-30T05:00:00.000Z",
      "run:unknown",
      "https://elsewhere.invalid/?item=m-1",
      "http://127.0.0.1:9184@example.org/?view=library",
      "subject:m-1\u001b[2J",
      "stats:2h",
    ]
  ) assert.throws(() => parseHandle(input));
  assert.deepEqual(parseTitle("Get Harbor (1986) S02E03"), {
    query: "Harbor",
    year: 1986,
    selection: { scope: "episode", season: 2, episode: 3 },
  });
});
Deno.test("A preference is an explicit revision-bound vote and carries no grant", () => {
  const input = PreferenceChange.parse({ action: "+", subject: "m-4", revision: 0 });
  const films = [{ catalogId: 4, tmdbId: 465 }];
  const result = preferenceChange(null, input, films, [], at);
  assert.equal(result.votes.length, 1);
  assert.equal(result.votes[0].target, "m-4");
  assert.deepEqual(result.votes[0].genres, []);
  assert.throws(() => preferenceChange(result, input, films, [], at));
  assert.throws(() => preferenceChange(null, input, [...films, ...films], [], at));
  assert.throws(() => PreferenceChange.parse({ ...input, actor: "operator" }));
  const revert = preferenceChange(result, { ...input, action: "undo", revision: 1 }, [], [], at);
  assert.equal(revert.revision, 2);
  assert.equal(revert.votes.length, 0);
});
Deno.test("Reset requires the current choice and untrusted locators never reach the terminal", () => {
  const choice = {
    subject: "m-1",
    source: "https://image.tmdb.org/t/p/w500/test.jpg",
    attribution: "Test",
  };
  const revision = artworkRevision(choice);
  assert(revision);
  assert(ArtworkUpdate.safeParse({ subject: "m-1", reset: true, revision }).success);
  assert(!ArtworkUpdate.safeParse({ subject: "m-1", reset: true }).success);
  assert(!ArtworkUpdate.safeParse({ ...choice, source: choice.source + "?x=1" }).success);
  const out = JSON.stringify(
    publicValue({
      url: "secret",
      text: "\x1b[2J\u202e\n https://invalid/secret",
      magnet: "secret",
      telemetrySession: "secret",
    }),
  );
  assert(!/secret|\u001b|\u202e/.test(out));
});
Deno.test("Saved owner routes preserve the exact list, aliases, page and date", () => {
  const url = "http://127.0.0.1:9184/?";
  assert.deepEqual(parseHandle(url + "view=activity&section=transfers&stage=queued&page=2"), {
    type: "list",
    value: "transfers",
    options: { stage: "queued", page: 2 },
  });
  assert.deepEqual(
    parseHandle(url + "view=catalog&kind=shows&filter=removed&sort=delivered&q=Salt+Bay"),
    {
      type: "list",
      value: "library",
      options: { q: "Salt Bay", kind: "series", filter: "archived", sort: "delivery" },
    },
  );
  assert.deepEqual(parseHandle(url + "view=library&item=s-472&season=0&detailPage=3"), {
    type: "subject",
    value: "s-472",
    options: { season: 0, detailPage: 3 },
  });
  assert.deepEqual(
    parseHandle("https://old.example/?view=activity&section=stats&range=1h", "https://old.example"),
    { type: "stats", value: "1h" },
  );
  for (
    const selector of [
      "view=activity&section=library",
      "view=library&filter=toString",
      "view=library&kind=garbage",
      "view=library&q=x%0a",
      "view=activity&section=feed&stage=all",
      "view=repairs&season=1",
      "view=library&page=0",
      "view=library&page=50001",
      "view=library&item=m-1&ep=",
      "view=library&item=m-1&candidatePage=x",
      "view=library&q=%",
      "view=library&item=m-1&receipt=bad",
    ]
  ) assert.throws(() => parseHandle(url + selector));
});
