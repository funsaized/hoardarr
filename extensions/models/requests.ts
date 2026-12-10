import { Acknowledge, ArrivalReading } from "./_lib/arrivals.ts";
import { ArtworkChoice } from "./_lib/artwork.ts";
import { collectionRows, copyRequest, CopySelection, Label, Rename } from "./_lib/collection.ts";
import { checkedAnswer, CuratorCase, Verdict } from "./_lib/identity_resolution.ts";
import {
  Actor,
  claimMessage,
  Message,
  MessageId,
  messageId,
  MessageInput,
  messageKey,
  Proposal,
  putMessage,
  readMessage,
  renewMessageClaim,
  Reply,
  replyMessage,
  saveMessage,
} from "./_lib/inbox.ts";
import { episodeCatalogId } from "./_lib/catalog_identity.ts";
/** Durable user intent; only the owned media workflow may ingest acquisition targets. */
import { libraryItemId, movieCatalogId } from "./_lib/catalog_identity.ts";
import { z } from "npm:zod@4.5.1";
import {
  Brief,
  BriefCommand,
  BriefDecision,
  BriefObservation,
  BriefRun,
  canonical,
  Decision,
  decisionName,
  digest,
  friday,
  rank,
  SaveBrief,
} from "./_lib/briefs.ts";
import { CandidateSchema } from "./_lib/requests.ts";
import {
  assertAdmission,
  assertLease,
  invoke,
  leaseOperation,
  readLease,
  type Runtime,
  withOperatorGate,
} from "./_lib/runtime.ts";
import { assertNativeCommissioned } from "./_lib/guest.ts";
import { assertStorage, StorageSchema } from "./_lib/storage.ts";
import {
  continuingScope,
  fingerprint,
  follows,
  IntentSchema,
  MovieTarget,
  RequestId,
  requestId,
  RequestSchema,
  ResolutionSchema,
  ResolveArgs,
  ScopeSchema,
  targetKey,
  TargetsResult,
  validateTargets,
} from "./_lib/requests.ts";

const Globals = z.object({
  metadata: z.string().default("request-metadata"),
  resolveMethod: z.string().default("resolveTitle"),
  supported: z.boolean().default(true),
  movies: z.string().default("movie-catalog"),
  episodes: z.string().default("episode-catalog"),
  retryHours: z.number().int().positive().default(24),
  storage: StorageSchema.optional(),
});
type Context = Runtime & {
  globalArgs: z.infer<typeof Globals>;
  readResource(name: string): Promise<Record<string, unknown> | null>;
};
const Owned = z.object({ owner: z.uuid(), requestId: RequestId.or(z.literal("")).optional() });
const Submit = z.object({
  resolutionId: z.uuid(),
  tmdbId: z.number().int().positive().optional(),
  localId: z.uuid().optional(),
  selection: ScopeSchema,
  category: z.enum(["tv", "anime"]).default("tv"),
  idempotencyKey: z.string().min(1).max(200),
  text: z.string().max(4000),
  discovery: RequestSchema.shape.discovery,
});
const resource = (schema: z.ZodType, description: string, lifetime = "infinite") => ({
  schema,
  description,
  lifetime,
  garbageCollection: 30,
});
async function all(ctx: Context) {
  return (await ctx.readModelData("requests", "request")).map((r) =>
    RequestSchema.parse(r.attributes)
  );
}
const canonicalTitle = (title: string) => title.normalize("NFKC").trim().toLowerCase();
async function writable<T>(ctx: Context, action: () => Promise<T>): Promise<T> {
  return await withOperatorGate(
    ctx.repoDir,
    false,
    () =>
      leaseOperation(ctx.repoDir, async (path) => {
        if (ctx.globalArgs.storage) {
          await assertNativeCommissioned(ctx.repoDir, ctx.globalArgs.storage.installationId);
          await assertStorage(ctx.globalArgs.storage);
        }
        await assertAdmission(ctx.repoDir, !!ctx.globalArgs.storage);
        const lease = await readLease(path);
        if (lease && lease.kind && lease.kind !== "media") {
          throw new Error("Request intake is unavailable during maintenance");
        }
        return await action();
      }),
  );
}
async function acceptResolved(args: z.infer<typeof Submit>, ctx: Context) {
  if (!ctx.globalArgs.supported && !args.localId) {
    throw new Error("Configured discovery provider does not support scoped requests");
  }
  if (!!args.localId === !!args.tmdbId) {
    throw new Error("Select exactly one movie or provider identity");
  }
  const id = requestId(args.idempotencyKey);
  const saved = await ctx.readResource(`request-${id}`);
  if (saved) {
    const prior = RequestSchema.parse(saved);
    if (
      args.localId
        ? prior.intent.media.localId !== args.localId
        : prior.intent.media.tmdbId !== args.tmdbId
    ) throw new Error("Idempotency key already belongs to a different identity");
    const repeated = IntentSchema.parse({
      media: prior.intent.media,
      selection: args.selection,
      category: args.category,
    });
    if (prior.fingerprint !== fingerprint(repeated)) {
      throw new Error("Idempotency key already belongs to a different request");
    }
    return { dataHandles: [await ctx.writeResource("request", `request-${id}`, prior)] };
  }
  const resolution = ResolutionSchema.parse(
    await ctx.readResource(`resolution-${args.resolutionId}`),
  );
  const media = resolution.candidates.find((c) =>
    args.localId ? c.localId === args.localId : c.tmdbId === args.tmdbId
  );
  if (!media) throw new Error("Selected identity was not in the resolved candidates");
  const intent = IntentSchema.parse({
    media,
    selection: args.selection,
    category: args.category,
  });
  const known = media.mediaKind === "movie"
    ? (await ctx.readModelData(ctx.globalArgs.movies, "movie")).find(
      ({ attributes }) => movieCatalogId(attributes) === movieCatalogId(media),
    )?.attributes
    : undefined;
  if (
    intent.selection.downloadAgain &&
    (!known?.archivedAt || known.status !== "transferred")
  ) {
    throw new Error(
      "Download again requires a previously archived movie. Use a normal request for this title.",
    );
  }
  const acceptedAt = new Date().toISOString();
  if (media.localId) {
    if (known && known.localId !== media.localId) {
      throw new Error("Catalog identity conflict");
    }
    const others = (await all(ctx)).map((r) => r.intent.media);
    if (
      others.some((m) =>
        m.localId && m.localId !== media.localId &&
        (m.catalogId === media.catalogId || (m.imdbId && m.imdbId === media.imdbId) ||
          (m.year === media.year &&
            canonicalTitle(m.title) === canonicalTitle(media.title)))
      )
    ) {
      throw new Error(
        "A matching request was accepted. Resolve again to select its local identity",
      );
    }
  }
  const target = (known || media.localId) && MovieTarget.parse({
    mediaKind: "movie",
    tmdbId: media.tmdbId,
    ...(media.localId
      ? { localId: media.localId, catalogId: media.catalogId, imdbId: media.imdbId }
      : {}),
    title: known?.title ?? media.title,
    year: known?.year ?? media.year,
    releaseDate: null,
    overview: known?.overview ?? null,
    discoveredAt: known?.discoveredAt ?? acceptedAt,
  });
  const request = RequestSchema.parse({
    id,
    fingerprint: fingerprint(intent),
    intent,
    text: args.text,
    discovery: args.discovery,
    resolutionId: args.resolutionId,
    acceptedAt,
    targets: target ? [target] : null,
    expandedAt: target ? acceptedAt : null,
    ingestedAt: null,
    error: null,
    nextResolutionAt: null,
  });
  return { dataHandles: [await ctx.writeResource("request", `request-${id}`, request)] };
}
const CopyCommand = z.object({ actor: Actor, key: z.uuid(), selection: CopySelection });
const TitleCommand = z.object({
  actor: Actor,
  key: z.uuid(),
  text: z.string().trim().min(1).max(4000),
  proposal: Proposal,
});
async function acceptedTurn(
  ctx: Context,
  actor: string,
  key: string,
  id: string,
  text: string,
  subject?: string,
) {
  const mid = messageId(actor, key);
  const prior = await ctx.readResource(mid);
  if (prior) {
    const msg = Message.parse(prior);
    if (msg.requestId !== id || msg.input.text !== text) throw Error("Command key already used");
    return await saveMessage(ctx, msg);
  }
  return await saveMessage(
    ctx,
    Message.parse({
      id: mid,
      actor,
      input: { text, key, subject },
      createdAt: new Date().toISOString(),
      requestId: id,
      reply: { kind: "answer", text: "Request accepted." },
      claim: null,
      answeredBy: null,
      dispatch: "pending",
    }),
  );
}
async function queueBrief(ctx: Context, brief: z.infer<typeof Brief>, occurrence: string) {
  const id = digest([brief.id, occurrence]);
  const name = "brief-run-" + id;
  const prior = await ctx.readResource(name);
  if (prior) return BriefRun.parse(prior);
  const now = Date.now();
  const run = BriefRun.parse({
    id,
    brief,
    occurrence,
    createdAt: new Date(now).toISOString(),
    deadline: new Date(now + 30 * 60 * 1000).toISOString(),
    state: "queued",
    picks: [],
  });
  await ctx.writeResource("briefRun", name, run);
  return run;
}
async function editBrief(
  ctx: Context,
  args: z.infer<typeof BriefCommand>,
  paused: boolean,
) {
  const name = "brief-" + args.id;
  const brief = Brief.parse(await ctx.readResource(name));
  if (brief.revision === args.revision + 1 && brief.paused === paused) {
    return { dataHandles: [await ctx.writeResource("brief", name, brief)] };
  }
  if (brief.revision !== args.revision) throw Error("Brief changed; refresh before editing");
  const next = {
    ...brief,
    paused,
    revision: brief.revision + 1,
    changedAt: new Date().toISOString(),
  };
  await ctx.writeResource("briefRevision", name + "-r" + next.revision, next);
  return { dataHandles: [await ctx.writeResource("brief", name, next)] };
}
async function decideBrief(
  ctx: Context,
  args: z.infer<typeof BriefDecision>,
  automatic = false,
) {
  const run = BriefRun.parse(await ctx.readResource("brief-run-" + args.run));
  const pick = run.picks.find((p) => p.id === args.pick);
  if (run.state !== "complete" || !pick) throw Error("Unknown published pick");
  const name = decisionName(run.brief.id, pick.id);
  const saved = await ctx.readResource(name);
  const prior = saved ? Decision.parse(saved) : undefined;
  if (prior?.requestId && args.decision === "get") return prior;
  const key = "brief/" + run.brief.id + "/" + pick.id;
  const idempotencyKey = messageKey(messageId("operator", key));
  const requestKey = requestId(idempotencyKey);
  if (args.decision === "get") {
    const recorded = await ctx.readResource("request-" + requestKey);
    if (recorded) {
      const request = RequestSchema.parse(recorded);
      if (request.discovery?.brief !== run.brief.id || request.discovery.pick !== pick.id) {
        throw Error("Existing request provenance differs");
      }
      await acceptedTurn(ctx, "operator", key, request.id, request.text);
      return Decision.parse({
        brief: run.brief.id,
        run: request.discovery.run,
        pick: pick.id,
        decision: "get",
        revision: (prior?.revision ?? 0) + 1,
        requestId: request.id,
        subject: "m-" + movieCatalogId(request.intent.media),
        changedAt: request.acceptedAt,
      });
    }
  }

  if (automatic) {
    const current = Brief.parse(await ctx.readResource("brief-" + run.brief.id));
    if (
      current.paused || current.revision !== run.brief.revision ||
      current.settings.acquisition !== "automatic" || !pick.eligible ||
      prior?.decision === "pass" || Date.parse(run.deadline) < Date.now()
    ) return;
  } else {
    if (prior?.decision === args.decision && prior.run === run.id) return prior;
    if ((prior?.revision ?? 0) !== args.revision) {
      throw Error("Pick changed; refresh before acting");
    }
  }
  let accepted = prior?.requestId, subject = prior?.subject;
  if (args.decision === "get") {
    if (!pick.eligible) throw Error("Verify the evidence before requesting this pick");
    const movies = (await ctx.readModelData(ctx.globalArgs.movies, "movie")).map((r) =>
      r.attributes
    );
    const [current] = rank(
      [pick],
      movies,
      run.brief.settings,
      new Date().toISOString().slice(0, 10),
    );
    if (current.local && automatic) return;
    if (current.local) throw Error("This title already has a verified file");
    if (!current.eligible) throw Error("Catalog evidence changed; run the brief again");
    const sameTitle = (await all(ctx)).map((r) => r.intent.media).find((m) =>
      m.mediaKind === "movie" && m.year === current.year &&
      canonical(m.title) === canonical(current.title)
    );
    if (sameTitle?.imdbId && current.imdbId && sameTitle.imdbId !== current.imdbId) {
      throw Error("Another request claims this title and year with a different identity");
    }
    const resolutionId = libraryItemId(run.brief.id, "pick:" + pick.id);
    const media = CandidateSchema.parse(
      sameTitle ?? {
        mediaKind: "movie",
        title: current.title,
        year: current.year,
        imdbId: current.imdbId,
        tmdbId: current.tmdbId,
        localId: current.localId ??
          (current.tmdbId ? undefined : libraryItemId("brief-movies", pick.id)),
        catalogId: current.catalogId ??
          (current.tmdbId ? undefined : 2 ** 52 + parseInt(pick.id.slice(0, 12), 16)),
        url: current.evidence.find((s) => s.claims.includes("identity"))?.url,
      },
    );
    await ctx.writeResource(
      "resolution",
      "resolution-" + resolutionId,
      ResolutionSchema.parse({
        resolutionId,
        query: media.title,
        mediaKind: "movie",
        year: media.year,
        checkedAt: new Date().toISOString(),
        candidates: [media],
      }),
    );
    const text = "Get " + pick.title + " (" + pick.year + ")";
    await acceptResolved({
      localId: media.localId,
      tmdbId: media.localId ? undefined : media.tmdbId,
      selection: { scope: "movie" },
      resolutionId,
      idempotencyKey,
      category: "tv",
      text,
      discovery: {
        brief: run.brief.id,
        run: run.id,
        revision: run.brief.revision,
        pick: pick.id,
        automatic,
      },
    }, ctx);
    accepted = requestKey;
    subject = "m-" + movieCatalogId(media);
    await acceptedTurn(ctx, "operator", key, accepted, text);
  }
  const decision = Decision.parse({
    brief: run.brief.id,
    run: run.id,
    pick: pick.id,
    revision: (prior?.revision ?? 0) + 1,
    decision: args.decision,
    requestId: accepted,
    subject,
    changedAt: new Date().toISOString(),
  });
  return decision;
}
export const model = {
  type: "@funsaized/hoardarr/requests",
  version: "2026.12.10.1",
  upgrades: [{
    toVersion: "2026.11.18.1",
    description: "Retain accepted requests",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.09.2",
    description: "Keep existing records and enable scoped library controls",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.09.3",
    description: "Preserve request state and add owner briefs and artwork choices",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.10.1",
    description: "Retain library conversations and allow verified movie batch reviews",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }],
  globalArguments: Globals,
  resources: {
    brief: resource(Brief, "Current owner brief"),
    briefRevision: resource(Brief, "Frozen owner instruction"),
    briefWork: resource(
      z.object({ run: z.string() }),
      "Next occurrence for the research workflow",
      "1d",
    ),
    briefRun: resource(BriefRun, "Scheduled occurrence and its published picks"),
    briefDecision: resource(Decision, "Owner decision scoped to a brief and film"),
    arrivalReading: resource(ArrivalReading, "Owner acknowledgment of verified delivery records"),
    artworkChoice: resource(ArtworkChoice, "Owner-selected artwork for an exact catalog subject"),
    displayLabel: resource(Label, "Owner display name for a stable catalog subject"),
    identitySuggestion: resource(
      z.object({ actor: Actor, verdict: Verdict }),
      "Adapter verdict bound to saved evidence",
    ),
    message: resource(Message, "Durable library message and scoped agent decision"),
    request: resource(RequestSchema, "Accepted user intent and its frozen membership"),
    resolution: resource(
      ResolutionSchema,
      "Explicit title candidates for request submission",
      "30d",
    ),
    pending: resource(
      z.object({ requests: z.array(z.record(z.string(), z.unknown())) }),
      "Bounded requests awaiting metadata",
      "30d",
    ),
    result: resource(z.object({ count: z.number() }), "Request intake summary", "30d"),
  },
  methods: {
    saveBrief: {
      description: "Create or revise one owner brief and queue its first occurrence.",
      arguments: SaveBrief.strip(),
      execute: (args: z.infer<typeof SaveBrief>, ctx: Context) =>
        writable(ctx, async () => {
          const name = "brief-" + args.id;
          const saved = await ctx.readResource(name);
          const prior = saved && Brief.parse(saved);
          if (
            prior && prior.revision !== args.revision &&
            !(prior.revision === args.revision + 1 &&
              JSON.stringify(prior.settings) === JSON.stringify(args.settings))
          ) {
            throw Error("Brief changed; refresh before editing");
          }
          if (!prior && args.revision !== 0) throw Error("Unknown brief");
          const brief = prior && prior.revision !== args.revision ? prior : Brief.parse({
            id: args.id,
            owner: "installation",
            revision: args.revision + 1,
            changedAt: new Date().toISOString(),
            paused: prior?.paused ?? false,
            settings: args.settings,
          });
          await ctx.writeResource("briefRevision", name + "-r" + brief.revision, brief);
          const handle = await ctx.writeResource("brief", name, brief);
          if (!args.revision && brief.settings.cadence === "once") {
            await queueBrief(ctx, brief, "first");
          }
          return { dataHandles: [handle] };
        }),
    },
    pauseBrief: {
      description: "Pause scheduling and future automatic acquisitions for a brief.",
      arguments: BriefCommand.strip(),
      execute: (args: z.infer<typeof BriefCommand>, ctx: Context) =>
        writable(ctx, () => editBrief(ctx, args, true)),
    },
    resumeBrief: {
      description: "Resume scheduling for a brief.",
      arguments: BriefCommand.strip(),
      execute: (args: z.infer<typeof BriefCommand>, ctx: Context) =>
        writable(ctx, () => editBrief(ctx, args, false)),
    },
    runBrief: {
      description: "Queue an occurrence without waiting for evidence.",
      arguments: BriefCommand.strip(),
      execute: (args: z.infer<typeof BriefCommand>, ctx: Context) =>
        writable(ctx, async () => {
          const brief = Brief.parse(await ctx.readResource("brief-" + args.id));
          const occurrence = "manual-" + args.key;
          const existing = await ctx.readResource("brief-run-" + digest([brief.id, occurrence]));
          if (existing) return { outputs: { run: BriefRun.parse(existing).id }, dataHandles: [] };
          if (brief.revision !== args.revision || brief.paused) {
            throw Error("Brief changed or paused");
          }
          return {
            outputs: { run: (await queueBrief(ctx, brief, occurrence)).id },
            dataHandles: [],
          };
        }),
    },
    dueBrief: {
      description: "Find a queued occurrence and record due Friday occurrences.",
      arguments: z.object({}),
      execute: (_: unknown, ctx: Context) =>
        writable(ctx, async () => {
          const now = new Date();
          for (const { attributes } of await ctx.readModelData("requests", "brief")) {
            const brief = Brief.parse(attributes);
            const date = friday(brief.settings, now);
            if (date && !brief.paused) await queueBrief(ctx, brief, "friday-" + date);
          }
          const pending = (await ctx.readModelData("requests", "briefRun"))
            .map((r) => BriefRun.parse(r.attributes)).filter((r) =>
              r.state === "queued" ||
              (r.state === "complete" && r.brief.settings.acquisition === "automatic" &&
                !r.automaticDone)
            )
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          for (const run of pending) {
            if (Date.parse(run.deadline) >= +now) {
              return {
                dataHandles: [
                  await ctx.writeResource("briefWork", "brief-work-current", { run: run.id }),
                ],
              };
            }
            await ctx.writeResource("briefRun", "brief-run-" + run.id, {
              ...run,
              ...(run.state === "complete" ? { automaticDone: true } : {
                state: "failed",
                finishedAt: now.toISOString(),
                note: "Research deadline expired",
              }),
            });
          }
          return {
            dataHandles: [await ctx.writeResource("briefWork", "brief-work-current", { run: "" })],
          };
        }),
    },
    publishBrief: {
      description: "Rank committed observations and recheck authority before automatic requests.",
      arguments: z.object({ run: BriefRun.shape.id }),
      execute: ({ run: id }: { run: string }, ctx: Context) =>
        writable(ctx, async () => {
          const name = "brief-run-" + id;
          let run = BriefRun.parse(await ctx.readResource(name));
          if (run.state === "failed") return { dataHandles: [] };
          if (run.state === "queued") {
            const observations = BriefObservation.parse(
              (await ctx.readModelData("brief-research", "observations")).find((r) =>
                r.name === "observations-" + id
              )?.attributes,
            );
            const movies = (await ctx.readModelData(ctx.globalArgs.movies, "movie")).map((r) =>
              r.attributes
            );
            const picks = rank(
              observations.sightings,
              movies,
              run.brief.settings,
              new Date().toISOString().slice(0, 10),
            );
            const permitted = picks.filter((p) => p.eligible && !p.local).slice(
              0,
              run.brief.settings.limit,
            )
              .map((p) => p.id);
            run = BriefRun.parse({
              ...run,
              state: "complete",
              finishedAt: new Date().toISOString(),
              note: observations.note,
              picks: picks.filter((p) => !p.eligible || p.local || permitted.includes(p.id)),
            });
            await ctx.writeResource("briefRun", name, run);
          }
          const handles = [];
          if (run.brief.settings.acquisition === "automatic" && !run.automaticDone) {
            for (const pick of run.picks.filter((p) => p.eligible && !p.local)) {
              const decision = await decideBrief(ctx, {
                run: id,
                pick: pick.id,
                decision: "get",
                revision: 0,
              }, true);
              if (decision) {
                handles.push(
                  await ctx.writeResource(
                    "briefDecision",
                    decisionName(run.brief.id, pick.id),
                    decision,
                  ),
                );
              }
            }
          }
          if (!run.automaticDone) {
            await ctx.writeResource("briefRun", name, { ...run, automaticDone: true });
          }
          return { dataHandles: handles };
        }),
    },
    decideBrief: {
      description: "Save, pass, undo, acknowledge, or acquire an exact published pick.",
      arguments: BriefDecision.strip(),
      execute: (args: z.infer<typeof BriefDecision>, ctx: Context) =>
        writable(ctx, async () => {
          const decision = (await decideBrief(ctx, args))!;
          return {
            dataHandles: [
              await ctx.writeResource(
                "briefDecision",
                decisionName(decision.brief, decision.pick),
                decision,
              ),
            ],
          };
        }),
    },
    acknowledgeArrivals: {
      description: "Acknowledge an exact delivery or the displayed arrivals batch.",
      arguments: Acknowledge.strip(),
      execute: (args: z.infer<typeof Acknowledge>, ctx: Context) =>
        writable(ctx, async () => {
          const name = "arrivals-owner";
          const prior = ArrivalReading.parse(
            await ctx.readResource(name) ?? { through: null, seen: [] },
          );
          const receipts = new Set((await ctx.readModelData("pipeline", "deliveryReceipt")).map(
            ({ attributes }) =>
              attributes.item + "@" + (attributes.receipt as { verifiedAt: string }).verifiedAt,
          ));
          if (args.receipts.some((r) => !receipts.has(r.subject + "@" + r.verifiedAt))) {
            throw Error("Unknown verified delivery");
          }
          const through = args.batch
            ? [prior.through ?? "", ...args.receipts.map((r) => r.verifiedAt)].sort().at(-1)!
            : prior.through;
          const seen = [
            ...new Set([
              ...prior.seen,
              ...args.receipts.map((r) => r.subject + "@" + r.verifiedAt),
            ]),
          ]
            .filter((id) => id.split("@")[1] > (through ?? "")).slice(-500);
          return {
            dataHandles: [await ctx.writeResource("arrivalReading", name, { through, seen })],
          };
        }),
    },
    changeArtwork: {
      description: "Pin a poster or still to a stable catalog subject.",
      arguments: ArtworkChoice.strip(),
      execute: (args: z.infer<typeof ArtworkChoice>, ctx: Context) =>
        writable(ctx, async () => {
          const rows = await collectionRows(ctx, args);
          if (!rows.length) throw Error("Unknown catalog subject");
          return {
            dataHandles: [
              await ctx.writeResource("artworkChoice", "artwork-choice-" + args.subject, args),
            ],
          };
        }),
    },
    renameSubject: {
      description: "Set a library display name without changing provider identity or file paths.",
      arguments: Rename.strip(),
      execute: (args: z.infer<typeof Rename>, ctx: Context) =>
        writable(ctx, async () => {
          const rows = await collectionRows(ctx, args);
          const first = rows[0];
          let original = first?.[
            args.subject.startsWith("s-")
              ? "showName"
              : args.subject.startsWith("e-")
              ? "episodeTitle"
              : "title"
          ];
          if (!first && args.subject.startsWith("s-")) {
            const configured = (await ctx.readModelData(ctx.globalArgs.episodes, "showList"))
              .flatMap((r) => r.attributes.shows as { tmdbId: number; name: string }[] || []);
            original = configured.find((show) => "s-" + show.tmdbId === args.subject)?.name;
          }
          if (!first && original == null) throw Error("Unknown catalog subject");
          const key = "label-" + args.subject;
          const current = (await ctx.readResource(key))?.name ?? original ?? "";
          if (current !== args.name && current !== args.previous) {
            throw Error("Display name changed; refresh this title");
          }
          return {
            dataHandles: [
              await ctx.writeResource("displayLabel", key, {
                subject: args.subject,
                name: args.name,
              }),
            ],
          };
        }),
    },
    requestCopies: {
      description:
        "Queue a frozen set of missing copies under the existing media request dispatcher.",
      arguments: CopyCommand,
      execute: (args: z.infer<typeof CopyCommand>, ctx: Context) =>
        writable(ctx, async () => {
          const key = "copies/" + args.key, id = requestId(messageKey(messageId(args.actor, key)));
          const existing = await ctx.readResource("request-" + id);
          const request = existing ? RequestSchema.parse(existing) : copyRequest(
            args.selection,
            await collectionRows(ctx, args.selection),
            id,
            args.key,
            new Date().toISOString(),
          );
          if (
            request.copySelection?.subject !== args.selection.subject ||
            request.copySelection.season !== args.selection.season
          ) throw Error("Copy request key already used");
          if (!existing) await ctx.writeResource("request", "request-" + id, request);
          return await acceptedTurn(ctx, args.actor, key, id, request.text, args.selection.subject);
        }),
    },
    requestTitle: {
      description:
        "Accept a selected title and schedule its existing scoped acquisition immediately.",
      arguments: TitleCommand,
      execute: (args: z.infer<typeof TitleCommand>, ctx: Context) =>
        writable(ctx, async () => {
          const key = "titles/" + args.key, idempotencyKey = messageKey(messageId(args.actor, key));
          await acceptResolved({ ...args.proposal, idempotencyKey, text: args.text }, ctx);
          return await acceptedTurn(ctx, args.actor, key, requestId(idempotencyKey), args.text);
        }),
    },
    putMessage: {
      description: "Save an owner message before acknowledging it",
      arguments: z.object({ actor: Actor, input: MessageInput }),
      execute: (args: { actor: string; input: z.infer<typeof MessageInput> }, ctx: Context) =>
        writable(ctx, () => putMessage(ctx, args.actor, args.input)),
    },
    claimMessage: {
      description: "Claim a pending inbox message for bounded interpretation",
      arguments: z.object({ actor: Actor, id: MessageId.optional() }),
      execute: (args: { actor: string; id?: string }, ctx: Context) =>
        writable(ctx, () => claimMessage(ctx, args.actor, args.id)),
    },
    renewMessageClaim: {
      description: "Extend an active inbox claim while evidence is being verified",
      arguments: z.object({ actor: Actor, id: MessageId, token: z.uuid() }),
      execute: (args: { actor: string; id: string; token: string }, ctx: Context) =>
        writable(ctx, () => renewMessageClaim(ctx, args.actor, args.id, args.token)),
    },
    replyMessage: {
      description: "Record one proposal or clarification under a live claim",
      arguments: z.object({ actor: Actor, id: MessageId, token: z.uuid(), reply: Reply }),
      execute: (
        args: { actor: string; id: string; token: string; reply: z.infer<typeof Reply> },
        ctx: Context,
      ) => writable(ctx, () => replyMessage(ctx, args.actor, args.id, args.token, args.reply)),
    },
    acceptMessage: {
      description: "Accept the saved candidate and link its durable request to the inbox message",
      arguments: z.object({ id: MessageId }),
      execute: (args: { id: string }, ctx: Context) =>
        writable(ctx, async () => {
          const m = await readMessage(ctx, args.id);
          if (m.reply?.kind !== "request") throw Error("No acquisition proposal");
          if (m.requestId) return await saveMessage(ctx, m);
          const { defer, ...proposal } = m.reply.proposal;
          const idempotencyKey = messageKey(m.id);
          await acceptResolved({ ...proposal, idempotencyKey, text: m.input.text }, ctx);
          return await saveMessage(ctx, {
            ...m,
            requestId: requestId(idempotencyKey),
            dispatch: defer ? "deferred" : "pending",
          });
        }),
    },
    suggestIdentity: {
      description: "Validate an external curator answer against the current revision",
      arguments: z.object({ actor: Actor, verdict: Verdict }),
      execute: (args: { actor: string; verdict: z.infer<typeof Verdict> }, ctx: Context) =>
        writable(ctx, async () => {
          const inbox = await ctx.readModelData("tracked-tv", "curatorInbox");
          const cases = inbox.flatMap((r) => CuratorCase.array().parse(r.attributes.questions));
          const q = cases.find((q) => q.revision === args.verdict.revision);
          if (!q || !checkedAnswer(q, args.verdict)) {
            throw Error("Identity evidence changed or verdict lacks support");
          }
          const key = "suggestion-" + q.revision, existing = await ctx.readResource(key);
          if (existing && JSON.stringify(existing.verdict) !== JSON.stringify(args.verdict)) {
            throw Error("Revision already answered");
          }
          return {
            dataHandles: [await ctx.writeResource("identitySuggestion", key, existing ?? args)],
          };
        }),
    },
    stopFollowing: {
      description: "End membership expansion and preserve already accepted targets",
      arguments: z.object({ id: RequestId, revision: z.iso.datetime() }),
      execute: (args: { id: string; revision: string }, ctx: Context) =>
        writable(ctx, async () => {
          const r = RequestSchema.parse(await ctx.readResource("request-" + args.id));
          if (
            !continuingScope(r.intent.selection.scope) ||
            args.revision !== (r.expandedAt ?? r.acceptedAt)
          ) throw Error("Follow changed. Read the request again");
          if (r.endedAt) return { dataHandles: [] };
          return {
            dataHandles: [
              await ctx.writeResource("request", "request-" + r.id, {
                ...r,
                endedAt: new Date().toISOString(),
                targets: r.targets ?? [],
                nextResolutionAt: null,
              }),
            ],
          };
        }),
    },
    delayMessage: {
      description: "Keep a failed intake step eligible for a later retry",
      arguments: z.object({ id: MessageId, token: z.uuid().optional() }),
      execute: (args: { id: string; token?: string }, ctx: Context) =>
        writable(ctx, async () => {
          const m = await readMessage(ctx, args.id);
          if (m.requestId || (args.token && (m.reply || m.claim?.token !== args.token))) {
            return { dataHandles: [] };
          }
          const retries = (m.retries ?? 0) + 1;
          return await saveMessage(ctx, {
            ...m,
            claim: args.token ? null : m.claim,
            retries,
            retryAt: new Date(
              Date.now() + Math.min(3600, 60 * 2 ** Math.min(retries - 1, 6)) * 1000,
            ).toISOString(),
          });
        }),
    },
    dispatchMessage: {
      description: "Claim or finish one immediate execution attempt",
      arguments: z.object({
        id: MessageId,
        from: z.enum(["pending", "started"]),
        to: z.enum(["started", "served", "pending"]),
        reason: z.string().max(300).optional(),
      }),
      execute: (
        args: {
          id: string;
          from: "pending" | "started";
          to: "started" | "served" | "pending";
          reason?: string;
        },
        ctx: Context,
      ) =>
        writable(ctx, async () => {
          const m = await readMessage(ctx, args.id);
          if (!m.requestId || m.dispatch !== args.from) throw Error("Dispatch state changed");
          if (args.from === "pending" ? args.to !== "started" : args.to === "started") {
            throw Error("Invalid dispatch transition");
          }
          return await saveMessage(ctx, {
            ...m,
            dispatch: args.to,
            dispatchAt: new Date().toISOString(),
            dispatchReason: args.reason,
            nextAttempt: args.to === "pending"
              ? new Date(Date.now() + 60000).toISOString()
              : undefined,
          });
        }),
    },
    resolve: {
      description:
        "Resolve explicit media identity without adding anything to acquisition catalogs",
      arguments: ResolveArgs,
      execute: async (args: z.infer<typeof ResolveArgs>, ctx: Context) => {
        if (!ctx.globalArgs.supported && !args.local) {
          throw new Error("Configured discovery provider does not support scoped requests");
        }
        return await withOperatorGate(ctx.repoDir, false, async () => {
          await writable(ctx, async () => {});
          if (args.imdbId && !args.local) {
            throw new Error("Use --local to confirm an external alias");
          }
          if (args.local && (args.mediaKind !== "movie" || !args.year || args.tmdbId)) {
            throw new Error("Local confirmation requires movie title and year");
          }
          const candidates: z.infer<typeof ResolutionSchema>["candidates"] =
            args.mediaKind === "movie"
              ? (await ctx.readModelData(ctx.globalArgs.movies, "movie")).flatMap(
                ({ attributes }) => {
                  const { tmdbId, title, year } = attributes;
                  if (
                    typeof title !== "string" || (typeof tmdbId !== "number" && !attributes.localId)
                  ) return [];
                  if (args.year !== undefined && args.year !== year) return [];
                  if (
                    args.tmdbId !== undefined
                      ? args.tmdbId !== tmdbId
                      : canonicalTitle(args.query) !== canonicalTitle(title)
                  ) return [];
                  return [{
                    ...(typeof tmdbId === "number" ? { tmdbId } : {}),
                    ...(attributes.localId
                      ? {
                        localId: String(attributes.localId),
                        catalogId: movieCatalogId(attributes),
                      }
                      : {}),
                    ...(attributes.imdbId ? { imdbId: String(attributes.imdbId) } : {}),
                    title,
                    year: typeof year === "number" ? year : null,
                    mediaKind: "movie" as const,
                    ...(tmdbId ? { url: `https://www.themoviedb.org/movie/${tmdbId}` } : {}),
                  }];
                },
              )
              : [];
          if (args.local && !candidates.length) {
            const previous = await ctx.readResource("resolution-" + args.resolutionId);
            if (previous) {
              const saved = ResolutionSchema.parse(previous);
              if (saved.query !== args.query || saved.year !== args.year || !saved.local) {
                throw new Error("Resolution already exists");
              }
              candidates.push(...saved.candidates);
            } else {
              const accepted = (await all(ctx)).map((r) => r.intent.media).filter((m) =>
                m.localId && m.year === args.year &&
                canonicalTitle(m.title) === canonicalTitle(args.query)
              );
              if (accepted.length) {
                candidates.push(...new Map(accepted.map((m) => [m.localId, m])).values());
              } else {
                // Retain numeric storage/receipt keys while keeping external IDs separate.
                const catalogId = 2 ** 52 +
                  Number.parseInt(args.resolutionId.replaceAll("-", "").slice(0, 12), 16);
                candidates.push({
                  catalogId,
                  localId: args.resolutionId,
                  imdbId: args.imdbId,
                  title: args.query,
                  year: args.year!,
                  mediaKind: "movie",
                });
              }
            }
          }
          if (args.local && candidates.length > 20) {
            throw new Error("Too many matching movies; resolve by exact identity");
          }
          if (args.imdbId && candidates.some((c) => c.imdbId !== args.imdbId)) {
            throw new Error("Existing candidate needs alias review");
          }
          let resolution;
          if (candidates.length && candidates.length <= 20) {
            resolution = ResolutionSchema.parse({
              ...args,
              checkedAt: new Date().toISOString(),
              candidates,
            });
          } else {
            const records = await invoke(
              ctx,
              ctx.globalArgs.metadata,
              ctx.globalArgs.resolveMethod,
              args,
            );
            const row = records.find((r) => r.name === `request-resolution-${args.resolutionId}`);
            resolution = ResolutionSchema.parse(row?.attributes);
          }
          return await writable(
            ctx,
            async () => ({
              dataHandles: [
                await ctx.writeResource(
                  "resolution",
                  `resolution-${args.resolutionId}`,
                  resolution,
                ),
              ],
            }),
          );
        });
      },
    },
    submit: {
      description:
        "Accept an idempotent request using a previously resolved candidate; preserve shared media progress",
      arguments: Submit,
      execute: (args: z.infer<typeof Submit>, ctx: Context) =>
        writable(ctx, async () => {
          return await acceptResolved(args, ctx);
        }),
    },
    plan: {
      description: "Select unresolved requests due for bounded metadata expansion",
      arguments: Owned,
      execute: async (args: z.infer<typeof Owned>, ctx: Context) => {
        await assertLease(ctx.repoDir, args.owner);
        const requests = await all(ctx);
        if (args.requestId && !requests.some((r) => r.id === args.requestId)) {
          throw new Error("Unknown request id");
        }
        const now = new Date().toISOString();
        const pending = requests.filter((r) =>
          (!args.requestId || r.id === args.requestId) && (r.targets === null || follows(r)) &&
          (!r.nextResolutionAt || r.nextResolutionAt <= now)
        )
          .sort((a, b) => a.acceptedAt.localeCompare(b.acceptedAt) || a.id.localeCompare(b.id))
          .slice(0, 20)
          .map(({ id, fingerprint, acceptedAt, intent }) => ({
            id,
            fingerprint,
            acceptedAt,
            intent,
          }));
        return {
          dataHandles: [
            await ctx.writeResource("pending", "pending-current", { requests: pending }),
          ],
        };
      },
    },
    ingest: {
      description:
        "Replay complete request metadata and idempotently ingest only its scoped catalog targets",
      arguments: Owned,
      execute: async (args: z.infer<typeof Owned>, ctx: Context) => {
        await assertLease(ctx.repoDir, args.owner);
        const evidence = ctx.globalArgs.supported
          ? await ctx.readModelData(ctx.globalArgs.metadata, "requestTargets")
          : [];
        const movies = new Set(
          (await ctx.readModelData(ctx.globalArgs.movies, "movie")).map((r) =>
            `m-${movieCatalogId(r.attributes)}`
          ),
        );
        const episodeRows = (await ctx.readModelData(ctx.globalArgs.episodes, "episode")).map((r) =>
          r.attributes
        );
        const episodes = new Set(episodeRows.map((r) => `e-${episodeCatalogId(r)}`));
        const episodeAliases = new Map(
          episodeRows.filter((r) => r.tmdbEpisodeId && r.catalogId)
            .map((r) => [r.tmdbEpisodeId, episodeCatalogId(r)]),
        );
        let count = 0;
        for (let request of await all(ctx)) {
          if (
            (args.requestId && args.requestId !== request.id) ||
            (request.ingestedAt && !follows(request))
          ) continue;
          const refresh = follows(request) &&
            (!request.nextResolutionAt || request.nextResolutionAt <= new Date().toISOString());
          if (request.targets === null || refresh) {
            const row = evidence.find((r) => r.name === `request-targets-${request.id}`);
            if (!row) continue;
            const result = TargetsResult.parse(row.attributes);
            if (result.requestId !== request.id || result.fingerprint !== request.fingerprint) {
              throw new Error("Request metadata identity differs");
            }
            if (request.expandedAt && result.checkedAt <= request.expandedAt) continue;
            if (!result.ok) {
              if (request.nextResolutionAt && request.nextResolutionAt > result.checkedAt) continue;
              request = {
                ...request,
                error: result.error ?? "Metadata expansion failed",
                nextResolutionAt: new Date(
                  Date.parse(result.checkedAt) + ctx.globalArgs.retryHours * 3600000,
                ).toISOString(),
              };
              await ctx.writeResource("request", `request-${request.id}`, request);
              continue;
            }
            const accepted = validateTargets(request, result.targets, result.checkedAt);
            const key = (t: typeof accepted[number]) =>
              t.mediaKind === "episode" ? "episode-" + t.tmdbEpisodeId : targetKey(t);
            const merged = new Map((request.targets ?? []).map((t) => [key(t), t]));
            for (const t of accepted) if (!merged.has(key(t))) merged.set(key(t), t);
            const selection = request.intent.selection;
            const complete = selection.finalEpisode !== undefined &&
              new Set(
                  [...merged.values()].flatMap((t) =>
                    t.mediaKind === "episode" ? [t.episodeNumber] : []
                  ),
                ).size === selection.finalEpisode;
            const continues = follows(request) && !complete;
            request = {
              ...request,
              targets: [...merged.values()],
              ingestedAt: null,
              ...(complete ? { endedAt: result.checkedAt } : {}),
              expandedAt: result.checkedAt,
              error: null,
              nextResolutionAt: continues
                ? new Date(Date.parse(result.checkedAt) + ctx.globalArgs.retryHours * 3600000)
                  .toISOString()
                : null,
            };
            // Freeze membership before touching catalogs; interrupted ingestion replays this exact set.
            await ctx.writeResource("request", `request-${request.id}`, request);
          }
          if (request.ingestedAt) continue;
          if (request.copySelection) {
            const frozen = Object.entries(request.copySelection.deliveries);
            for (
              const [prefix, model] of [["m-", ctx.globalArgs.movies], [
                "e-",
                ctx.globalArgs.episodes,
              ]]
            ) {
              const copies = frozen.filter(([k]) => k.startsWith(prefix)).map((
                [k, archivedAt],
              ) => ({ id: Number(k.slice(2)), archivedAt }));
              if (copies.length) await invoke(ctx, model, "restoreCopies", { copies });
            }
            await ctx.writeResource("request", "request-" + request.id, {
              ...request,
              ingestedAt: new Date().toISOString(),
            });
            continue;
          }
          const targets = request.targets!.map((t) => {
            if (t.mediaKind !== "episode") return t;
            const catalogId = episodeAliases.get(t.tmdbEpisodeId);
            return catalogId && catalogId !== t.catalogId ? { ...t, catalogId } : t;
          });
          if (targets.some((t, i) => t !== request.targets![i])) {
            request = { ...request, targets };
            await ctx.writeResource("request", "request-" + request.id, request);
          }
          if (
            targets.some((t) =>
              t.mediaKind === "episode" && !episodes.has(targetKey(t)) &&
              episodeRows.some((r) =>
                r.tvmazeEpisodeId && !r.tmdbEpisodeId &&
                (r.showTmdbId === t.showTmdbId ||
                  String(r.showName).toLowerCase() === t.showName.toLowerCase()) &&
                r.seasonNumber === t.seasonNumber && r.episodeNumber === t.episodeNumber
              )
            )
          ) {
            await ctx.writeResource("request", "request-" + request.id, {
              ...request,
              error: "Confirm the matching TVmaze episode identity before request ingestion",
            });
            continue;
          }
          const today = new Date().toISOString().slice(0, 10);
          const due = request.targets!.filter((t) =>
            t.mediaKind === "movie" || !!t.airDate && t.airDate <= today
          );
          if (request.intent.selection.downloadAgain) {
            await invoke(ctx, ctx.globalArgs.movies, "reacquireArchived", {
              tmdbId: movieCatalogId(request.intent.media),
              acceptedAt: request.acceptedAt,
            });
          }
          for (const kind of ["movie", "episode"] as const) {
            const known = kind === "movie" ? movies : episodes;
            const missing = due.filter((t) => t.mediaKind === kind && !known.has(targetKey(t)));
            for (let i = 0; i < missing.length; i += 500) {
              const batch = missing.slice(i, i + 500);
              await invoke(
                ctx,
                kind === "movie" ? ctx.globalArgs.movies : ctx.globalArgs.episodes,
                "ingest",
                { discoveries: batch },
              );
              for (const target of batch) known.add(targetKey(target));
              count += batch.length;
            }
          }
          if (due.length === request.targets!.length) {
            await ctx.writeResource("request", `request-${request.id}`, {
              ...request,
              ingestedAt: new Date().toISOString(),
              error: null,
            });
          }
        }
        return { dataHandles: [await ctx.writeResource("result", "result-current", { count })] };
      },
    },
  },
};
