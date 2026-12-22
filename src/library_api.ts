import { previewCopies } from "./owner/removals.ts";
import { fileProjection, idInput, messagePage, pageInput, publicMessage } from "./owner_reading.ts";
import { BriefQuery, ListBriefs, previewSettings, readBrief } from "./brief_reading.ts";
import { LibraryProblem, permittedOperations, problem, Request } from "./library_contract.ts";
import { CheckCopy, CopyReading } from "../extensions/models/_lib/copy_inspection.ts";
import { DecideMessage, RetryMessage } from "../extensions/models/_lib/inbox.ts";
import { CuratorDraft, named, type Slot } from "../extensions/models/_lib/owner_intent.ts";
import { commandTransfers, readSamples } from "./owner_snapshot.ts";
import { automationReading, recentRuns } from "./automation_reading.ts";
import { incidentReading, OwnerQuery, ownerView, possessionOf } from "./owner_view.ts";
import {
  Acknowledge,
  ArrivalReading,
  filePage,
  FileRecord,
} from "../extensions/models/_lib/arrivals.ts";
import { artworkRevision, ArtworkUpdate } from "../extensions/models/_lib/artwork.ts";
import { CopySelection, Rename } from "../extensions/models/_lib/collection.ts";
import { Proposal } from "../extensions/models/_lib/inbox.ts";
import { libraryItemId } from "../extensions/models/_lib/catalog_identity.ts";
import { chatPublisher } from "./chat_stream.ts";
import { Verdict } from "../extensions/models/_lib/identity_resolution.ts";
import { HistoryLocator, historyRecord, HistorySearch, historySearch } from "./library_history.ts";
import { catalog } from "./owner/projection.ts";
import { readLibraryStats, statsAnswer } from "./library_stats.ts";
import { ManageChoice, type SelectedSubject } from "./selected_management.ts";
import { archiveCommand } from "./archive.ts";
import { movieArchiveIntent, movieArchiveReview } from "./movie_archive_review.ts";
import { socketCall, streamingSocketCall } from "../extensions/models/_lib/socket.ts";
import { z } from "npm:zod@4.5.1";
import {
  Brief,
  BriefCommand,
  BriefDecision,
  BriefRun,
  BriefSettings,
  briefWriteOps,
  Decision,
  publicCitation,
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
  ResolveFinale,
  ScopeSchema,
} from "../extensions/models/_lib/requests.ts";
import type { Config } from "./config.ts";
import { requestStatus, runAcceptedRequest } from "./requests.ts";
import { assertStorage } from "../extensions/models/_lib/storage.ts";
import { command, jsonCommand, queryData } from "./swamp.ts";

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
async function publicStatus(repo: string, config: Config, id: string, offset = 0, limit = 40) {
  const status = await requestStatus(repo, config, id);
  return {
    ...status,
    version: 1,
    requests: status.requests.map((r) => ({
      ...r,
      media: { ...r.media, url: undefined },
      offset,
      limit,
      error: r.error ? "Membership needs review. Check the request report." : null,
      items: r.items.slice(offset, offset + limit).map((i) => ({
        ...i,
        error: i.error ? "See the catalog evidence." : null,
      })),
    })),
  };
}
async function allMessages(repo: string) {
  return (await query(repo, 'modelName == "requests" && specName == "message"')).map((m) =>
    Message.parse(m)
  ).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
const chooseTitle = ResolveArgs.omit({ resolutionId: true }).strict();
function configSource(c: z.infer<typeof CandidateSchema>, input: z.infer<typeof chooseTitle>) {
  return c.localId || input.local
    ? "Local catalog"
    : c.url?.startsWith("https://www.themoviedb.org/")
    ? "TMDB"
    : "Metadata provider";
}
function volumeUnavailable(config: Config) {
  return config.guest ? assertStorage(config.guest.storage).then(() => false, () => true) : false;
}
async function resolveTitle(repo: string, config: Config, input: z.infer<typeof chooseTitle>) {
  const resolutionId = crypto.randomUUID();
  await command(
    ["behavior", "run", "requests", "resolve", "--stdin", "--json"],
    repo,
    JSON.stringify({ ...input, resolutionId }),
  );
  const [rows, source, offline] = await Promise.all([
    query(
      repo,
      'modelName == "requests" && name == ' + JSON.stringify("resolution-" + resolutionId),
    ),
    catalog(repo),
    volumeUnavailable(config),
  ]);
  const answer = z.object({ resolutionId: z.uuid(), candidates: z.array(CandidateSchema).max(20) })
    .parse(rows[0]);
  const known = source.rows.flatMap((r) =>
    "providerId" in r && Boolean(r.seriesKey) === (input.mediaKind === "tv") ? [r] : []
  );
  return {
    ...answer,
    candidates: answer.candidates.map((c) => {
      const matches = known.filter((r) =>
        c.localId ? r.localIdentity === c.localId : !!c.tmdbId && r.providerId === c.tmdbId
      );
      const held = matches.filter((r) => possessionOf(r, offline) === "verified").length;
      return {
        ...c,
        url: publicCitation(c.url),
        source: c.localId === resolutionId && input.local
          ? "Owner-supplied title and year"
          : configSource(c, input),
        ownership: held
          ? held + " verified " + (c.mediaKind === "tv" ? "episodes" : "copies")
          : matches.some((r) => r.archived)
          ? "Removed locally"
          : matches.length
          ? "Already cataloged"
          : "No matching holdings",
      };
    }),
  };
}
async function editBrief(
  repo: string,
  config: Config,
  op: keyof typeof briefWriteOps,
  input: unknown,
  actor: string,
) {
  const args =
    (op === "briefs.save"
      ? actor === "terminal-owner"
        ? SaveBrief.extend({ useTaste: z.boolean().optional() })
        : SaveBrief
      : op === "briefs.decide"
      ? BriefDecision
      : BriefCommand)
      .parse(input);
  // An old automatic rule may be paused, but its saved setting is never
  // consent for a new manual run or resume. Report this as a known refusal
  // before dispatch. The behavior repeats the check under the writer lock.
  if (actor === "terminal-owner" && (op === "briefs.resume" || op === "briefs.run")) {
    const { id, revision } = BriefCommand.parse(args);
    const [row] = await query(
      repo,
      'modelName == "requests" && specName == "brief" && name == ' +
        JSON.stringify("brief-" + id),
    );
    const current = Brief.parse(row);
    if (current.revision !== revision || current.settings.acquisition !== "suggestions") {
      return LibraryProblem.parse({
        ...problem(current.revision === revision ? "blocked" : "conflict", "discover"),
        evidence: {
          id,
          revision: String(current.revision),
          state: current.paused ? "paused" : "active",
        },
      });
    }
  }
  const result = JSON.parse(
    await command(
      ["behavior", "run", "requests", briefWriteOps[op], "--stdin", "--json"],
      repo,
      JSON.stringify({ ...args, actor }),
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
  return await readBrief(repo, args.id, undefined, await volumeUnavailable(config));
}
async function caseReading(repo: string, id: string) {
  const { rows, shows, incidents } = await catalog(repo);
  if (id.startsWith("incident:")) {
    const incident = incidents.map(incidentReading).find((row) => row.subject === id);
    return {
      subject: id,
      title: incident?.source ?? "Previous source incident",
      state: incident ? "Current observation" : "Evidence changed or incident no longer present",
      incident,
      collection: undefined,
    };
  }
  const series = shows.find((s: { id: unknown; key: string }) =>
    s.key === id || "series:" + s.id === id
  );
  const episode = !series &&
    rows.find((r) =>
      "seriesKey" in r && r.seriesKey && (r.seriesKey === id || "series:" + r.showId === id)
    );
  const member = episode && "seriesKey" in episode ? episode : undefined;
  if (series || member?.seriesKey) {
    const key = series?.key ?? member!.seriesKey!, name = String(series?.name ?? member?.show);
    const collection: SelectedSubject = {
      key,
      name,
      seriesKey: key,
      seriesName: name,
      follows: series?.follows ?? member?.follows ?? [],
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
  const allowed = permittedOperations(principal);
  if (!allowed.includes(op)) throw Error("Operation unavailable to this connection");
  switch (op) {
    case "transfers.history":
      return await readSamples(repo, input);
    case "automation.history":
      z.strictObject({}).parse(input);
      return await recentRuns(repo);
    case "automation.get":
      z.strictObject({}).parse(input);
      {
        const rules = await automationReading(repo, config);
        const inference = rules.agent === "pi"
          ? await socketCall("/run/hoardarr/inbox-agent.sock", { check: "ready" }, 5000)
            .then(
              (v) => v?.ready ? "Adapter ready" : "Adapter unavailable",
              () => "Adapter unavailable",
            )
          : "External adapter";
        return { ...rules, inference };
      }
    case "owner.read": {
      const query = OwnerQuery.parse(input);
      const [source, rules] = await Promise.all([catalog(repo), automationReading(repo, config)]);
      const live = await commandTransfers(repo, !!config.guest, rules.gapMinutes);
      const reading = {
        observed: Date.now(),
        revision: null,
        changed: null,
        stale: false,
        refreshing: false,
      };
      const owner = principal === "operator" || ["board", "terminal-owner"].includes(principal);
      return ownerView(
        owner ? source : { ...source, messages: [], saved: [], briefs: [] },
        live.rows,
        { ...rules, remaining: source.remaining },
        reading,
        live.reading,
        query,
        owner,
      );
    }
    case "capabilities":
      z.strictObject({}).parse(input);
      return {
        version: 1,
        principal,
        operations: allowed,
        scopes: ScopeSchema.shape.scope.options,
      };
    case "briefs.preview":
      return await previewSettings(repo, input);
    case "briefs.list": {
      const { offset, limit } = ListBriefs.parse(input);
      return (await query(repo, 'modelName == "requests" && specName == "brief"'))
        .map((entry) => Brief.parse(entry)).sort((a, b) =>
          b.changedAt.localeCompare(a.changedAt) || a.id.localeCompare(b.id)
        ).slice(offset, offset + limit);
    }
    case "briefs.get":
      return await readBrief(
        repo,
        BriefQuery.parse(input).id,
        input,
        await volumeUnavailable(config),
      );
    case "briefs.save":
    case "briefs.pause":
    case "briefs.resume":
    case "briefs.run":
    case "briefs.decide":
      return await editBrief(repo, config, op, input, principal);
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
      z.strictObject({}).parse(input);
      return ArrivalReading.parse(
        (await query(repo, 'modelName == "requests" && name == "arrivals-owner"'))[0] ??
          { through: null, seen: [] },
      );
    case "arrivals.ack": {
      const args = Acknowledge.parse(input);
      const result = await jsonCommand<
        { status: string; dataArtifacts?: { name: string; attributes?: unknown }[] }
      >(
        ["behavior", "run", "requests", "acknowledgeArrivals", "--stdin"],
        repo,
        JSON.stringify(args),
      );
      if (result.status !== "succeeded") throw Error("Delivery acknowledgement failed");
      const saved = result.dataArtifacts?.find((row) => row.name === "arrivals-owner");
      if (saved?.attributes) return ArrivalReading.parse(saved.attributes);
      return await libraryCall(repo, config, { version: 1, op: "arrivals.get" }, principal);
    }
    case "files.get": {
      const args = FileRecord.parse(input);
      return filePage(
        await query(
          repo,
          'modelName == "pipeline" && specName == "deliveryReceipt" && attributes.item == ' +
            JSON.stringify(args.subject) +
            (args.verifiedAt
              ? " && attributes.receipt.verifiedAt == " + JSON.stringify(args.verifiedAt)
              : ""),
          fileProjection,
        ),
        args,
      );
    }
    case "artwork.change": {
      const args = ArtworkUpdate.parse(input);
      await command(
        ["behavior", "run", "requests", "changeArtwork", "--stdin", "--json"],
        repo,
        JSON.stringify(args),
      );
      const { revision: _, ...choice } = args;
      return { subject: args.subject, revision: artworkRevision(choice) };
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
    case "copies.inspect": {
      const args = CheckCopy.parse(input);
      if (config.providers.destination !== "local") throw Error("Requires local storage");
      await command(
        ["behavior", "run", "requests", "inspectCopy", "--stdin", "--json"],
        repo,
        JSON.stringify(args),
      );
      const reading = CopyReading.parse(
        (await query(
          repo,
          'modelName == "requests" && name == ' + JSON.stringify("copy-reading-" + args.subject),
        ))[0],
      );
      if (reading.verifiedAt !== args.verifiedAt) throw Error("Copy changed");
      return reading;
    }
    case "copies.request": {
      const { key, absence, ...rest } = input;
      if (absence !== undefined) {
        z.strictObject({
          verifiedAt: z.iso.datetime(),
          revision: z.string().regex(/^[a-f0-9]{64}$/),
        }).parse(absence);
      }
      const selection = CopySelection.parse(rest);
      const m = (await write(repo, "requestCopies", {
        key: z.uuid().parse(key),
        selection,
        absence,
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
      return await previewCopies(
        repo,
        config,
        { catalogSelection: CopySelection.parse(input) },
        principal === "terminal-owner",
      );
    }
    case "copies.remove": {
      const { id } = z.strictObject({ id: z.uuid() }).parse(input);
      await command(["behavior", "get", "archives", "--json"], repo);
      const result = z.object({
        status: z.string(),
        fileCount: z.number(),
        bytesRemoved: z.number(),
      }).parse(
        await archiveCommand(["archive", "confirm", "--id", id, "--json"], repo, {
          ownerReview: true,
        }),
      );
      if (["board", "terminal-owner"].includes(principal) && result.status === "needs-review") {
        return LibraryProblem.parse({
          ...problem("conflict", "library"),
          evidence: { id, state: result.status, bytesRemoved: result.bytesRemoved },
        });
      }
      return principal === "terminal-owner" ? { ...result, removal: id } : result;
    }
    case "follows.finale": {
      const args = ResolveFinale.parse(input);
      await command(
        ["behavior", "run", "requests", "resolveFinale", "--stdin", "--json"],
        repo,
        JSON.stringify({ ...args, actor: principal }),
      );
      return await publicStatus(repo, config, args.id);
    }
    case "follows.stop": {
      const args = z.strictObject({ id: RequestId, revision: z.iso.datetime() }).parse(input);
      await command(
        ["behavior", "run", "requests", "stopFollowing", "--stdin", "--json"],
        repo,
        JSON.stringify(args),
      );
      return await publicStatus(repo, config, args.id);
    }
    case "history.get":
      return await historyRecord(config, HistoryLocator.parse(input));
    case "history.find":
      return await historySearch(config, HistorySearch.parse(input).text);
    case "cases.pending": {
      z.strictObject({}).parse(input);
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
    case "messages.retry":
      return publicMessage(
        (await write(repo, "retryMessage", { actor: principal, ...RetryMessage.parse(input) }))!,
      );
    case "messages.decide":
      return publicMessage(
        (await write(repo, "decideMessage", { actor: principal, ...DecideMessage.parse(input) }))!,
      );
    case "messages.put":
      return publicMessage(
        (await write(repo, "putMessage", {
          actor: principal,
          region: config.interests.region,
          input: MessageInput.parse(input),
        }))!,
      );
    case "messages.get":
      return publicMessage(await message(repo, idInput.parse(input).id));
    case "messages.list": {
      const { offset, limit } = pageInput.parse(input);
      const rows = (await allMessages(repo)).reverse().filter((m) =>
        !["board", "terminal-owner"].includes(principal) || !m.input.key.startsWith("slot/")
      ).slice(offset, offset + limit).map(publicMessage);
      return messagePage(rows, limit);
    }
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
      const { drafts, ...args } = z.strictObject({
        id: MessageId,
        token: z.uuid(),
        reply: Reply,
        drafts: z.array(CuratorDraft).min(1).max(8).optional(),
      }).parse(input);
      if (
        drafts && (args.reply.kind !== "question" || args.reply.choices.length ||
          args.reply.options?.length)
      ) throw Error("Use a question with empty choices for drafts");
      if (args.reply.kind === "answer" && args.reply.removal) {
        throw Error("Only verified file evidence can attach a removal confirmation");
      }
      return publicMessage(
        (await write(repo, "replyMessage", { actor: principal, ...args, slots: drafts }))!,
      );
    }
    case "requests.accept":
      return publicMessage((await write(repo, "acceptMessage", idInput.parse(input)))!);
    case "requests.get": {
      const { id, offset, limit } = pageInput.extend({ id: RequestId }).parse(input);
      return await publicStatus(repo, config, id, offset, limit);
    }
    case "titles.resolve":
      return await resolveTitle(repo, config, chooseTitle.parse(input));
    case "library.stats":
      return await readLibraryStats(
        z.strictObject({ range: StatsView.shape.range.default("24h") }).parse(input).range,
        config.guest ? undefined : repo,
      );
    case "library.find": {
      const { text } = z.strictObject({ text: z.string().trim().min(1).max(500) }).parse(input);
      const [{ rows }, offline] = await Promise.all([catalog(repo), volumeUnavailable(config)]);
      const search = text.toLowerCase();
      return rows.flatMap((r) => {
        if (!("delivered" in r)) return [];
        const title = String(r.title), subtitle = String(r.episodeTitle ?? "");
        if (
          ![
            title,
            subtitle,
            String(r.id),
            String(r.key),
            String(r.providerName ?? ""),
            String(r.providerEpisodeTitle ?? ""),
          ].some((v) => v.toLowerCase().includes(search))
        ) return [];
        return [{
          key: r.key,
          id: r.id,
          title,
          episodeTitle: r.episodeTitle,
          year: r.year,
          possession: possessionOf(r, offline),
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
    settings: BriefSettings.partial().omit({ text: true }).extend({
      acquisition: z.literal("suggestions").optional(),
    }).optional(),
  }),
]);
export async function processInbox(repo: string, config: Config) {
  const rows = await allMessages(repo);
  const eligible = (m: Message) =>
    !m.retryHold && (!m.retryAt || Date.parse(m.retryAt) <= Date.now());
  const reserved = rows.find((m) =>
    eligible(m) && m.plan?.some((p) => p.command && p.choice && !p.result)
  );
  if (reserved) {
    const slot = reserved.plan!.findIndex((p) => p.command && p.choice && !p.result);
    const { choice, actor, revision, command: key } = reserved.plan![slot];
    if (actor === "terminal") {
      // Resume only the immutable command, under the same writer checks.
      const { resumeTerminal } = await import("./owner/commands.ts");
      return await resumeTerminal(repo, key!);
    }
    try {
      return publicMessage(
        (await write(repo, "decideMessage", {
          actor,
          id: reserved.id,
          slot,
          revision,
          key,
          choice,
        }))!,
      );
    } catch (error) {
      await write(repo, "delayMessage", { id: reserved.id });
      throw error;
    }
  }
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
  const nativePi = !!config.guest && config.guest.inboxAgent !== "external";
  const pending = rows.find((m) =>
    eligible(m) && !m.reply && (!m.claim || Date.parse(m.claim.until) <= Date.now()) &&
    (m.actor !== "terminal-owner" || nativePi && m.input.askAgent) && (nativePi ||
      ["board", "operator"].includes(m.actor) &&
        (named(m.input.text) || m.input.text.startsWith("/brief ")))
  );
  if (!pending) return { idle: true };
  const explicit = ["board", "operator"].includes(pending.actor)
    ? named(pending.input.text)
    : undefined;

  const actor = explicit || pending.input.text.startsWith("/brief ") ? "dispatcher" : "pi";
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
    const selection = !m.input.askAgent && m.input.parent && previous?.reply?.kind === "question"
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
    if (
      !m.input.parent && ["operator", "board"].includes(m.actor) &&
      m.input.text.startsWith("/brief ")
    ) {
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
    const archive = !m.input.askAgent &&
      movieArchiveIntent(m, (id) => rows.find((row) => row.id === id));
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
                { ownerReview: true },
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
    const interpretation = explicit ? { kind: "request" as const, ...explicit } : AgentChoice.parse(
      await streamingSocketCall("/run/hoardarr/inbox-agent.sock", {
        text: m.input.text,
        parent,
        conversation,
        stream: true,
        subject: selectedBrief ? { brief: selectedBrief.brief.settings } : subject,
      }, (text) => preview("Writing a reply", text)),
    );
    if (
      m.input.askAgent && !["answer", "question", "stats", "find"].includes(interpretation.kind)
    ) {
      return publicMessage(
        (await write(repo, "replyMessage", {
          actor,
          id: m.id,
          token: m.claim!.token,
          reply: { kind: "answer", text: "Use Add a title or Manage to review this action." },
        }))!,
      );
    }
    let reply: z.infer<typeof Reply>;
    let slots: Slot[] | undefined;
    if (interpretation.kind === "question" || interpretation.kind === "answer") {
      reply = interpretation;
    } else if (interpretation.kind === "stats") {
      await preview("Reading library stats");
      const { range, metric } = interpretation;
      const reading = await readLibraryStats(range, config.guest ? undefined : repo);
      reply = { kind: "answer", text: statsAnswer(reading, metric), stats: { range, metric } };
    } else if (interpretation.kind === "brief") {
      const { action, settings } = interpretation;
      reply = { kind: "answer", text: "Open the brief to review and authorize any changes." };
      if (action === "save") {
        slots = [{
          kind: "brief",
          settings: BriefSettings.parse({
            region: config.interests.region,
            timezone: m.input.timezone,
            ...settings,
            text: m.input.text,
            acquisition: "suggestions",
          }),
        }];
      } else if (selectedBrief) {
        slots = [{ kind: "brief-control", id: selectedBrief.brief.id, action }];
      }
    } else if (interpretation.kind === "manage") {
      reply = { kind: "answer", text: "Open the selected title to review this change." };
      if (subject?.collection) {
        slots = [{
          kind: "manage",
          subject: subject.collection.key,
          action: interpretation.action,
        }];
      }
    } else if (interpretation.kind === "find") {
      await preview("Checking the library");
      const matches = await libraryCall(repo, config, {
        version: 1,
        op: "library.find",
        input: { text: interpretation.title },
      }, actor) as { title: string; possession: string }[];
      reply = {
        kind: "answer",
        text: matches.slice(0, 10).map((r) =>
          r.title + " · " + (r.possession === "verified"
            ? "Verified at last check"
            : r.possession === "none"
            ? "In catalog"
            : r.possession)
        ).join("\n").slice(0, 2000) || "No matching library title.",
      };
    } else {
      await preview("Looking up the title");
      const { candidates, resolutionId } = await resolveTitle(repo, config, {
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
        slots = [{
          kind: "title",
          title: interpretation.title,
          year: interpretation.year,
          mediaKind: interpretation.mediaKind,
          selection: interpretation.selection,
        }];
        reply = { kind: "question", text: "Choose a title and scope.", choices: [] };
      } else reply = { kind: "request", proposal: proposal(media) };
    }
    return publicMessage(
      (await write(repo, "replyMessage", {
        actor,
        id: m.id,
        token: m.claim!.token,
        reply,
        slots,
      }))!,
    );
  } catch (error) {
    await write(repo, "delayMessage", {
      id: m.id,
      token: m.claim!.token,
      ...(m.input.askAgent ? { inferenceFailed: true } : {}),
    });
    throw error;
  } finally {
    await channel.send("Turn finished", "", true);
    channel.close();
  }
}

export async function readFrame(input: ReadableStream<Uint8Array>, allowIdleClose = false) {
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
  if (!n && allowIdleClose) return undefined;
  return JSON.parse(new TextDecoder().decode(data.subarray(0, n)));
}

/** Keep the v1 script identity and return only public review references. */
export async function boardCall(repo: string, config: Config, raw: unknown) {
  return await ownerCall(repo, config, raw, "board");
}

export async function ownerCall(
  repo: string,
  config: Config,
  raw: unknown,
  principal: "board" | "terminal-owner",
) {
  try {
    return await libraryCall(repo, config, raw, principal);
  } catch (error) {
    const frame = Request.safeParse(raw);
    const { op, input } = frame.data ?? { op: "", input: {} as Record<string, unknown> };
    const reason = error instanceof Error ? error.message : "";
    const review = op.startsWith("briefs.")
      ? "discover"
      : op.startsWith("messages.")
      ? "ask"
      : op.startsWith("copies.") || op.startsWith("titles.") || op.startsWith("follows.") ||
          op === "library.rename"
      ? "library"
      : "operations";
    if (!permittedOperations(principal).includes(op)) return problem("unauthorized", review);
    if (error instanceof z.ZodError) return problem("invalid", review);
    if (
      /changed|conflict|already (?:used|reserved|answered|belongs)|revision|stale|selection|approval differs|matching request was accepted|preview missing or expired|unknown (?:brief|catalog|verified)|refresh before|no missing copies|different (?:evidence|request)/i
        .test(reason)
    ) {
      let evidence;
      try {
        if (op === "messages.decide") {
          const m = await message(repo, MessageId.parse(input.id));
          const part = m.plan?.[z.number().int().parse(input.slot)];
          evidence = {
            id: m.id,
            revision: part?.revision,
            state: part?.result ?? (part?.command ? "reserved" : "unanswered"),
          };
        } else if (review === "discover" && input.id) {
          const id = z.uuid().parse(input.id);
          const b = Brief.parse(
            (await query(
              repo,
              'modelName == "requests" && name == ' + JSON.stringify("brief-" + id),
            ))[0],
          );
          evidence = { id, revision: String(b.revision), state: b.paused ? "paused" : "active" };
        } else if (op === "titles.request" && input.resolutionId) {
          evidence = { id: z.uuid().parse(input.resolutionId), state: "resolve-again" };
        } else if (op === "follows.stop" || op === "follows.finale") {
          const id = RequestId.parse(input.id);
          const r = (await requestStatus(repo, config, id)).requests[0];
          if (r) evidence = { id, revision: r.revision, state: r.status };
        } else if (input.subject) {
          const subject = CopySelection.shape.subject.parse(input.subject);
          const source = await catalog(repo);
          const row = source.rows.find((r) => "key" in r && r.key === subject);
          if (row) evidence = { id: subject, state: String(row.state) };
        }
      } catch { /* The recovery route is useful even while the latest read is unavailable. */ }
      return LibraryProblem.parse({ ...problem("conflict", review), evidence });
    }
    if (/busy|maintenance|admissions|inhibit|storage|mount|operator gate/i.test(reason)) {
      return problem("blocked", "automation");
    }
    if (
      /choose once|require|unsupported|not support|choose a current|verify the evidence/i.test(
        reason,
      )
    ) return problem("invalid", review);
    return problem("unavailable", review);
  }
}
