import { Hash, Subject } from "./release_choice.ts";
import { Hunt } from "./hunt.ts";
/** Offline owner intake only. The peer broker supplies the principal, never the wire. */
// deno-lint-ignore no-import-prefix -- Swamp extensions must pin their own imports.
import { z } from "npm:zod@4.5.1";
import { digest } from "./briefs.ts";
import { Composition, MessageId } from "./inbox.ts";
import { RequestId } from "./requests.ts";

const uuid = z.uuid(), hash = z.string().regex(/^[a-f0-9]{64}$/);
const base = { v: z.literal(2), installation: uuid, generation: uuid, key: uuid };
export const episodeText = "Get Fixture S01E02";
export const Candidate = z.strictObject({
  tmdbId: z.number().int().positive(),
  title: z.string().min(1).max(100),
  year: z.number().int().min(1800).max(2200),
});
export const Episode = z.strictObject({
  scope: z.literal("episode"),
  season: z.literal(1),
  episode: z.literal(2),
});
export const Review = z.strictObject({
  ...base,
  op: z.literal("episode.review"),
  input: z.strictObject({ text: z.literal(episodeText) }),
});
export const Get = z.strictObject({
  ...base,
  op: z.literal("episode.get"),
  target: MessageId,
  slot: z.literal(0),
  ifMatch: hash,
  input: z.strictObject({
    resolutionId: uuid,
    evidence: hash,
    candidate: Candidate,
    selection: Episode,
  }),
});
const subject = z.string().regex(
  /^(?:[me]-[1-9]\d{0,15}|review-tracked-[a-f0-9]{32}-episodes|tracked-[a-f0-9]{32}-status)$/,
);
const LibraryReview = z.strictObject({ ...base, op: z.literal("library.review"), target: subject });
const LibraryApply = z.strictObject({
  ...base,
  op: z.literal("library.apply"),
  target: subject,
  review: uuid,
  ifMatch: hash,
  choice: z.number().int().min(0).max(99),
  exportConfirmed: z.literal(true).optional(),
});
export const LibraryEvidence = z.strictObject({
  lines: z.array(z.string().max(4096)).max(1000),
  choices: z.array(z.string().max(128)).max(100),
  ifMatch: hash,
  expires: z.iso.datetime(),
});
const HuntReview = z.strictObject({
  ...base,
  op: z.literal("release.review"),
  target: Subject,
  fresh: z.boolean(),
});
const HuntApply = z.strictObject({
  ...base,
  op: z.literal("release.apply"),
  target: Subject,
  review: uuid,
  edition: uuid,
  ifMatch: hash,
  mode: z.enum(["choose", "hold", "automatic", "switch"]),
  infoHash: Hash.optional(),
});
const Compose = z.strictObject({ ...base, op: z.literal("curator.compose"), input: Composition });
const DeskReview = z.strictObject({
  ...base,
  op: z.literal("curator.review"),
  section: z.enum(["plan", "taste", "friday", "lineup", "legacy", "refine"]),
  target: Subject.optional(),
});
const DeskApply = z.strictObject({
  ...base,
  op: z.literal("curator.apply"),
  review: uuid,
  choice: z.int().min(0).max(99),
  ifMatch: hash,
});
export const Intake = z.discriminatedUnion("op", [
  Compose,
  DeskReview,
  DeskApply,
  Review,
  Get,
  HuntReview,
  HuntApply,
  LibraryReview,
  LibraryApply,
]);
export type Intake = z.infer<typeof Intake>;
export const Status = z.strictObject({ ...base, op: z.literal("command.status") });
export const Frame = z.discriminatedUnion("op", [
  Compose,
  DeskReview,
  DeskApply,
  Review,
  Get,
  HuntReview,
  HuntApply,
  LibraryReview,
  LibraryApply,
  Status,
]);
export const Journal = z.strictObject({
  actor: z.literal("terminal"),
  command: Intake,
  digest: hash,
  state: z.enum(["reserved", "review", "accepted", "rejected"]),
  at: z.iso.datetime(),
  reason: z.enum(["changed", "expired", "chosen"]).optional(),
  review: z.strictObject({
    target: MessageId,
    ifMatch: hash,
    evidence: hash,
    candidates: Candidate.array().min(1).max(20),
    expires: z.iso.datetime(),
  }).optional(),
  requestId: RequestId.optional(),
  hunt: Hunt.optional(),
  library: LibraryEvidence.optional(),
  collection: Subject.array().min(1).max(20).optional(),
  slots: hash.array().max(100).optional(),
  turn: uuid.optional(),
  provenance: z.literal("deterministic").optional(),
  outcome: z.string().max(200).optional(),
  changes: z.array(z.string().max(512)).max(32).optional(),
  archiveId: uuid.optional(),
});
export type Journal = z.infer<typeof Journal>;
export const commandDigest = (command: Intake) => digest(["terminal", Intake.parse(command)]);
export const commandName = (key: string) => "terminal-" + uuid.parse(key);
export async function fixtureBinding(repo: string) {
  if (!/^\/tmp\/terminal-qa-[\w-]+\/control$/.test(repo) || await Deno.realPath(repo) !== repo) {
    throw Error("Offline demo only");
  }
  const root = repo.slice(0, -8);
  const info = await Deno.lstat(root);
  if (info.uid !== Deno.uid() || (info.mode! & 0o777) !== 0o700) {
    throw Error("Private fixture required");
  }
  return {
    installation: uuid.parse(await Deno.readTextFile(root + "/installation")),
    generation: uuid.parse(await Deno.readTextFile(root + "/identity")),
  };
}
export async function bound(
  repo: string,
  c: Pick<z.infer<typeof Frame>, "installation" | "generation">,
) {
  const b = await fixtureBinding(repo);
  return c.installation === b.installation && c.generation === b.generation;
}
