import { z } from "npm:zod@4.5.1";
import { briefReads, briefWriteOps } from "../extensions/models/_lib/briefs.ts";
export const Request = z.strictObject({
  version: z.literal(1),
  op: z.string(),
  input: z.record(z.string(), z.unknown()).default({}),
});
// The enrolled origin and local operator may change holdings. External library adapters
// retain their existing role and can submit natural-language requests through the inbox.
const ownerOps = [
  ...Object.keys(briefWriteOps),
  ...briefReads,
  "briefs.preview",
  "messages.decide",
  "messages.retry",
  "titles.request",
  "follows.stop",
  "follows.finale",
  "library.rename",
  "artwork.change",
  "arrivals.get",
  "arrivals.ack",
  "files.get",
  "copies.request",
  "copies.inspect",
  "copies.preview",
  "copies.remove",
];
const operations = [
  ...ownerOps,
  "owner.read",
  "transfers.history",
  "automation.get",
  "automation.history",
  "capabilities",
  "messages.put",
  "messages.list",
  "messages.get",
  "work.claim",
  "work.reply",
  "titles.resolve",
  "library.find",
  "library.stats",
  "cases.get",
  "cases.pending",
  "cases.reply",
  "history.find",
  "history.get",
  "archives.preview",
  "archives.confirm",
  "requests.accept",
  "requests.get",
];
const boardOps = new Set([
  ...ownerOps,
  "titles.resolve",
  "owner.read",
  "transfers.history",
  "automation.get",
  "automation.history",
  "capabilities",
  "messages.get",
  "messages.list",
  "messages.put",
  "library.find",
  "library.stats",
  "requests.get",
  "cases.get",
  "history.find",
]);

export function permittedOperations(principal: string) {
  const allowed = operations.filter((value) =>
    (!["board", "terminal-owner"].includes(principal) || boardOps.has(value)) &&
    (!ownerOps.includes(value) || ["board", "terminal-owner", "operator"].includes(principal)) &&
    (!["archives.confirm", "history.get"].includes(value) ||
      principal === "operator")
  );
  return allowed;
}
export const LibraryProblem = z.strictObject({
  version: z.literal(1),
  error: z.enum(["conflict", "blocked", "invalid", "unavailable", "unauthorized"]),
  review: z.enum(["discover", "ask", "library", "operations", "automation"]),
  evidence: z.strictObject({
    id: z.string().max(180),
    revision: z.string().max(180).optional(),
    state: z.string().max(100),
    bytesRemoved: z.number().int().nonnegative().optional(),
  }).optional(),
});
type Problem = z.infer<typeof LibraryProblem>;
export function problem(error: Problem["error"], review: Problem["review"]): Problem {
  return { version: 1, error, review };
}

// Separate endpoint. Never merge this allowlist into the v1 board or adapter.
export { Frame as TerminalFrame } from "../extensions/models/_lib/terminal_command.ts";
export function terminalOperations(endpoint: string, enabled: boolean) {
  return endpoint !== "terminal-owner" ? [] : enabled
    ? [
      "curator.compose",
      "curator.review",
      "curator.apply",
      "episode.review",
      "episode.get",
      "library.review",
      "library.apply",
      "release.review",
      "release.apply",
      "command.status",
    ]
    : ["command.status"];
}
