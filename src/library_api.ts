import { Acknowledge, ArrivalReading, FileRecord } from "../extensions/models/_lib/arrivals.ts";
import { ArtworkChoice } from "../extensions/models/_lib/artwork.ts";
import { CopySelection, Rename } from "../extensions/models/_lib/collection.ts";
import { Proposal } from "../extensions/models/_lib/inbox.ts";
import { libraryItemId } from "../extensions/models/_lib/catalog_identity.ts";
import { chatPublisher } from "./chat_stream.ts";
import { Verdict } from "../extensions/models/_lib/identity_resolution.ts";
import { HistoryLocator, historyRecord, HistorySearch, historySearch } from "./library_history.ts";
import { catalog } from "../deploy/board/service.ts";
import { readLibraryStats, statsAnswer } from "./library_stats.ts";
import { ManageChoice, manageSelected, type SelectedSubject } from "./selected_management.ts";
import { archiveCommand } from "./archive.ts";
import { movieArchiveIntent, movieArchiveReview } from "./movie_archive_review.ts";
import { streamingSocketCall } from "../extensions/models/_lib/socket.ts";
import { z } from "npm:zod@4.5.1";
import {
  Brief,
  BriefCommand,
  BriefDecision,
  briefReads,
  BriefRun,
  BriefSettings,
  briefWriteOps,
  Decision,
  SaveBrief,
} from "../extensions/models/_lib/briefs.ts";
import {
  Actor,
  Message,
  MessageId,
  MessageInput,
  Reply,
  StatsView,
} from "../extensions/models/_lib/inbox.ts";
import {
  CandidateSchema,
  RequestId,
  ResolveArgs,
  ScopeSchema,
} from "../extensions/models/_lib/requests.ts";
import type { Config } from "./config.ts";
import { requestStatus, runAcceptedRequest } from "./requests.ts";
import { command, jsonCommand, queryData } from "./swamp.ts";

const Request = z.strictObject({
  version: z.literal(1),
  op: z.string(),
  input: z.record(z.string(), z.unknown()).default({}),
});
// The enrolled origin and local operator may change holdings. External library adapters
// retain their existing role and can submit natural-language requests through the inbox.
const ownerOps = [
  ...Object.keys(briefWriteOps),
  ...briefReads,
  "titles.request",
  "library.rename",
  "artwork.change",
  "arrivals.get",
  "arrivals.ack",
  "files.get",
  "copies.request",
  "copies.preview",
  "copies.remove",
];
const operations = [
  ...ownerOps,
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
  "follows.stop",
  "requests.accept",
  "requests.get",
];
const idInput = z.strictObject({ id: MessageId });
const MessageRow = z.object({ name: z.string(), attributes: z.unknown().optional() });
async function query<T>(repo: string, predicate: string, select = "content") {
  return await queryData<T>(repo, predicate, select);
}
async function message(repo: string, id: string) {
  const rows = await query(
    repo,
    'modelName == "requests" && specName == "message" && name == ' +
      JSON.stringify(MessageId.parse(id)),
  );
  if (!rows.length) throw Error("Unknown message");
  return Message.parse(rows[0]);
}
async function write(repo: string, method: string, args: unknown) {
  const result = JSON.parse(
    await command(
      ["behavior", "run", "requests", method, "--stdin", "--json"],
      repo,
      JSON.stringify(args),
    ),
  );
  if (result.status !== "succeeded") throw Error("Library operation failed: " + method);
  const row = MessageRow.array().parse(result.dataArtifacts ?? [])[0];
  return row
    ? row.attributes ? Message.parse(row.attributes) : await message(repo, row.name)
    : null;
}
const publicMessage = (m: Message) => ({
  id: m.id,
  text: m.input.text,
  actor: m.actor,
  previous: m.input.previous,
  working: !m.reply && !!m.claim && Date.parse(m.claim.until) > Date.now(),
  parent: m.input.parent,
  subject: m.input.subject,
  createdAt: m.createdAt,
  state: m.requestId
    ? "accepted"
    : m.reply?.kind === "question"
    ? (m.answeredBy ? "answered" : "question")
    : m.reply?.kind === "answer"
    ? "answered"
    : m.reply
    ? "proposed"
    : "saved",
  retryAt: m.retryAt,
  dispatch: m.dispatch,
  dispatchReason: m.dispatchReason,
  nextAttempt: m.nextAttempt,
  reply: m.reply?.kind === "request"
    ? null
    : m.reply?.kind === "question"
    ? { kind: m.reply.kind, text: m.reply.text, choices: m.reply.choices }
    : m.reply,
  requestId: m.requestId,
  answeredBy: m.answeredBy,
});
async function allMessages(repo: string) {
  return (await query(repo, 'modelName == "requests" && specName == "message"')).map((m) =>
    Message.parse(m)
  ).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
const chooseTitle = ResolveArgs.omit({ resolutionId: true }).strict();
async function resolveTitle(repo: string, input: z.infer<typeof chooseTitle>) {
  const resolutionId = crypto.randomUUID();
  await command(
    ["behavior", "run", "requests", "resolve", "--stdin", "--json"],
    repo,
    JSON.stringify({ ...input, resolutionId }),
  );
  return z.object({ resolutionId: z.uuid(), candidates: z.array(CandidateSchema) }).parse(
    (await query(
      repo,
      'modelName == "requests" && name == ' + JSON.stringify("resolution-" + resolutionId),
    ))[0],
  );
}
const boardOps = new Set([
  ...ownerOps,
  "titles.resolve",
  "follows.stop",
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
async function readBrief(repo: string, id: string) {
  const quoted = JSON.stringify(id);
  const rows = await query<{ spec: string; data: unknown }>(
    repo,
    'modelName == "requests" && (name == ' + JSON.stringify("brief-" + id) +
      ' || (specName == "briefRun" && attributes.brief.id == ' + quoted +
      ') || (specName == "briefDecision" && attributes.brief == ' + quoted + "))",
    '{"spec": specName, "data": attributes}',
  );
  const decisions = rows.filter((r) => r.spec === "briefDecision").map((r) =>
    Decision.parse(r.data)
  );
  const retained = new Map<string, Set<string>>();
  for (const decision of decisions) {
    if (decision.decision !== "save" && !decision.requestId) continue;
    const picks = retained.get(decision.run) ?? new Set();
    picks.add(decision.pick);
    retained.set(decision.run, picks);
  }
  const runs = rows.filter((r) => r.spec === "briefRun").map((r) => BriefRun.parse(r.data))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    brief: Brief.parse(rows.find((r) => r.spec === "brief")?.data),
    runs: runs.slice(0, 20).concat(
      runs.slice(20).flatMap((run) => {
        const picks = retained.get(run.id);
        return picks ? [{ ...run, picks: run.picks.filter((pick) => picks.has(pick.id)) }] : [];
      }),
    ),
    decisions,
  };
}
async function editBrief(repo: string, op: keyof typeof briefWriteOps, input: unknown) {
  const args =
    (op === "briefs.save" ? SaveBrief : op === "briefs.decide" ? BriefDecision : BriefCommand)
      .parse(input);
  const result = JSON.parse(
    await command(
      ["behavior", "run", "requests", briefWriteOps[op], "--stdin", "--json"],
      repo,
      JSON.stringify(args),
    ),
  );
  if (result.status !== "succeeded") throw Error("Could not save the brief command");
  if (op === "briefs.decide") {
    const decision = Decision.safeParse(result.dataArtifacts?.[0]?.attributes);
    if (decision.success) return decision.data;
    if (!("run" in args)) throw Error("Invalid pick decision");
    const rows = await query(
      repo,
      'modelName == "requests" && specName == "briefDecision" && attributes.run == ' +
        JSON.stringify(args.run) + " && attributes.pick == " + JSON.stringify(args.pick),
    );
    return Decision.parse(rows[0]);
  }
  if (!("id" in args)) throw Error("Invalid brief command");
  return await readBrief(repo, args.id);
}
async function caseReading(repo: string, id: string) {
  const { rows, shows } = await catalog(repo);
  const series = shows.find((s: { id: unknown; key: string }) =>
    s.key === id || "series:" + s.id === id
  );
  const episode = !series &&
    rows.find((r) =>
      "seriesKey" in r && r.seriesKey && (r.seriesKey === id || "series:" + r.showId === id)
    );
  if (series || (episode && "seriesKey" in episode)) {
    const key = series?.key ?? episode.seriesKey, name = String(series?.name ?? episode.show);
    const collection: SelectedSubject = {
      key,
      name,
      seriesKey: key,
      seriesName: name,
      follows: series?.follows ?? episode.follows ?? [],
    };
    return { title: name, subject: id, collection };
  }
  const row = rows.find((r) => String(r.id) === id || ("key" in r && r.key === id));
  if (!row) return null;
  const collection: SelectedSubject | undefined = "key" in row && "delivered" in row
    ? {
      key: row.key,
      name: row.key.startsWith("e-") ? String(row.episodeTitle ?? "") : String(row.title),
      seriesKey: row.seriesKey,
      seriesName: typeof row.show === "string" ? row.show : undefined,
      season: typeof row.season === "number" ? row.season : undefined,
      follows: row.follows ?? [],
    }
    : undefined;
  return {
    title: row.title,
    state: row.state,
    reason: row.reason,
    subject: id,
    collection,
    ...("candidates" in row ? { candidates: row.candidates.slice(0, 12) } : {}),
    ...("delivered" in row ? { delivered: row.delivered, archived: row.archived } : {}),
  };
}
export async function libraryCall(
  repo: string,
  config: Config,
  raw: unknown,
  principal = "operator",
) {
  const { op, input } = Request.parse(raw);
  Actor.parse(principal);
  const allowed = operations.filter((value) =>
    (principal !== "board" || boardOps.has(value)) &&
    (!ownerOps.includes(value) || ["board", "operator"].includes(principal)) &&
    (value !== "follows.stop" || ["board", "operator"].includes(principal)) &&
    (!["archives.confirm", "history.get"].includes(value) ||
      principal === "operator")
  );
  if (!allowed.includes(op)) throw Error("Operation unavailable to this connection");
  switch (op) {
    case "capabilities":
      return {
        version: 1,
        principal,
        operations: allowed,
        scopes: ScopeSchema.shape.scope.options,
      };
    case "briefs.list":
      return (await query(repo, 'modelName == "requests" && specName == "brief"'))
        .map((entry) => Brief.parse(entry)).sort((a, b) => b.changedAt.localeCompare(a.changedAt));
    case "briefs.get":
      return await readBrief(repo, z.strictObject({ id: z.uuid() }).parse(input).id);
    case "briefs.save":
    case "briefs.pause":
    case "briefs.resume":
    case "briefs.run":
    case "briefs.decide":
      return await editBrief(repo, op, input);
    case "titles.request": {
      const { key, text, ...options } = z.strictObject({
        key: z.uuid(),
        text: z.string().trim().min(1).max(4000),
        resolutionId: z.uuid(),
        tmdbId: z.number().int().positive().optional(),
        localId: z.uuid().optional(),
        selection: ScopeSchema,
        category: z.enum(["tv", "anime"]).optional(),
      }).parse(input);
      return publicMessage(
        (await write(repo, "requestTitle", {
          actor: principal,
          key,
          text,
          proposal: Proposal.parse(options),
        }))!,
      );
    }
    case "arrivals.get":
      return ArrivalReading.parse(
        (await query(repo, 'modelName == "requests" && name == "arrivals-owner"'))[0] ??
          { through: null, seen: [] },
      );
    case "arrivals.ack": {
      const args = Acknowledge.parse(input);
      await command(
        ["behavior", "run", "requests", "acknowledgeArrivals", "--stdin", "--json"],
        repo,
        JSON.stringify(args),
      );
      return await libraryCall(repo, config, { version: 1, op: "arrivals.get" }, principal);
    }
    case "files.get": {
      const args = FileRecord.parse(input);
      return await query(
        repo,
        'modelName == "pipeline" && specName == "deliveryReceipt" && attributes.item == ' +
          JSON.stringify(args.subject) +
          (args.verifiedAt
            ? " && attributes.receipt.verifiedAt == " + JSON.stringify(args.verifiedAt)
            : ""),
        '{"verifiedAt":attributes.receipt.verifiedAt,"manifest":attributes.receipt.manifestSha256,' +
          '"dir":"libraryRelativeDir" in attributes.manifest ? attributes.manifest.libraryRelativeDir : null,' +
          '"files":attributes.manifest.entries.map(e,{"path":e.relativePath,"bytes":e.bytes,"sha256":e.sha256})}',
      );
    }
    case "artwork.change": {
      const args = ArtworkChoice.parse(input);
      await command(
        ["behavior", "run", "requests", "changeArtwork", "--stdin", "--json"],
        repo,
        JSON.stringify(args),
      );
      return { subject: args.subject };
    }
    case "library.rename": {
      const args = Rename.parse(input);
      await command(
        ["behavior", "run", "requests", "renameSubject", "--stdin", "--json"],
        repo,
        JSON.stringify(args),
      );
      return { subject: args.subject, name: args.name };
    }
    case "copies.request": {
      const { key, ...rest } = input;
      const selection = CopySelection.parse(rest);
      const m = (await write(repo, "requestCopies", {
        key: z.uuid().parse(key),
        selection,
        actor: principal,
      }))!;
      const [r] = await query<{ count: number }>(
        repo,
        'modelName == "requests" && name == ' + JSON.stringify("request-" + m.requestId),
        '{"count":size(attributes.targets)}',
      );
      return { id: m.requestId, count: r.count };
    }
    case "copies.preview": {
      const owner = crypto.randomUUID(), catalogSelection = CopySelection.parse(input);
      await command(
        ["behavior", "run", "archives", "submit", "--stdin", "--json"],
        repo,
        JSON.stringify({ owner, catalogSelection, dryRun: true, verify: true }),
      );
      const [r] = await query<
        {
          previewId?: string;
          fileCount: number;
          bytes: number;
          items: { title: string; outcome: string }[];
        }
      >(repo, 'modelName == "archives" && name == ' + JSON.stringify("archive-preview-" + owner));
      return {
        id: r.previewId ?? null,
        files: r.fileCount,
        bytes: r.bytes,
        titles: r.items.filter((i) => i.outcome === "would-archive").map((i) => i.title),
        needsReview: r.items.some((i) => i.outcome === "needs-review" || i.outcome === "skipped"),
      };
    }
    case "copies.remove": {
      const { id } = z.strictObject({ id: z.uuid() }).parse(input);
      await command(["behavior", "get", "archives", "--json"], repo);
      const result = z.object({
        status: z.string(),
        fileCount: z.number(),
        bytesRemoved: z.number(),
      }).parse(await archiveCommand(["archive", "confirm", "--id", id, "--json"], repo));
      return result;
    }
    case "follows.stop": {
      const args = z.strictObject({ id: RequestId, revision: z.iso.datetime() }).parse(input);
      await command(
        ["behavior", "run", "requests", "stopFollowing", "--stdin", "--json"],
        repo,
        JSON.stringify(args),
      );
      return await requestStatus(repo, config, args.id);
    }
    case "history.get":
      return await historyRecord(config, HistoryLocator.parse(input));
    case "history.find":
      return await historySearch(config, HistorySearch.parse(input).text);
    case "cases.pending": {
      return (await query<{ questions: unknown[] }>(
        repo,
        'modelName == "tracked-tv" && specName == "curatorInbox"',
      )).flatMap((r) => r.questions);
    }
    case "cases.reply": {
      const { verdict } = z.strictObject({ verdict: Verdict }).parse(input);
      await command(
        ["behavior", "run", "requests", "suggestIdentity", "--stdin", "--json"],
        repo,
        JSON.stringify({ actor: principal, verdict }),
      );
      return { saved: true, revision: verdict.revision };
    }
    case "cases.get":
      return await caseReading(
        repo,
        z.strictObject({ id: z.string().min(1).max(160) }).parse(input).id,
      );
    case "archives.preview": {
      const selector = z.union([
        z.strictObject({ movie: z.number().int().positive() }),
        z.strictObject({
          series: z.number().int().positive(),
          season: z.number().int().positive(),
          first: z.number().int().positive(),
          last: z.number().int().positive(),
        }),
      ]).parse(input);
      const flags = "movie" in selector ? ["--movies", String(selector.movie)] : [
        "--episodes",
        selector.series + ":S" + selector.season + "E" + selector.first + "-S" + selector.season +
        "E" + selector.last,
      ];
      return await archiveCommand(["archive", "preview", ...flags, "--json"], repo);
    }
    case "archives.confirm": {
      const { id } = z.strictObject({ id: z.uuid() }).parse(input);
      return await archiveCommand(["archive", "confirm", "--id", id, "--json"], repo);
    }
    case "messages.put":
      return publicMessage(
        (await write(repo, "putMessage", { actor: principal, input: MessageInput.parse(input) }))!,
      );
    case "messages.get":
      return publicMessage(await message(repo, idInput.parse(input).id));
    case "messages.list":
      return (await allMessages(repo)).reverse().slice(0, 100).map(publicMessage);
    case "work.claim": {
      const { id } = idInput.partial().parse(input);
      const m = await write(repo, "claimMessage", { actor: principal, id });
      return m
        ? {
          ...publicMessage(m),
          token: m.claim!.token,
          until: m.claim!.until,
          context: m.input.parent ? publicMessage(await message(repo, m.input.parent)) : null,
          evidence: m.input.subject ? await caseReading(repo, m.input.subject) : null,
        }
        : null;
    }
    case "work.reply": {
      const args = z.strictObject({ id: MessageId, token: z.uuid(), reply: Reply }).parse(input);
      if (args.reply.kind === "answer" && args.reply.removal) {
        throw Error("Only verified file evidence can attach a removal confirmation");
      }
      return publicMessage((await write(repo, "replyMessage", { actor: principal, ...args }))!);
    }
    case "requests.accept":
      return publicMessage((await write(repo, "acceptMessage", idInput.parse(input)))!);
    case "requests.get":
      return await requestStatus(repo, config, z.strictObject({ id: RequestId }).parse(input).id);
    case "titles.resolve":
      return await resolveTitle(repo, chooseTitle.parse(input));
    case "library.stats":
      return await readLibraryStats(
        z.strictObject({ range: StatsView.shape.range.default("24h") }).parse(input).range,
      );
    case "library.find": {
      const { text } = z.strictObject({ text: z.string().trim().min(1).max(500) }).parse(input);
      const { rows } = await catalog(repo);
      const search = text.toLowerCase();
      return rows.flatMap((r) => {
        if (!("delivered" in r)) return [];
        const title = String(r.title), subtitle = String(r.episodeTitle ?? "");
        if (
          ![title, subtitle, String(r.id), String(r.key)].some((v) =>
            v.toLowerCase().includes(search)
          )
        ) return [];
        return [{
          key: r.key,
          id: r.id,
          title,
          episodeTitle: r.episodeTitle,
          year: r.year,
          deliveredAt: r.delivered,
          archivedAt: r.removedAt,
          state: r.state,
        }];
      }).slice(0, 40);
    }
    default:
      throw Error("Unknown library operation");
  }
}

const AgentChoice = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("answer"), text: z.string().trim().min(1).max(2000) }),
  z.strictObject({
    kind: z.literal("request"),
    title: z.string().trim().min(1).max(500),
    mediaKind: z.enum(["tv", "movie"]),
    year: z.number().int().optional(),
    selection: ScopeSchema,
  }),
  z.strictObject({
    kind: z.literal("question"),
    text: z.string().min(1).max(2000),
    choices: z.array(z.string().min(1).max(200)).max(20),
  }),
  z.strictObject({ kind: z.literal("find"), title: z.string().min(1).max(500) }),
  StatsView.extend({ kind: z.literal("stats") }),
  ManageChoice,
  z.strictObject({
    kind: z.literal("brief"),
    action: z.enum(["save", "edit", "pause", "resume", "run"]),
    settings: BriefSettings.partial().omit({ text: true }).optional(),
  }),
]);
export async function processInbox(repo: string, config: Config) {
  const rows = await allMessages(repo);
  const eligible = (m: Message) => !m.retryAt || Date.parse(m.retryAt) <= Date.now();
  const proposal = rows.find((m) => m.reply?.kind === "request" && !m.requestId && eligible(m));
  if (proposal) {
    try {
      return publicMessage((await write(repo, "acceptMessage", { id: proposal.id }))!);
    } catch (error) {
      await write(repo, "delayMessage", { id: proposal.id });
      throw error;
    }
  }
  const interrupted = rows.find((m) =>
    m.requestId && m.dispatch === "started" &&
    (!m.dispatchAt || Date.now() - Date.parse(m.dispatchAt) > 180000)
  );
  if (interrupted) {
    const history = await jsonCommand<{ results: { status: string; startedAt: string }[] }>([
      "workflow",
      "history",
      "search",
      "--workflow",
      "media",
      "--input",
      "requestId=" + interrupted.requestId,
    ], repo);
    const runs = history.results.filter((r) =>
      !interrupted.dispatchAt || Date.parse(r.startedAt) >= Date.parse(interrupted.dispatchAt)
    );
    if (!runs.some((r) => r.status === "running")) {
      const latest = runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
      await write(repo, "dispatchMessage", {
        id: interrupted.id,
        from: "started",
        to: latest ? "served" : "pending",
        reason: latest
          ? "Recorded media attempt: " + latest.status
          : "No recorded run. Rechecking eligibility.",
      });
    }
  }
  const target = rows.find((m) =>
    m.requestId && m.dispatch === "pending" &&
    (!m.nextAttempt || Date.parse(m.nextAttempt) <= Date.now())
  );
  if (target) {
    const status = await requestStatus(repo, config, target.requestId!);
    await write(repo, "dispatchMessage", { id: target.id, from: "pending", to: "started" });
    const run = status.requests[0]?.status === "fulfilled"
      ? { started: false, reason: "fulfilled" }
      : await runAcceptedRequest(repo, target.requestId!);
    await write(repo, "dispatchMessage", {
      id: target.id,
      from: "started",
      to: "reason" in run && run.reason?.includes("busy") ? "pending" : "served",
      reason: run.reason ?? "Immediate attempt completed",
    });
    return { id: target.id, run };
  }
  const pending = rows.find((m) =>
    eligible(m) && !m.reply && (!m.claim || Date.parse(m.claim.until) <= Date.now())
  );
  if (!pending || !config.guest || config.guest.inboxAgent === "external") return { idle: true };
  const actor = "pi";
  const m = await write(repo, "claimMessage", { actor, id: pending.id });
  if (!m) return { idle: true };
  const channel = chatPublisher(m.id);
  try {
    const linked = m.input.parent ?? m.input.previous;
    const previous = linked ? rows.find((item) => item.id === linked) : null;
    const conversation = [];
    let prior = previous;
    while (prior && conversation.length < 5) {
      conversation.unshift({
        user: prior.input.text.slice(0, 800),
        agent: prior.reply?.kind === "request"
          ? "Acquisition requested"
          : prior.reply?.text.slice(0, 800),
      });
      const link = prior.input.parent ?? prior.input.previous;
      prior = link ? rows.find((item) => item.id === link) : undefined;
    }
    const parent = previous ? publicMessage(previous) : null;
    const selection = m.input.parent && previous?.reply?.kind === "question"
      ? previous.reply.options?.find((o) => o.label === m.input.text)
      : null;
    if (selection) {
      return publicMessage(
        (await write(repo, "replyMessage", {
          actor,
          id: m.id,
          token: m.claim!.token,
          reply: { kind: "request", proposal: selection.proposal },
        }))!,
      );
    }
    if (["operator", "board"].includes(m.actor) && m.input.text.startsWith("/brief ")) {
      const [, verb, body] =
        /^\/brief (list|get|save|pause|resume|run|decide)(?: (.*))?$/s.exec(m.input.text) ?? [];
      if (!verb) throw Error("Unknown brief command");
      const result = await libraryCall(repo, config, {
        version: 1,
        op: "briefs." + verb,
        input: body ? JSON.parse(body) : {},
      }, m.actor);
      const brief = z.object({ brief: Brief, runs: z.array(BriefRun) }).safeParse(result);
      const decision = Decision.safeParse(result);
      const text = brief.success
        ? brief.data.brief.settings.text + "\nBrief " + brief.data.brief.id +
          " · revision " + brief.data.brief.revision + "\n" +
          (brief.data.runs[0]
            ? "Latest run " + brief.data.runs[0].id + " · " + brief.data.runs[0].state
            : "")
        : decision.success
        ? "Decision saved: " + decision.data.decision +
          (decision.data.requestId ? " · " + decision.data.requestId : "")
        : JSON.stringify(result).slice(0, 1800);
      return publicMessage(
        (await write(repo, "replyMessage", {
          actor,
          id: m.id,
          token: m.claim!.token,
          reply: { kind: "answer", text },
        }))!,
      );
    }
    const preview = channel.send;
    const archive = movieArchiveIntent(m, (id) => rows.find((row) => row.id === id));
    if (archive) {
      let reply;
      if ("reply" in archive) reply = archive.reply;
      else {
        await preview("Verifying the movie batch for review");
        const archiveOwner = libraryItemId("movie-archive-review", m.id);
        const movies = await query<Record<string, unknown>>(
          repo,
          'modelName == "movie-catalog" && specName == "movie" && "transferredAt" in attributes',
        );
        let renewal: Promise<unknown> | undefined;
        const keepClaim = setInterval(() => {
          renewal ??= (async () => {
            await write(repo, "renewMessageClaim", { actor, id: m.id, token: m.claim!.token });
            await preview("Verifying the movie batch for review");
          })().catch(() => console.error("Could not renew the archive review claim"))
            .finally(() => renewal = undefined);
        }, 60000);
        try {
          reply = await movieArchiveReview(
            archive,
            movies,
            async (ids) => {
              const [saved] = await query<unknown>(
                repo,
                'modelName == "archives" && name == ' +
                  JSON.stringify("archive-preview-" + archiveOwner),
              );
              return saved ?? await archiveCommand(
                ["archive", "preview", "--movies", ids.join(","), "--id", archiveOwner, "--json"],
                repo,
              );
            },
          );
        } finally {
          clearInterval(keepClaim);
          await renewal;
        }
      }
      return publicMessage(
        (await write(repo, "replyMessage", { actor, id: m.id, token: m.claim!.token, reply }))!,
      );
    }
    await preview("Reading your message");
    const briefId = m.input.subject?.startsWith("brief:") ? m.input.subject.slice(6) : null;
    const selectedBrief = briefId && z.uuid().safeParse(briefId).success
      ? await readBrief(repo, briefId)
      : null;
    const subject = m.input.subject && !m.input.subject.startsWith("brief:")
      ? await caseReading(repo, m.input.subject)
      : null;
    const interpretation = AgentChoice.parse(
      await streamingSocketCall("/run/hoardarr/inbox-agent.sock", {
        text: m.input.text,
        parent,
        conversation,
        stream: true,
        subject: selectedBrief ? { brief: selectedBrief.brief.settings } : subject,
      }, (text) => preview("Writing a reply", text)),
    );
    let reply: z.infer<typeof Reply>;
    if (interpretation.kind === "question" || interpretation.kind === "answer") {
      reply = interpretation;
    } else if (interpretation.kind === "stats") {
      await preview("Reading library stats");
      const { range, metric } = interpretation;
      const reading = await readLibraryStats(range);
      reply = { kind: "answer", text: statsAnswer(reading, metric), stats: { range, metric } };
    } else if (interpretation.kind === "brief") {
      if (!["board", "operator"].includes(m.actor)) throw Error("An owner must change this brief");
      const { action, settings: proposed } = interpretation;
      const existing = selectedBrief?.brief;
      if (action !== "save" && !existing) {
        reply = {
          kind: "question",
          text: "Which brief should I change? Open its details first.",
          choices: [],
        };
      } else {
        const commandId = libraryItemId("brief-command", m.id);
        const command = action === "save" || action === "edit" ? "save" : action;
        const id = action === "save" ? commandId : existing!.id;
        const revision = action === "save" ? 0 : existing!.revision;
        const prior = action === "edit" ? existing?.settings : undefined;
        const options = { ...proposed };
        if (
          options.acquisition === "automatic" &&
          !/\b(?:automatically (?:get|download|request|acquire)|automatic (?:acquisition|requests?))\b/i
            .test(m.input.text)
        ) {
          delete options.acquisition;
        }
        const input = command === "save"
          ? {
            id,
            revision,
            settings: {
              ...prior,
              ...options,
              text: action === "edit" ? prior!.text : m.input.text,
            },
          }
          : { id, revision, key: commandId };
        await libraryCall(repo, config, { version: 1, op: "briefs." + command, input }, m.actor);
        reply = {
          kind: "answer",
          text: {
            save: "Brief saved.",
            edit: "Brief updated.",
            pause: "Brief paused.",
            resume: "Brief resumed.",
            run: "Research queued.",
          }[action] + " Open Discovery briefs to see its latest run.",
        };
      }
    } else if (interpretation.kind === "manage") {
      await preview("Checking the selected title");
      try {
        reply = await manageSelected(
          m,
          subject?.collection,
          interpretation,
          (frame, principal) => libraryCall(repo, config, frame, principal),
        );
      } catch {
        reply = {
          kind: "answer",
          text:
            "I couldn't verify that change. Open the title's file record to check its current state.",
        };
      }
    } else if (interpretation.kind === "find") {
      await preview("Checking the library");
      const matches = await libraryCall(repo, config, {
        version: 1,
        op: "library.find",
        input: { text: interpretation.title },
      }, actor) as { title: string; deliveredAt: string | null; archivedAt: string | null }[];
      reply = {
        kind: "answer",
        text: matches.slice(0, 10).map((r) =>
          r.title + " · " + (r.archivedAt ? "Archived" : r.deliveredAt ? "Delivered" : "In catalog")
        ).join("\n").slice(0, 2000) || "No matching library title.",
      };
    } else {
      await preview("Looking up the title");
      const { candidates, resolutionId } = await resolveTitle(repo, {
        query: interpretation.title,
        mediaKind: interpretation.mediaKind,
        year: interpretation.year,
      });
      const [media] = candidates;
      const proposal = (candidate: typeof media) => ({
        resolutionId,
        ...(candidate.localId ? { localId: candidate.localId } : { tmdbId: candidate.tmdbId }),
        selection: interpretation.selection,
        category: "tv" as const,
        defer: false,
      });
      if (candidates.length !== 1) {
        const labels = candidates.map((c) =>
          (c.title + " (" + (c.year ?? "year unknown") + ")").slice(0, 180)
        );
        const options = candidates.map((c, i) => ({
          label: labels.filter((l) => l === labels[i]).length > 1
            ? labels[i] + " · choice " + (i + 1)
            : labels[i],
          proposal: proposal(c),
        }));
        reply = {
          kind: "question",
          text: candidates.length
            ? "Which title did you mean?"
            : "Which title and year should I look for?",
          choices: options.map((o) => o.label),
          options,
        };
      } else reply = { kind: "request", proposal: proposal(media) };
    }
    return publicMessage(
      (await write(repo, "replyMessage", { actor, id: m.id, token: m.claim!.token, reply }))!,
    );
  } catch (error) {
    await write(repo, "delayMessage", { id: m.id, token: m.claim!.token });
    throw error;
  } finally {
    await channel.send("Turn finished", "", true);
    channel.close();
  }
}

export async function readFrame(input: ReadableStream<Uint8Array>) {
  const reader = input.getReader();
  const data = new Uint8Array(32768);
  let n = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > data.length) throw Error("Library message too large");
      data.set(value, n);
      n += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder().decode(data.subarray(0, n)));
}
