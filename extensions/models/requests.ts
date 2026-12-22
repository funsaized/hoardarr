import {
  OwnerRecord,
  ownerRecordName,
  OwnerStamp,
  ownerTransition,
  RecordOwner,
} from "./_lib/owner_journal.ts";
import { PreferenceChange, preferenceChange } from "./_lib/owner_taste.ts";
import { occurrence, ranked, scheduled, Taste } from "./_lib/curator.ts";
import { Ledger, ledger, Reserve, reserveMedia } from "./_lib/media_reservation.ts";
import { huntCommand, HuntSettings } from "./_lib/hunt_review.ts";
import { Choice } from "./_lib/release_choice.ts";
import {
  bound,
  Candidate,
  commandDigest,
  commandName,
  episodeText,
  Intake,
  Journal,
} from "./_lib/terminal_command.ts";
import { fixtureVolume } from "./_lib/export_check.ts";
import { libraryReview } from "./_lib/library_review.ts";
import { CheckCopy, CopyReading, inspectDelivery } from "./_lib/copy_inspection.ts";
import { authorized, CuratorDraft, drafts, named, Slot } from "./_lib/owner_intent.ts";
import {
  DecideMessage,
  maxImmediateAttempts,
  maxTurnFailures,
  RetryMessage,
} from "./_lib/inbox.ts";
import { Acknowledge, ArrivalReading, verifyArrivals } from "./_lib/arrivals.ts";
import { ArtworkEdit, artworkRevision, ArtworkSelection, ArtworkUpdate } from "./_lib/artwork.ts";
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
  withPlan,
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
  contradicts,
  Decision,
  decisionName,
  digest,
  friday,
  previewBrief,
  rank,
  sameMovie,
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
  coversFinale,
  currentSelection,
  fingerprint,
  follows,
  IntentSchema,
  membershipRevision,
  MovieTarget,
  RequestId,
  requestId,
  RequestSchema,
  ResolutionSchema,
  ResolveArgs,
  ResolveFinale,
  ScopeSchema,
  targetKey,
  TargetsResult,
  validateTargets,
} from "./_lib/requests.ts";

import {
  authorizePick,
  confirmPick,
  curate,
  CuratorSettings,
  Meter,
  meter,
} from "./_lib/curator_writer.ts";
import {
  Edition,
  Observation,
  observeOwner,
  OwnerSearch,
  Pin,
  pinOwner,
} from "./_lib/owner_hunt.ts";
const Globals = z.object({
  ownerSearch: OwnerSearch.optional(),
  curator: CuratorSettings.optional(),
  huntSettings: HuntSettings.optional(),
  libraryRoot: z.string().startsWith("/").optional(),
  metadata: z.string().default("request-metadata"),
  resolveMethod: z.string().default("resolveTitle"),
  supported: z.boolean().default(true),
  movies: z.string().default("movie-catalog"),
  episodes: z.string().default("episode-catalog"),
  retryHours: z.number().int().positive().default(24),
  storage: StorageSchema.optional(),
});
type Context = Runtime & {
  queryData?: (predicate: string, select: string) => Promise<unknown[]>;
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
async function writable<T>(ctx: Context, action: (idle: boolean) => Promise<T>): Promise<T> {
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
        return await action(!lease);
      }),
  );
}
async function markArrivals(ctx: Context, args: z.infer<typeof Acknowledge>) {
  const name = "arrivals-owner";
  const prior = ArrivalReading.parse(
    await ctx.readResource(name) ?? { through: null, seen: [] },
  );
  await verifyArrivals(ctx, args.receipts);
  // A high-water mark can swallow a concurrent receipt or an older unread page.
  // Retain the legacy cursor for old readers. Marks live exactly as long as receipts.
  const through = prior.through;
  const seen = [
    ...new Set([
      ...prior.seen,
      ...args.receipts.map((r) => r.subject + "@" + r.verifiedAt),
    ]),
  ].slice(-500);
  for (const r of args.receipts) {
    const id = r.subject + "@" + r.verifiedAt;
    const key = "arrival-" + digest([id]);
    if (!await ctx.readResource(key)) await ctx.writeResource("arrivalMark", key, { id });
  }
  return {
    dataHandles: [await ctx.writeResource("arrivalReading", name, { through, seen })],
  };
}

const OwnerIntake = z.object({
  stamp: OwnerStamp,
  resume: z.boolean().optional(),
  message: MessageInput.optional(),
  title: z.strictObject({ text: z.string().trim().min(1).max(4000), proposal: Proposal })
    .optional(),
  region: z.string().regex(/^[A-Z]{2}$/).optional(),
  arrivals: Acknowledge.optional(),
});

/** One Swamp invocation, including the reservation and outcome. Never infer a
 * successful result from a missing reservation or a partial multi-record write. */
async function ownerIntake(ctx: Context, input: z.infer<typeof OwnerIntake>) {
  const { stamp: proposed, message, title, arrivals, region } = OwnerIntake.parse(input);
  const name = ownerRecordName(proposed.key);
  const prior = await ctx.readResource(name);
  const saved = prior ? OwnerRecord.parse(prior) : undefined;
  if (saved) {
    if (
      !input.resume || saved.outcome || proposed.digest !== saved.digest ||
      proposed.actor !== saved.actor ||
      proposed.key !== saved.key || proposed.op !== saved.op || proposed.uid !== saved.uid ||
      proposed.installation !== saved.installation || proposed.generation !== saved.generation ||
      proposed.revision !== saved.revision
    ) return { dataHandles: [] };
  }
  // Only idempotent intake can finish a matching interrupted reservation. The
  // Swamp behavior lock serializes this read, the effect and its outcome.
  const stamp = saved ? OwnerStamp.strip().parse(saved) : proposed;
  if ([title, message, arrivals].filter(Boolean).length !== 1) throw Error("One intake required");
  let effect;
  if (
    stamp.op === "messages.put" && message && !arrivals && message.key === stamp.key &&
    !message.text.startsWith("/")
  ) {
    // Single-title terminal turns are reviewable even without a dispatcher.
    // Never infer permission from a conversation or from the saved wording.
    const exact = !message.parent && !message.previous ? named(message.text) : undefined;
    const slots: Slot[] = message.askAgent
      ? []
      : exact
      ? [{ kind: "title", ...exact }]
      : drafts(message.text, region ?? "US", message.timezone ?? "UTC");
    effect = async () => {
      const id = messageId(stamp.actor, stamp.key);
      const prior = await ctx.readResource(id);
      if (prior) {
        const msg = Message.parse(prior);
        if (msg.actor !== stamp.actor || JSON.stringify(msg.input) !== JSON.stringify(message)) {
          throw Error("Changed message");
        }
      } else await putMessage(ctx, stamp.actor, message, slots);
      return { id };
    };
  } else if (
    stamp.op === "titles.request" && title && !title.proposal.defer &&
    !title.proposal.selection.downloadAgain
  ) {
    effect = async () => {
      const key = "titles/" + stamp.key;
      const id = messageId(stamp.actor, key);
      const idempotencyKey = messageKey(id);
      const rid = requestId(idempotencyKey);
      await acceptResolved(
        { ...title.proposal, text: title.text, idempotencyKey },
        ctx,
        undefined,
        true,
      );
      const old = await ctx.readResource(id);
      if (old) {
        const msg = Message.parse(old);
        if (msg.requestId !== rid || msg.actor !== stamp.actor || msg.input.text !== title.text) {
          throw Error("Changed request");
        }
      } else await acceptedTurn(ctx, stamp.actor, key, rid, title.text);
      return { id, requestId: rid };
    };
  } else if (
    stamp.op === "arrivals.ack" && arrivals && !message &&
    arrivals.receipts.length && (arrivals.receipts.length === 1 || arrivals.batch)
  ) {
    effect = async () => {
      await markArrivals(ctx, arrivals);
      return { marked: arrivals.receipts.length };
    };
  } else throw Error("Unsupported intake");
  const hold = saved ?? ownerTransition(stamp, null, new Date().toISOString())!;
  if (!saved) await ctx.writeResource("ownerCommand", name, hold);
  const result = await effect();
  const entry = ownerTransition(
    { ...stamp, outcome: { state: "complete", result } },
    hold,
    new Date().toISOString(),
  )!;
  return { dataHandles: [await ctx.writeResource("ownerCommand", name, entry)] };
}

async function acceptResolved(
  args: z.infer<typeof Submit>,
  ctx: Context,
  reserve?: () => Promise<void>,
  reuse = false,
) {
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
    if (prior.text !== args.text || prior.resolutionId !== args.resolutionId) {
      throw Error("Request key already used with different evidence");
    }
    const repeated = IntentSchema.parse({
      media: prior.intent.media,
      selection: args.selection,
      category: args.category,
    });
    if (prior.fingerprint !== fingerprint(repeated)) {
      throw new Error("Idempotency key already belongs to a different request");
    }
    await reserve?.();
    if (reuse) return { dataHandles: [] };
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
  await reserve?.();
  return { dataHandles: [await ctx.writeResource("request", `request-${id}`, request)] };
}
const Owner = z.enum(["board", "operator", "terminal-owner"]);
const SetFinale = ResolveFinale.extend({ actor: Owner }).strip();
const origin = { actor: Owner.default("operator") };
const SaveInstruction = SaveBrief.extend({ ...origin, useTaste: z.boolean().optional() }).strip();
const ControlInstruction = BriefCommand.extend(origin).strip();
const ReviewPick = BriefDecision.extend(origin).strip();
const CopyCommand = z.object({
  actor: Owner,
  key: z.uuid(),
  selection: CopySelection,
  absence: RequestSchema.shape.copySelection.unwrap().shape.absence,
});
const TitleCommand = z.object({
  actor: Owner,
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
async function queueBrief(
  ctx: Context,
  brief: z.infer<typeof Brief>,
  occurrence: string,
  queuedBy: z.infer<typeof Owner> | "schedule",
) {
  const id = digest([brief.id, occurrence]);
  const name = "brief-run-" + id;
  const prior = await ctx.readResource(name);
  if (prior) return BriefRun.parse(prior);
  const now = Date.now();
  const tasteRevision = brief.useTaste
    ? Taste.parse(await ctx.readResource("owner-taste") ?? {}).revision
    : undefined;
  const run = BriefRun.parse({
    tasteRevision,
    id,
    brief,
    occurrence,
    queuedBy,
    createdAt: new Date(now).toISOString(),
    deadline: new Date(now + 30 * 60 * 1000).toISOString(),
    state: "queued",
    picks: [],
  });
  await ctx.writeResource("briefRun", name, run);
  return run;
}
async function persistBrief(ctx: Context, args: z.infer<typeof SaveInstruction>) {
  if (args.actor === "terminal-owner" && args.settings.acquisition !== "suggestions") {
    throw Error("Automatic acquisition unavailable");
  }
  if (
    args.useTaste &&
    (args.actor !== "terminal-owner" || args.settings.acquisition !== "suggestions")
  ) throw Error("Taste requires an owner suggestion");
  const preview = previewBrief(args.settings);
  if (preview.warning) throw Error(preview.warning);
  const name = "brief-" + args.id;
  const saved = await ctx.readResource(name);
  const prior = saved && Brief.parse(saved);
  if (
    prior && prior.revision !== args.revision &&
    !(prior.revision === args.revision + 1 &&
      !!prior.useTaste === !!args.useTaste &&
      JSON.stringify(prior.settings) === JSON.stringify(args.settings))
  ) {
    throw Error("Brief changed; refresh before editing");
  }
  if (!prior && args.revision !== 0) throw Error("Unknown brief");
  const brief = prior && prior.revision !== args.revision ? prior : Brief.parse({
    id: args.id,
    owner: "installation",
    actor: args.actor,
    revision: args.revision + 1,
    changedAt: new Date().toISOString(),
    paused: prior?.paused ?? false,
    useTaste: args.useTaste,
    settings: args.settings,
  });
  await ctx.writeResource("briefRevision", name + "-r" + brief.revision, brief);
  const handle = await ctx.writeResource("brief", name, brief);
  if (!args.revision && brief.settings.cadence === "once") {
    await queueBrief(ctx, brief, "first", brief.actor ?? args.actor);
  }
  return { dataHandles: [handle] };
}
async function checkBriefKey(
  ctx: Context,
  args: z.infer<typeof ControlInstruction>,
  pause?: boolean,
) {
  const conflict = () => {
    throw Error("Command key conflicts with a previous brief action");
  };
  for (const r of await ctx.readModelData("requests", "briefRevision")) {
    if (r.attributes.command !== args.key) continue;
    const old = Brief.parse(r.attributes);
    if (
      old.actor && old.actor !== args.actor || old.id !== args.id ||
      old.revision !== args.revision + 1 || old.paused !== pause
    ) {
      conflict();
    }
  }
  for (const r of await ctx.readModelData("requests", "briefRun")) {
    if (r.attributes.occurrence !== "manual-" + args.key) continue;
    const old = BriefRun.parse(r.attributes);
    if (
      old.queuedBy && old.queuedBy !== args.actor || old.brief.id !== args.id ||
      old.brief.revision !== args.revision || pause !== undefined
    ) {
      conflict();
    }
  }
}
async function editBrief(
  ctx: Context,
  args: z.infer<typeof ControlInstruction>,
  paused: boolean,
) {
  await checkBriefKey(ctx, args, paused);
  const name = "brief-" + args.id;
  const brief = Brief.parse(await ctx.readResource(name));
  if (!paused && args.actor === "terminal-owner" && brief.settings.acquisition !== "suggestions") {
    throw Error("Review the existing authority before resuming");
  }
  if (
    brief.revision === args.revision + 1 && brief.paused === paused && brief.command === args.key
  ) {
    return { dataHandles: [await ctx.writeResource("brief", name, brief)] };
  }
  if (brief.revision !== args.revision) throw Error("Brief changed; refresh before editing");
  const next = {
    ...brief,
    command: args.key,
    actor: args.actor,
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
  actor: z.infer<typeof Owner> | "automation",
  reconcileOnly = false,
) {
  const automatic = actor === "automation";
  const run = BriefRun.parse(await ctx.readResource("brief-run-" + args.run));
  const pick = run.picks.find((p) => p.id === args.pick);
  if (run.state !== "complete" || !pick) throw Error("Unknown published pick");
  const name = decisionName(run.brief.id, pick.id);
  const saved = await ctx.readResource(name);
  const prior = saved ? Decision.parse(saved) : undefined;
  if (prior?.requestId && args.decision === "get") return reconcileOnly ? undefined : prior;
  const key = "brief/" + run.brief.id + "/" + pick.id;
  // Keep the original installation-wide dispatch key across principals. The
  // decision and immutable request record who actually authorized the effect.
  const idempotencyKey = messageKey(messageId("operator", key));
  const requestKey = requestId(idempotencyKey);
  if (args.decision === "get") {
    const recorded = await ctx.readResource("request-" + requestKey);
    if (recorded) {
      const request = RequestSchema.parse(recorded);
      if (request.discovery?.brief !== run.brief.id || request.discovery.pick !== pick.id) {
        throw Error("Existing request provenance differs");
      }
      if (reconcileOnly && request.discovery.run !== run.id) return;
      if (run.brief.curator && request.discovery.automatic) await confirmPick(ctx, request.id);
      await acceptedTurn(ctx, "operator", key, request.id, request.text);
      return Decision.parse({
        actor: request.discovery.actor ?? (request.discovery.automatic ? "automation" : undefined),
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

  if (reconcileOnly) return;
  if (automatic && run.brief.curator) {
    if (
      prior?.decision === "pass" || run.brief.settings.acquisition !== "automatic" ||
      run.queuedBy !== "schedule" || !pick.eligible || pick.local ||
      Date.parse(run.deadline) < Date.now()
    ) return;
  } else if (automatic) {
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
    if (!current.eligible) {
      if (automatic) return;
      throw Error("Catalog evidence changed; run the brief again");
    }
    const matching = (await all(ctx)).filter((r) =>
      r.intent.media.mediaKind === "movie" && sameMovie(current, r.intent.media)
    )
      .sort((a, b) => a.acceptedAt.localeCompare(b.acceptedAt) || a.id.localeCompare(b.id));
    if (
      matching.some((r) => contradicts(current, r.intent.media)) ||
      new Set(matching.map((r) => movieCatalogId(r.intent.media))).size > 1
    ) {
      if (automatic) return;
      throw Error("Existing request has conflicting movie evidence");
    }
    // All intake for this installation holds the same requests lock here.
    // Reuse the existing target, even when ingestion has not reached the catalog yet.
    if (matching.length) {
      const existing = matching[0];
      return Decision.parse({
        actor,
        brief: run.brief.id,
        run: run.id,
        pick: pick.id,
        revision: (prior?.revision ?? 0) + 1,
        decision: "get",
        requestId: existing.id,
        subject: "m-" + movieCatalogId(existing.intent.media),
        shared: true,
        changedAt: new Date().toISOString(),
      });
    }
    const resolutionId = libraryItemId(run.brief.id, "pick:" + pick.id);
    const media = CandidateSchema.parse(
      {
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
    const curated = automatic && !!run.brief.curator;
    if (
      curated &&
      (!media.tmdbId ||
        !await authorizePick(
          ctx,
          run,
          "m-" + media.tmdbId,
          requestKey,
          libraryItemId(run.id, "admission/" + pick.id),
          new Date(),
        ))
    ) return;
    await acceptResolved({
      localId: media.localId,
      tmdbId: media.localId ? undefined : media.tmdbId,
      selection: { scope: "movie" },
      resolutionId,
      idempotencyKey,
      category: "tv",
      text,
      discovery: {
        actor,
        brief: run.brief.id,
        run: run.id,
        revision: run.brief.revision,
        pick: pick.id,
        automatic,
      },
    }, ctx);
    if (curated) await confirmPick(ctx, requestKey);
    accepted = requestKey;
    subject = "m-" + movieCatalogId(media);
    await acceptedTurn(ctx, "operator", key, accepted, text);
  }
  const decision = Decision.parse({
    actor,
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
async function automaticPicks(ctx: Context, run: z.infer<typeof BriefRun>, reconcileOnly: boolean) {
  const handles = [];
  if (run.brief.settings.acquisition !== "automatic" || run.automaticDone) return [];
  for (const pick of run.picks.filter((p) => p.eligible && !p.local)) {
    const decision = await decideBrief(
      ctx,
      {
        run: run.id,
        pick: pick.id,
        decision: "get",
        revision: 0,
      },
      "automation",
      reconcileOnly,
    );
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
  return handles;
}
const OwnerChoice = DecideMessage.extend({ actor: Owner });
const RetryChoice = RetryMessage.extend({ actor: Owner });
const InternalChoice = DecideMessage.extend({
  actor: z.enum(["operator", "board", "terminal", "terminal-owner"]),
});
async function decideMessage(ctx: Context, command: z.infer<typeof InternalChoice>) {
  const { actor, id, slot, key, revision, choice } = InternalChoice.parse(command);
  const m = await readMessage(ctx, id);
  const part = m.plan?.[slot];
  if (!part || part.revision !== revision) {
    throw Error("Proposal changed. Open the conversation again");
  }
  const fingerprint = digest([actor, id, slot, revision, choice]);
  if (part.command && (part.command !== key || part.fingerprint !== fingerprint)) {
    throw Error("Decision already reserved. Check the saved outcome");
  }
  if (part.result) return await saveMessage(ctx, m);
  if (choice.kind !== "cancel" && choice.kind !== "open" && part.proposal.kind !== choice.kind) {
    throw Error("Choice does not match this proposal");
  }
  if (choice.kind === "open" && !["manage", "brief-control"].includes(part.proposal.kind)) {
    throw Error("Open the matching editor");
  }
  if (choice.kind === "brief") {
    if (actor === "terminal") throw Error("Episode only");
    const preview = previewBrief(choice.settings);
    if (preview.warning) throw Error(preview.warning);
  }
  // Reserve only after checking the identity and competing demand under the
  // requests lock. A rejected candidate must leave the editor usable.
  const reserve = async () => {
    if (part.command) return;
    Object.assign(part, { command: key, fingerprint, actor, choice });
    await saveMessage(ctx, m);
  };
  const stable = "slot/" + id + "/" + slot;
  if (choice.kind === "brief") {
    if (actor === "terminal") throw Error("Episode only");
    const brief = libraryItemId("owner-brief", stable);
    const existing = await ctx.readResource("brief-" + brief);
    if (part.command && existing && Brief.parse(existing).revision > 1) {
      // Another tab edited or paused the saved brief before the message was
      // linked. Reconcile the first revision without queuing obsolete work.
      const original = Brief.parse(await ctx.readResource("brief-" + brief + "-r1"));
      if (
        original.id !== brief || original.revision !== 1 ||
        JSON.stringify(original.settings) !== JSON.stringify(choice.settings)
      ) {
        throw Error("Saved brief evidence changed. Check the original instruction");
      }
    } else {
      await reserve();
      await persistBrief(ctx, { actor, id: brief, revision: 0, settings: choice.settings });
    }
    part.brief = brief;
    part.result = "scheduled";
  } else if (choice.kind === "title") {
    if (choice.proposal.defer || choice.proposal.selection.downloadAgain) {
      throw Error("Use the dedicated copy controls");
    }
    const idempotencyKey = messageKey(messageId(actor, stable));
    await acceptResolved({ ...choice.proposal, idempotencyKey, text: m.input.text }, ctx, reserve);
    part.requestId = requestId(idempotencyKey);
    await acceptedTurn(ctx, actor, stable, part.requestId, m.input.text);
    part.result = "accepted";
  } else {
    await reserve();
    part.result = choice.kind === "cancel" ? "cancelled" : "opened";
  }
  part.decidedAt = new Date().toISOString();
  m.retryAt = undefined;
  m.retryHold = undefined;
  if (m.plan!.every((step) => step.result)) {
    m.reply = { kind: "answer", text: "All choices recorded. See each outcome below." };
  }
  return await saveMessage(ctx, m);
}
async function exactAuthority(ctx: Context, m: Message, proposal: z.infer<typeof Proposal>) {
  const resolution = ResolutionSchema.parse(
    await ctx.readResource("resolution-" + proposal.resolutionId),
  );
  const candidate = resolution.candidates.find((c) =>
    proposal.localId ? c.localId === proposal.localId : c.tmdbId === proposal.tmdbId
  );
  if (!candidate) throw Error("Candidate no longer present");
  // A clarification can be a button label supplied by a curator. Only the
  // owner decision writer can accept an acquisition from such a reply.
  const allowed = !m.input.parent && proposal.category === "tv" && !proposal.defer &&
    authorized(m.actor, m.input.text, resolution, proposal.selection);
  return { allowed, candidate };
}
/** Record owner requests, decisions and replies against the selected library subjects. */
export const model = {
  type: "@funsaized/hoardarr/requests",
  version: "2026.12.22.1",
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
  }, {
    toVersion: "2026.12.11.1",
    description: "Keep inbox history and add owner proposal outcomes",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.12.1",
    description: "Retain owner instructions and require exact receipt evidence on acknowledgement",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.22.1",
    description: "Retain owner requests, replies and approvals when adding scoped commands",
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
    copyReading: resource(CopyReading, "Last explicit check of one local receipt", "30d"),
    arrivalMark: resource(
      z.object({ id: z.string().max(160) }),
      "Exact receipt the owner opened or acknowledged",
    ),
    arrivalReading: resource(ArrivalReading, "Owner acknowledgment of verified delivery records"),
    artworkChoice: resource(
      ArtworkSelection,
      "Owner-selected artwork for an exact catalog subject",
    ),
    displayLabel: resource(Label, "Owner display name for a stable catalog subject"),
    identitySuggestion: resource(
      z.object({ actor: Actor, verdict: Verdict }),
      "Adapter verdict bound to saved evidence",
    ),
    reservation: resource(Ledger, "Serialized acquisition and volume commitments"),
    releaseChoice: resource(Choice, "Owner release decision for one acquisition"),
    terminalChoice: resource(z.object({ key: z.uuid() }), "Single-use library review claim"),
    ownerComparison: resource(
      Observation,
      "An owner comparison without acquisition authority",
      "1d",
    ),
    ownerTaste: resource(Taste, "Revision-bound private preferences for suggestion briefs"),
    ownerCommand: resource(OwnerRecord, "Authenticated owner command and its durable outcome"),
    terminalCommand: resource(Journal, "Terminal intake, reviewed identity and durable outcome"),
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
    curatorMeter: {
      description: "Reserve or settle offline model cost evidence without contacting a provider",
      arguments: Meter,
      execute: (a: z.infer<typeof Meter>, ctx: Context) => writable(ctx, () => meter(ctx, a)),
    },
    reserveMedia: {
      description: "Reserve staging and publication bytes under media ownership",
      arguments: Reserve,
      execute: reserveMedia,
    },
    observeOwner: {
      description: "Compare existing evidence or one protected search without selecting",
      arguments: Edition,
      execute: (input: Edition, ctx: Context) =>
        writable(ctx, (idle) => observeOwner(ctx, input, idle)),
    },
    pinOwner: {
      description: "Recheck a named choice on qualified disposable storage",
      arguments: Pin,
      execute: (input: Pin, ctx: Context) => writable(ctx, (idle) => pinOwner(ctx, input, idle)),
    },
    changeTaste: {
      description: "Change a local preference without changing grants or requests",
      arguments: PreferenceChange.strip(),
      execute: (input: PreferenceChange, ctx: Context) =>
        writable(ctx, async () => {
          const prior = await ctx.readResource("owner-taste");
          const vote = input.action === "+" || input.action === "-";
          const films = vote
            ? (await ctx.readModelData(ctx.globalArgs.movies, "movie")).map((r) => r.attributes)
            : [];
          const picks = vote
            ? (await ctx.readModelData("requests", "briefRun")).map((r) =>
              BriefRun.parse(r.attributes)
            )
              .filter((r) => r.state === "complete").sort((a, b) =>
                b.createdAt.localeCompare(a.createdAt)
              ).flatMap((r) => r.picks)
            : [];
          const next = preferenceChange(prior, input, films, picks, new Date().toISOString());
          return { dataHandles: [await ctx.writeResource("ownerTaste", "owner-taste", next)] };
        }),
    },
    acceptOwner: {
      description:
        "Record a reviewed title, message or receipt acknowledgement and its durable key",
      arguments: OwnerIntake,
      execute: (input: z.infer<typeof OwnerIntake>, ctx: Context) =>
        writable(ctx, () => ownerIntake(ctx, input)),
    },
    recordOwner: {
      description: "Reserve or finish an installed owner command under the intake lock",
      arguments: RecordOwner.extend({ withdraw: z.boolean().optional() }).strip(),
      execute: ({ withdraw, ...input }: RecordOwner & { withdraw?: boolean }, ctx: Context) =>
        writable(ctx, async () => {
          const name = ownerRecordName(input.key);
          const prior = await ctx.readResource(name);
          // A disconnected sender may still reach this lock. Fence its key
          // only if nobody has started work. Never undo an existing reservation.
          if (withdraw && prior) return { dataHandles: [] };
          const now = new Date().toISOString();
          let next = ownerTransition(input, prior, now);
          if (withdraw && next) {
            next = ownerTransition(
              {
                ...input,
                outcome: {
                  state: "rejected",
                  result: { error: "Withdrawn before intake" },
                },
              },
              next,
              now,
            );
          }
          return { dataHandles: next ? [await ctx.writeResource("ownerCommand", name, next)] : [] };
        }),
    },
    terminalIntake: {
      description: "Record or reconcile one reviewed offline owner command",
      arguments: z.object({ command: Intake }),
      execute: ({ command }: { command: Intake }, ctx: Context) =>
        command.op === "release.review" || command.op === "release.apply"
          ? writable(ctx, (idle) => huntCommand(ctx, command, idle))
          : command.op === "library.review" || command.op === "library.apply"
          ? terminalLibrary(ctx, command)
          : command.op === "curator.compose" || command.op === "curator.review" ||
              command.op === "curator.apply"
          ? writable(
            ctx,
            (idle) =>
              curate(ctx, command, idle, async (key, resolutionId, text, id) => {
                const idempotencyKey = messageKey(messageId("terminal", key));
                if (requestId(idempotencyKey) !== id) throw Error("Different child request");
                await acceptResolved({
                  idempotencyKey,
                  text,
                  resolutionId,
                  selection: { scope: "movie" },
                  tmdbId: 4002,
                  category: "tv",
                }, ctx);
                await acceptedTurn(ctx, "terminal", key, id, text, "m-4002");
              }, async (brief, key) => {
                await queueBrief(ctx, brief, "manual-" + key, "operator");
              }),
          )
          : writable(ctx, () => terminalIntake(ctx, Intake.parse(command))),
    },
    saveBrief: {
      description: "Create or revise one owner brief and queue its first occurrence.",
      arguments: SaveInstruction,
      execute: (args: z.infer<typeof SaveInstruction>, ctx: Context) =>
        writable(ctx, async () => {
          return await persistBrief(ctx, args);
        }),
    },
    pauseBrief: {
      description: "Pause scheduling and future automatic acquisitions for a brief.",
      arguments: ControlInstruction,
      execute: (args: z.infer<typeof ControlInstruction>, ctx: Context) =>
        writable(ctx, () => editBrief(ctx, args, true)),
    },
    resumeBrief: {
      description: "Resume scheduling for a brief.",
      arguments: ControlInstruction,
      execute: (args: z.infer<typeof ControlInstruction>, ctx: Context) =>
        writable(ctx, () => editBrief(ctx, args, false)),
    },
    runBrief: {
      description: "Queue an occurrence without waiting for evidence.",
      arguments: ControlInstruction,
      execute: (args: z.infer<typeof ControlInstruction>, ctx: Context) =>
        writable(ctx, async () => {
          const brief = Brief.parse(await ctx.readResource("brief-" + args.id));
          await checkBriefKey(ctx, args);
          if (args.actor === "terminal-owner" && brief.settings.acquisition !== "suggestions") {
            throw Error("Review the existing authority before running");
          }
          const occurrence = "manual-" + args.key;
          const existing = await ctx.readResource("brief-run-" + digest([brief.id, occurrence]));
          if (existing) {
            const prior = BriefRun.parse(existing);
            if (prior.brief.revision !== args.revision) {
              throw Error("Command key conflicts with a previous revision");
            }
            return { outputs: { run: prior.id }, dataHandles: [] };
          }
          if (brief.revision !== args.revision || brief.paused) {
            throw Error("Brief changed or paused");
          }
          return {
            outputs: { run: (await queueBrief(ctx, brief, occurrence, args.actor)).id },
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
            if (date && !brief.paused) await queueBrief(ctx, brief, "friday-" + date, "schedule");
          }
          if (ctx.globalArgs.curator) {
            const desk = (await ledger(ctx)).desk;
            for (const g of desk?.rules ?? []) {
              if (
                !desk || g.status === "paused" || g.status === "revoked" ||
                !await bound(ctx.repoDir, g)
              ) continue;
              const slot = occurrence(g, now);
              if (slot) await queueBrief(ctx, scheduled(g, desk.taste, now), slot, "schedule");
            }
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
            // Never grant new demand after the deadline. A request accepted
            // before interruption still needs its dispatch turn and decision.
            if (run.state === "complete") await automaticPicks(ctx, run, true);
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
            const previous = (await ctx.readModelData("requests", "briefRun"))
              .filter((r) =>
                r.attributes.state === "complete" &&
                (r.attributes.brief as Record<string, unknown>)?.id === run.brief.id
              )
              .map((r) => BriefRun.parse(r.attributes)).sort((a, b) =>
                a.createdAt.localeCompare(b.createdAt)
              )
              .flatMap((r) => r.picks);
            let picks = rank(
              observations.sightings,
              movies,
              run.brief.settings,
              new Date().toISOString().slice(0, 10),
              previous,
            );
            if (run.brief.useTaste) {
              const taste = Taste.parse(await ctx.readResource("owner-taste") ?? {});
              if (
                run.brief.settings.acquisition !== "suggestions" ||
                run.tasteRevision !== taste.revision
              ) {
                return {
                  dataHandles: [
                    await ctx.writeResource("briefRun", name, {
                      ...run,
                      state: "failed",
                      finishedAt: new Date().toISOString(),
                      note: "Taste changed. Preview a new edition.",
                    }),
                  ],
                };
              }
              picks = ranked(picks, taste).map(({ pick, score }) =>
                score
                  ? {
                    ...pick,
                    matched: [
                      ...pick.matched,
                      "Taste revision " + score.revision + " · " + score.total + " points",
                      ...score.matched.map((genre) => "Preference · " + genre),
                      ...score.seeds.map((s) =>
                        s.target + " · " + s.points + " · " + s.shared.join(", ")
                      ),
                    ],
                  }
                  : pick
              );
            }
            if (run.brief.curator) {
              const desk = (await ledger(ctx)).desk,
                g = desk?.rules.find((g) => g.rule === run.brief.id);
              if (
                !ctx.globalArgs.curator || !g || !desk || g.revision !== run.brief.revision ||
                g.status === "paused" || g.status === "revoked" || !await bound(ctx.repoDir, g) ||
                g.useTaste && run.brief.curator.tasteRevision !== desk.taste.revision
              ) {
                return {
                  dataHandles: [
                    await ctx.writeResource("briefRun", name, {
                      ...run,
                      state: "failed",
                      finishedAt: new Date().toISOString(),
                      note: "Rule or taste changed. Review again.",
                    }),
                  ],
                };
              }
              if (g.useTaste) picks = ranked(picks, desk.taste).map((x) => x.pick);
            }
            const passed = new Set(
              (await ctx.readModelData("requests", "briefDecision")).map((d) =>
                Decision.parse(d.attributes)
              ).filter((d) => d.brief === run.brief.id && d.decision === "pass").map((d) => d.pick),
            );
            const demand = (await all(ctx)).map((r) => r.intent.media).filter((m) =>
              m.mediaKind === "movie"
            );
            const claimed = picks.filter((p) => demand.some((m) => sameMovie(p, m)));
            const permitted = picks.filter((p) =>
              p.eligible && !p.local && !passed.has(p.id) && !claimed.includes(p)
            ).slice(
              0,
              run.brief.settings.limit,
            )
              .map((p) => p.id);
            run = BriefRun.parse({
              ...run,
              state: "complete",
              finishedAt: new Date().toISOString(),
              note: observations.note ?? (!observations.sightings.length
                ? "No regional sources supplied matching evidence."
                : !permitted.length
                ? "No new eligible picks. Review existing requests, local files, passed titles and missing evidence."
                : undefined),
              picks: picks.filter((p) =>
                !passed.has(p.id) &&
                (!p.eligible || p.local || claimed.includes(p) || permitted.includes(p.id))
              ),
            });
            await ctx.writeResource("briefRun", name, run);
          }
          const handles = await automaticPicks(ctx, run, false);
          if (
            run.brief.curator && run.brief.settings.acquisition === "automatic" &&
            !run.automaticDone && !handles.length && run.picks.some((p) => p.eligible && !p.local)
          ) {
            run.note =
              "Suggestions only · check current permission, weekly limits and storage before retrying.";
          }
          if (!run.automaticDone) {
            await ctx.writeResource("briefRun", name, { ...run, automaticDone: true });
          }
          return { dataHandles: handles };
        }),
    },
    decideBrief: {
      description: "Save, pass, undo, acknowledge, or acquire an exact published pick.",
      arguments: ReviewPick,
      execute: (args: z.infer<typeof ReviewPick>, ctx: Context) =>
        writable(ctx, async () => {
          const decision = (await decideBrief(ctx, args, args.actor))!;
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
          return await markArrivals(ctx, args);
        }),
    },
    changeArtwork: {
      description: "Pin a poster or still to a stable catalog subject.",
      arguments: ArtworkEdit.partial({ source: true, attribution: true }).extend({
        reset: z.literal(true).optional(),
      }).strip(),
      execute: (raw: unknown, ctx: Context) =>
        writable(ctx, async () => {
          const args = ArtworkUpdate.parse(raw);
          const rows = await collectionRows(ctx, args);
          if (!rows.length) throw Error("Unknown catalog subject");
          const { revision, ...choice } = args;
          const key = "artwork-choice-" + args.subject;
          const prior = await ctx.readResource(key);
          const current = prior ? artworkRevision(prior) : null;
          if (current === artworkRevision(choice) && !("reset" in choice)) {
            return { dataHandles: [] };
          }
          if (current !== (revision ?? null)) {
            throw Error("Artwork changed. Review the current title");
          }
          return { dataHandles: [await ctx.writeResource("artworkChoice", key, choice)] };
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
          if (current === args.name) return { dataHandles: [] };
          if (current !== args.previous) {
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
    inspectCopy: {
      description: "Check a local manifest and volume without changing demand.",
      arguments: CheckCopy.strip(),
      execute: (args: z.infer<typeof CheckCopy>, ctx: Context) =>
        writable(ctx, async () => {
          const rows = await collectionRows(ctx, args);
          const reading = await inspectDelivery(
            ctx,
            ctx.globalArgs.libraryRoot,
            rows.length === 1 ? rows[0] : undefined,
            args,
          );
          if (ctx.globalArgs.storage) await assertStorage(ctx.globalArgs.storage);
          return {
            dataHandles: [
              await ctx.writeResource("copyReading", "copy-reading-" + args.subject, reading),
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
          const rows = existing ? [] : await collectionRows(ctx, args.selection);
          if (args.absence && !existing) {
            const { subject } = args.selection;
            const reading = CopyReading.parse(await ctx.readResource("copy-reading-" + subject));
            const age = Date.now() - Date.parse(reading.checkedAt);
            if (
              rows.length !== 1 || age < 0 || age > 15 * 60000 || reading.state !== "absent" ||
              reading.verifiedAt !== args.absence.verifiedAt ||
              reading.revision !== args.absence.revision
            ) throw Error("File evidence changed. Check this copy again");
            const current = await inspectDelivery(ctx, ctx.globalArgs.libraryRoot, rows[0], {
              subject,
              verifiedAt: reading.verifiedAt,
            });
            if (current.state !== "absent" || current.revision !== reading.revision) {
              throw Error("File evidence changed. Check this copy again");
            }
          }
          const request = existing ? RequestSchema.parse(existing) : copyRequest(
            args.selection,
            rows,
            id,
            args.key,
            new Date().toISOString(),
            args.absence,
          );
          if (
            request.copySelection?.subject !== args.selection.subject ||
            request.copySelection.season !== args.selection.season ||
            JSON.stringify(request.copySelection.absence) !== JSON.stringify(args.absence)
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
    decideMessage: {
      description: "Apply one revision-bound owner choice and preserve independent outcomes.",
      arguments: OwnerChoice.strip(),
      execute: (args: z.infer<typeof OwnerChoice>, ctx: Context) =>
        writable(ctx, () => decideMessage(ctx, args)),
    },
    putMessage: {
      description: "Save an owner message before acknowledging it",
      arguments: z.object({
        actor: Actor,
        input: MessageInput,
        region: z.string().regex(/^[A-Z]{2}$/).optional(),
      }),
      execute: (
        args: { actor: string; region?: string; input: z.infer<typeof MessageInput> },
        ctx: Context,
      ) =>
        writable(
          ctx,
          () =>
            putMessage(
              ctx,
              args.actor,
              args.input,
              Owner.safeParse(args.actor).success
                ? drafts(args.input.text, args.region ?? "US", args.input.timezone ?? "UTC")
                : [],
            ),
        ),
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
      arguments: z.object({
        actor: Actor,
        id: MessageId,
        token: z.uuid(),
        reply: Reply,
        slots: Slot.array().min(1).max(8).optional(),
      }),
      execute: (
        args: {
          actor: string;
          id: string;
          token: string;
          reply: z.infer<typeof Reply>;
          slots?: Slot[];
        },
        ctx: Context,
      ) =>
        writable(ctx, async () => {
          const m = await readMessage(ctx, args.id);
          let slots = args.slots;
          if (args.reply.kind === "request" && slots?.length) {
            throw Error("A request cannot include additional proposals");
          }
          if (slots?.length && !["pi", "dispatcher"].includes(args.actor)) {
            if (
              args.reply.kind !== "question" || args.reply.choices.length ||
              args.reply.options?.length
            ) throw Error("Use a question with empty choices for drafts");
            slots = CuratorDraft.array().min(1).max(8).parse(slots);
          }
          if (args.reply.kind === "request" && !m.reply) {
            const { allowed, candidate } = await exactAuthority(ctx, m, args.reply.proposal);
            if (!allowed) {
              slots = [{
                kind: "title",
                title: candidate.title,
                year: candidate.year ?? undefined,
                mediaKind: candidate.mediaKind,
                selection: args.reply.proposal.selection,
              }];
            }
          }
          return await replyMessage(ctx, args.actor, args.id, args.token, args.reply, slots);
        }),
    },
    acceptMessage: {
      description: "Accept the saved candidate and link its durable request to the inbox message",
      arguments: z.object({ id: MessageId }),
      execute: (args: { id: string }, ctx: Context) =>
        writable(ctx, async () => {
          const m = await readMessage(ctx, args.id);
          if (m.reply?.kind !== "request") throw Error("No acquisition proposal");
          if (m.requestId) return await saveMessage(ctx, m);
          const { allowed, candidate } = await exactAuthority(ctx, m, m.reply.proposal);
          if (!allowed) {
            return await saveMessage(
              ctx,
              withPlan(m, [{
                kind: "title",
                title: candidate.title,
                year: candidate.year ?? undefined,
                mediaKind: candidate.mediaKind,
                selection: m.reply.proposal.selection,
              }]),
            );
          }
          const { defer, ...proposal } = m.reply.proposal;
          const idempotencyKey = messageKey(m.id);
          await acceptResolved({ ...proposal, idempotencyKey, text: m.input.text }, ctx);
          return await saveMessage(ctx, {
            ...m,
            requestId: requestId(idempotencyKey),
            retryAt: undefined,
            retryHold: undefined,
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
    resolveFinale: {
      description:
        "Set the final episode once for an open season without changing accepted membership",
      arguments: SetFinale,
      execute: (args: z.infer<typeof SetFinale>, ctx: Context) =>
        writable(ctx, async () => {
          const r = RequestSchema.parse(await ctx.readResource("request-" + args.id));
          const { episode, actor, key, revision } = args;
          if (r.finale) {
            const old = r.finale;
            if (
              old.key === key && old.actor === actor && old.episode === episode &&
              old.revision === revision
            ) return { dataHandles: [] };
            throw Error("Finale changed. Read the request again");
          }
          if (
            !follows(r) || r.intent.selection.scope !== "through-finale" ||
            r.intent.selection.finalEpisode ||
            revision !== membershipRevision(r)
          ) throw Error("Follow changed. Read the request again");
          if ((await all(ctx)).some((v) => v.finale?.key === key)) {
            throw Error("Finale key already used for a different request");
          }
          const at = new Date().toISOString();
          if (at <= revision) throw Error("Follow revision needs a newer clock reading");
          const complete = coversFinale(r.targets, episode);
          return {
            dataHandles: [
              await ctx.writeResource("request", "request-" + r.id, {
                ...r,
                finale: { episode, actor, key, revision, at },
                ...(complete ? { endedAt: at, nextResolutionAt: null, error: null } : {}),
              }),
            ],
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
            args.revision !== membershipRevision(r)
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
    retryMessage: {
      description: "Reopen one held inbox turn, retaining its choices and all accepted work.",
      arguments: RetryChoice.strip(),
      execute: (args: z.infer<typeof RetryChoice>, ctx: Context) =>
        writable(ctx, async () => {
          const m = await readMessage(ctx, args.id);
          if (m.resumed?.key === args.key) {
            if (
              m.resumed.revision !== args.revision || m.resumed.actor !== args.actor
            ) throw Error("Retry key conflict");
            return await saveMessage(ctx, m);
          }
          if (!m.retryHold || args.revision !== m.retryHold || m.requestId) {
            throw Error("Message revision changed");
          }
          return await saveMessage(ctx, {
            ...m,
            retryHold: undefined,
            retries: 0,
            retryAt: undefined,
            resumed: args,
          });
        }),
    },
    delayMessage: {
      description: "Keep a failed intake step eligible for a later retry",
      arguments: z.object({
        id: MessageId,
        token: z.uuid().optional(),
        inferenceFailed: z.literal(true).optional(),
      }),
      execute: (args: { id: string; token?: string; inferenceFailed?: true }, ctx: Context) =>
        writable(ctx, async () => {
          const m = await readMessage(ctx, args.id);
          if (m.requestId || (args.token && (m.reply || m.claim?.token !== args.token))) {
            return { dataHandles: [] };
          }
          if (m.retryHold || m.retryAt && Date.parse(m.retryAt) > Date.now()) {
            return { dataHandles: [] };
          }
          const retries = (m.retries ?? 0) + 1;
          // Exponential backoff, then one check daily. Cover a week offline
          // before requiring an explicit retry. Each attempt has its own claim.
          const hold = args.inferenceFailed === true || retries >= maxTurnFailures;
          return await saveMessage(ctx, {
            ...m,
            claim: args.token ? null : m.claim,
            retries,
            retryHold: hold ? new Date().toISOString() : undefined,
            retryAt: hold ? undefined : new Date(
              Date.now() + Math.min(1440, 2 ** (retries - 1)) * 60000,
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
          const attempts = (m.dispatchAttempts ?? 0) + Number(args.to === "started");
          const deferred = args.to === "pending" && attempts >= maxImmediateAttempts;
          return await saveMessage(ctx, {
            ...m,
            dispatchAttempts: attempts,
            dispatch: deferred ? "deferred" : args.to,
            dispatchAt: new Date().toISOString(),
            dispatchReason: deferred
              ? "Immediate attempts paused. Accepted work remains eligible on the next admitted media run."
              : args.reason,
            nextAttempt: !deferred && args.to === "pending"
              ? new Date(Date.now() + Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60000)
                .toISOString()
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
          const name = "resolution-" + args.resolutionId;
          const previous = await ctx.readResource(name);
          if (previous) {
            const saved = ResolutionSchema.parse(previous);
            if (
              JSON.stringify(ResolveArgs.parse(saved)) !== JSON.stringify(ResolveArgs.parse(args))
            ) {
              throw Error("Resolution key already used with different evidence");
            }
            return await writable(ctx, async () => ({
              dataHandles: [await ctx.writeResource("resolution", name, saved)],
            }));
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
            if (
              JSON.stringify(ResolveArgs.parse(resolution)) !==
                JSON.stringify(ResolveArgs.parse(args))
            ) {
              throw Error("Provider resolution does not match the lookup");
            }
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
      arguments: Submit.omit({ discovery: true }),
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
          .map((r) => ({
            id: r.id,
            fingerprint: r.fingerprint,
            acceptedAt: r.acceptedAt,
            intent: { ...r.intent, selection: currentSelection(r) },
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
            const targets = [...merged.values()];
            const complete = coversFinale(targets, currentSelection(request).finalEpisode);
            const continues = follows(request) && !complete;
            // A lookup started before the owner narrowed this season can still
            // supply valid targets. Date the change after the reviewed boundary
            // so an older stop cannot apply to the new membership.
            const expandedAt = request.finale && result.checkedAt <= request.finale.at
              ? new Date().toISOString()
              : result.checkedAt;
            if (request.finale && expandedAt <= request.finale.at) continue;
            request = {
              ...request,
              targets,
              ingestedAt: null,
              ...(complete ? { endedAt: expandedAt } : {}),
              expandedAt,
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
            const { subject, absence } = request.copySelection;
            if (absence) {
              const [row] = await collectionRows(ctx, { subject });
              const previous = (row?.previousDeliveries as Record<string, unknown>[] | undefined)
                ?.some((d) => d.transferredAt === absence.verifiedAt && d.missingAt);
              if (!previous) {
                const check = await inspectDelivery(ctx, ctx.globalArgs.libraryRoot, row, {
                  subject,
                  verifiedAt: absence.verifiedAt,
                });
                if (check.state !== "absent" || check.revision !== absence.revision) {
                  await ctx.writeResource("request", "request-" + request.id, {
                    ...request,
                    error: "File evidence changed. Check this copy again.",
                    ingestedAt: new Date().toISOString(),
                  });
                  continue;
                }
                await invoke(
                  ctx,
                  subject.startsWith("m-") ? ctx.globalArgs.movies : ctx.globalArgs.episodes,
                  "reacquireMissing",
                  { owner: args.owner, requestId: request.id, root: ctx.globalArgs.libraryRoot },
                );
              }
            }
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

// Serialized by the requests behavior and the normal intake guards. The immutable
// command is written before either the slot or its deterministic child request.
async function terminalIntake(ctx: Context, c: Intake) {
  if (
    ctx.globalArgs.storage || ctx.globalArgs.libraryRoot !== ctx.repoDir + "/payload/library" ||
    !await bound(ctx.repoDir, c)
  ) throw Error("Wrong fixture");
  const name = commandName(c.key), hash = commandDigest(c);
  const raw = await ctx.readResource(name);
  const prior = raw ? Journal.parse(raw) : undefined;
  if (prior && (prior.digest !== hash || commandDigest(prior.command) !== hash)) {
    throw Error("Command conflict");
  }
  const base = prior ??
    { actor: "terminal" as const, command: c, digest: hash, at: new Date().toISOString() };
  const save = async (fields: Partial<Journal>) => ({
    dataHandles: [
      await ctx.writeResource("terminalCommand", name, Journal.parse({ ...base, ...fields })),
    ],
  });
  if (prior && prior.state !== "reserved") return await save(prior);
  const reject = (reason: Journal["reason"]) => save({ state: "rejected", reason });
  const actor = "terminal";
  if (c.op !== "episode.get" && c.op !== "episode.review") throw Error("Expected episode");
  const resolutionId = c.op === "episode.review" ? c.key : c.input.resolutionId;
  const resolution = ResolutionSchema.parse(await ctx.readResource("resolution-" + resolutionId));
  const intent = named(episodeText)!;
  if (
    resolution.resolutionId !== resolutionId || resolution.query !== intent.title ||
    resolution.mediaKind !== "tv" || resolution.tmdbId || resolution.year || resolution.local ||
    resolution.imdbId
  ) return await reject("changed");
  const candidates = resolution.candidates.map(({ title, year, tmdbId, mediaKind }) => {
    if (mediaKind !== "tv") throw Error("Wrong kind");
    return Candidate.parse({ title, year, tmdbId });
  });
  if (!candidates.length || new Set(candidates.map((x) => x.tmdbId)).size !== candidates.length) {
    return await reject("changed");
  }
  const evidence = digest([resolution]);
  const target = messageId(actor, resolutionId);
  if (c.op === "episode.review") {
    if (!prior) await save({ state: "reserved" });
    await putMessage(ctx, actor, { key: c.key, text: episodeText }, [{ kind: "title", ...intent }]);
    const m = await readMessage(ctx, target);
    return await save({
      state: "review",
      review: {
        target,
        evidence,
        candidates,
        ifMatch: m.plan![0].revision,
        expires: new Date(Date.parse(resolution.checkedAt) + 120000).toISOString(),
      },
    });
  }
  const record = Journal.parse(await ctx.readResource(commandName(resolutionId)));
  const r = record.review;
  const m = await readMessage(ctx, target), part = m.plan?.[0];
  if (
    !r || record.state !== "review" || record.command.op !== "episode.review" ||
    record.command.key !== resolutionId ||
    !await bound(ctx.repoDir, record.command) || record.digest !== commandDigest(record.command) ||
    c.target !== target || r.target !== target || m.actor !== actor ||
    m.input.text !== episodeText ||
    !part || part.revision !== c.ifMatch || r.ifMatch !== c.ifMatch ||
    digest([target, 0, part.proposal]) !== c.ifMatch ||
    evidence !== r.evidence || evidence !== c.input.evidence ||
    !candidates.some((x) => digest([x]) === digest([c.input.candidate]))
  ) {
    if (prior) throw Error("Reserved evidence needs reconciliation");
    return await reject("changed");
  }
  if (part.command && part.command !== c.key) return await reject("chosen");
  if (!part.command && Date.now() >= Date.parse(r.expires)) return await reject("expired");
  if (!prior) await save({ state: "reserved" });
  const { selection, candidate } = c.input;
  await decideMessage(ctx, {
    actor,
    key: c.key,
    id: target,
    slot: 0,
    revision: c.ifMatch,
    choice: {
      kind: "title",
      proposal: { selection, resolutionId, tmdbId: candidate.tmdbId, category: "tv", defer: false },
    },
  });
  const result = (await readMessage(ctx, target)).plan![0];
  if (result.result !== "accepted" || !result.requestId) throw Error("Incomplete decision");
  return await save({ state: "accepted", requestId: result.requestId });
}

// The requests behavior serializes keys. Release the intake gate before calling
// another writer that must acquire the coordinator or its own admission guard.
async function terminalLibrary(
  ctx: Context,
  c: Extract<Intake, { op: "library.review" | "library.apply" }>,
) {
  if (
    ctx.globalArgs.storage || ctx.globalArgs.libraryRoot !== ctx.repoDir + "/payload/library" ||
    !await bound(ctx.repoDir, c)
  ) throw Error("Wrong fixture");
  const name = commandName(c.key), hash = commandDigest(c);
  const existing = await ctx.readResource(name);
  if (existing) {
    const prior = Journal.parse(existing);
    if (prior.digest !== hash || commandDigest(prior.command) !== hash) {
      throw Error("Command conflict");
    }
    // Never repeat an uncertain operation. Status and operator reconciliation
    // are still available when new intake has been disabled.
    return { dataHandles: [] };
  }
  const base = { actor: "terminal", command: c, digest: hash, at: new Date().toISOString() };
  const save = async (fields: Partial<Journal>) => ({
    dataHandles: [
      await ctx.writeResource("terminalCommand", name, Journal.parse({ ...base, ...fields })),
    ],
  });
  const reject = (reason: Journal["reason"]) =>
    writable(ctx, () => save({ state: "rejected", reason }));
  await writable(ctx, () => Promise.resolve());
  if (c.op === "library.review") {
    const { review, reading } = await libraryReview(ctx, c);
    return writable(ctx, async () => {
      if (reading) await ctx.writeResource("copyReading", "copy-reading-" + c.target, reading);
      return save({ state: "review", library: review });
    });
  }
  const prior = Journal.safeParse(await ctx.readResource(commandName(c.review)));
  if (
    !prior.success || prior.data.command.op !== "library.review" || prior.data.state !== "review" ||
    !prior.data.library ||
    prior.data.digest !== commandDigest(prior.data.command) ||
    prior.data.command.key !== c.review ||
    prior.data.command.target !== c.target || prior.data.library.ifMatch !== c.ifMatch ||
    !await bound(ctx.repoDir, prior.data.command)
  ) return reject("changed");
  const expiry = Date.parse(prior.data.library.expires);
  if (Date.now() >= expiry) return reject("expired");
  const { review, actions } = await libraryReview(ctx, prior.data.command);
  const action = actions[c.choice];
  if (
    !action || review.ifMatch !== c.ifMatch || !!c.exportConfirmed !== (action.kind === "remove")
  ) return reject("changed");
  const gate = await writable(ctx, async () => {
    if (Date.now() >= expiry) return save({ state: "rejected", reason: "expired" });
    const claim = "terminal-choice-" + c.review;
    if (await ctx.readResource(claim)) return save({ state: "rejected", reason: "chosen" });
    await save({ state: "reserved" });
    await ctx.writeResource("terminalChoice", claim, { key: c.key });
  });
  if (gate) return gate;
  const target = c.target;
  switch (action.kind) {
    case "restore": {
      return writable(ctx, async () => {
        const selection = { subject: target },
          key = "copies/" + c.key,
          id = requestId(messageKey(messageId("terminal", key)));
        const rows = await collectionRows(ctx, selection);
        if (
          rows.length !== 1 || rows[0].transferredAt !== action.at ||
          rows[0].sha256 !== action.sha ||
          rows[0].wrongDeliveryHash || await fixtureVolume(ctx.repoDir) !== action.volume ||
          await ctx.readResource("request-" + id)
        ) throw Error("Copy identity changed");
        if (action.absence) {
          const { verifiedAt, revision } = action.absence;
          const check = await inspectDelivery(ctx, ctx.globalArgs.libraryRoot, rows[0], {
            subject: target,
            verifiedAt,
          });
          if (check.state !== "absent" || check.revision !== revision) {
            throw Error("File evidence changed");
          }
        } else if (!rows[0].archivedAt) throw Error("Archive changed");
        const request = copyRequest(
          selection,
          rows,
          id,
          c.key,
          new Date().toISOString(),
          action.absence,
        );
        await ctx.writeResource("request", "request-" + id, request);
        await acceptedTurn(ctx, "terminal", key, id, request.text, target);
        return save({
          state: "accepted",
          requestId: id,
          outcome: "Copy requested · awaiting delivery",
        });
      });
    }
    case "pause":
    case "resume":
      await invoke(ctx, "pipeline", "resolveAttention", {
        target,
        action: action.kind,
        revision: action.hash,
        session: action.session,
      });
      return save({
        state: "accepted",
        outcome: action.kind === "pause" ? "Owner pause recorded" : "Admitted · check byte growth",
      });
    case "remove":
      await invoke(ctx, "archives", "submit", {
        owner: c.key,
        fixtureVolume: action.volume,
        approval: { exportConfirmed: true, files: action.files },
      });
      return save({
        state: "accepted",
        archiveId: c.key,
        outcome: "Removal queued · check archive status",
      });
    case "report":
      await invoke(ctx, "pipeline", "replaceMovieRelease", {
        requestId: action.requestId,
        hash: action.hash,
        delivery: action.delivery,
      });
      return save({
        state: "accepted",
        requestId: action.requestId,
        outcome: "Reported · still on disk · replacement waiting for removal",
      });
    case "series":
      await invoke(ctx, "tracked-tv", "confirmSeries", {
        review: target,
        id: action.id,
        revision: action.revision,
      });
      break;
    case "link":
    case "exclude":
      await invoke(ctx, "pipeline", "resolveAttention", {
        target,
        action: action.kind,
        candidate: action.candidate,
        match: action.match,
        revision: action.revision,
      });
      break;
  }
  return save({ state: "accepted", outcome: review.choices[c.choice] + " · decision recorded" });
}
