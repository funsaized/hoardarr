import { deepStrictEqual, equal, match } from "node:assert/strict";
import { Message } from "../extensions/models/_lib/inbox.ts";
import { movieArchiveIntent, movieArchiveReview } from "../src/movie_archive_review.ts";

const id = (n: number) => "msg-" + String(n).padStart(64, "0");
const cutoff = "2026-12-10T10:36:00.000Z";
const previewId = "ea8fecc2-8aea-4bf3-82a1-05fbd1772e11";
const sha256 = "f".repeat(64);

function turn(n: number, text: string, actor = "board") {
  return Message.parse({
    id: id(n),
    actor,
    input: { key: String(n), text, ...(n === 1 ? {} : { parent: id(n - 1) }) },
    createdAt: cutoff,
    claim: null,
    reply: null,
    requestId: null,
    answeredBy: null,
    dispatch: null,
  });
}

Deno.test("archive review carries the explicit weekly movie scope through the reported conversation", () => {
  const turns = [
    turn(1, "arhive all the movies we downloaded this week (20)"),
    turn(2, "remove now"),
    turn(3, "Remove them now"),
    turn(4, "prepare for review an ill confirm"),
    turn(5, "Prepare for review"),
  ];
  const get = (id: string) => turns.find((turn) => turn.id === id);
  deepStrictEqual(movieArchiveIntent(turns[4], get), {
    period: "week",
    expected: 20,
    asOf: cutoff,
  });
  equal(movieArchiveIntent(turn(2, "Get another film"), get), null);
  equal(movieArchiveIntent(turn(2, "Prepare for review", "external"), get), null);
  equal(movieArchiveIntent(turn(1, "What happens if I remove movies this week?"), get), null);
  equal(movieArchiveIntent(turn(1, "Archive the action movies downloaded this week"), get), null);
  deepStrictEqual(movieArchiveIntent(turn(1, "Archive this week's 20 movies."), get), {
    period: "week",
    expected: 20,
    asOf: cutoff,
  });
});

const date = "2026-12-07T05:00:00.000Z";
const movie = (tmdbId: number, transferredAt: string, archivedAt?: string) => ({
  tmdbId,
  transferredAt,
  archivedAt,
  status: "transferred",
  remotePath: "/library/Movie",
  sha256,
});
const preview = (transferredAt: string) => ({
  previewId,
  fileCount: 1,
  bytes: 4,
  items: [{ key: "m-1", outcome: "would-archive", title: "The Film (2024)" }],
  files: [{
    key: "m-1",
    catalogId: 1,
    transferredAt,
    path: "/library/Movie/film.mkv",
    bytes: 4,
    manifestSha256: sha256,
    recordedSha256: sha256,
    currentSha256: sha256,
  }],
});

Deno.test("weekly review uses calendar dates, skips archived copies, and exposes the verified list", async () => {
  const movies = [
    movie(1, date),
    movie(2, "2026-12-07T04:59:59.000Z"),
    movie(3, date, cutoff),
    movie(4, "2026-12-11T00:00:00.000Z"),
    { ...movie(5, date), sha256: null },
  ];
  const reply = await movieArchiveReview(
    { period: "week", expected: 20, asOf: cutoff },
    movies,
    (ids) => {
      deepStrictEqual(ids, [1]);
      return Promise.resolve(preview(date));
    },
    "America/New_York",
  );
  match(reply.text, /Ready to review 1 movie.*You mentioned 20/);
  deepStrictEqual(reply.removal, {
    id: previewId,
    files: 1,
    bytes: 4,
    titles: ["The Film (2024)"],
  });
  const prior = Message.parse({ ...turn(1, "Archive movies this week"), reply });
  deepStrictEqual(movieArchiveIntent(turn(2, "Prepare for review"), () => prior), { reply });
});

Deno.test("archive review rejects evidence from a changed delivery", async () => {
  const reply = await movieArchiveReview(
    { period: "week", asOf: cutoff },
    [movie(1, date)],
    () => Promise.resolve(preview(cutoff)),
    "America/New_York",
  );
  equal(reply.removal, undefined);
  match(reply.text, /batch changed/);
});
