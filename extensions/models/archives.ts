/** Persist short archive intake and state transitions independently of library I/O. */
import { z } from "npm:zod@4.5.1";
import {
  Approval,
  ArchiveItem,
  archiveTotals,
  ownerVolume,
  previewArchive,
  SubmitArgs,
  VerifiedFile,
} from "./_lib/archive.ts";
import { ArchiveRequest, type Request } from "./_lib/archive_queue.ts";
import {
  assertAdmission,
  assertLease,
  leaseOperation,
  readLease,
  type Runtime,
  withOperatorGate,
} from "./_lib/runtime.ts";
import { assertNativeCommissioned } from "./_lib/guest.ts";
import { assertStorage, StorageSchema } from "./_lib/storage.ts";
const Globals = z.object({
  libraryRoot: z.string(),
  movies: z.string().default("movie-catalog"),
  episodes: z.string().default("episode-catalog"),
  files: z.string().default("media-files"),
  storage: StorageSchema.optional(),
});
type Context = Runtime & {
  globalArgs: z.infer<typeof Globals>;
  readResource(name: string): Promise<Record<string, unknown> | null>;
};
const Id = z.object({ id: z.uuid() });
// Swamp includes the model globals in method arguments. Keep only the confirmation fields.
const Confirm = Id.extend({ ownerReview: z.literal(true).optional() });
const Claim = Id.extend({ owner: z.uuid() });
const Finish = Claim.extend({ outcomes: z.array(ArchiveItem), checkpoint: z.boolean().optional() });
async function get(ctx: Context, id: string) {
  const record = await ctx.readResource("archive-request-" + id);
  if (!record) throw new Error("Unknown archive request: " + id);
  return ArchiveRequest.parse(record);
}
async function save(ctx: Context, request: Request) {
  return {
    dataHandles: [await ctx.writeResource("request", "archive-request-" + request.id, request)],
  };
}
async function writable<T>(ctx: Context, action: () => Promise<T>, requireIdle = false) {
  return await withOperatorGate(
    ctx.repoDir,
    false,
    () =>
      leaseOperation(ctx.repoDir, async (path) => {
        const storage = ctx.globalArgs.storage;
        if (storage) {
          await assertNativeCommissioned(ctx.repoDir, storage.installationId);
          await assertStorage(storage);
        }
        await assertAdmission(ctx.repoDir, !!storage);
        const owner = await readLease(path);
        if (requireIdle && owner) throw new Error("Archive approval requires an idle installation");
        if (owner?.kind && owner.kind !== "media") {
          throw new Error("Archive intake is closed during maintenance");
        }
        return await action();
      }),
  );
}
/** Queue archive requests and track approvals, claims and completion for each copy. */
export const model = {
  type: "@funsaized/hoardarr/archives",
  version: "2026.12.22.1",
  upgrades: [{
    toVersion: "2026.11.27.2",
    description: "Preserve installed settings and existing archive requests",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.30.2",
    description: "Support verified file approvals while retaining queued archive requests",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.30.3",
    description: "Preserve installed settings while adding saved archive previews",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.09.2",
    description: "Keep existing records and enable scoped library controls",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.11.1",
    description: "Preserve queued work and bind new owner previews to their confirmation surface",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.12.1",
    description: "Keep outstanding archive requests and their original confirmation scope",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.22.1",
    description: "Keep queued archives and require the same reviewed copy at completion",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }],
  globalArguments: Globals,
  resources: {
    request: {
      schema: ArchiveRequest,
      description: "Accepted file list and archive results",
      lifetime: "infinite",
      garbageCollection: 5,
    },
    verifiedSelection: {
      schema: z.object({
        ownerReview: z.literal(true).optional(),
        ownerVolume: z.string().optional(),
        files: z.array(VerifiedFile).min(1),
        expiresAt: z.iso.datetime(),
      }),
      description: "Exact deliveries awaiting operator confirmation",
      lifetime: "1d",
      garbageCollection: 1,
    },
    preview: {
      schema: z.object({
        dryRun: z.boolean(),
        previewId: z.uuid().optional(),
        files: z.array(VerifiedFile).optional(),
        items: z.array(ArchiveItem),
        fileCount: z.number(),
        bytes: z.number(),
        bytesRemoved: z.number(),
      }),
      description: "Archive preview with optional current content verification",
      lifetime: "1d",
      garbageCollection: 2,
    },
  },
  methods: {
    submit: {
      description: "Preview or accept an exact set of completed local deliveries.",
      arguments: SubmitArgs,
      execute: async (args: z.infer<typeof SubmitArgs>, ctx: Context) => {
        const id = args.owner;
        const selection = args.approval
          ? JSON.stringify({ ...args.approval, fixtureVolume: args.fixtureVolume })
          : JSON.stringify([
            args.all ?? null,
            [...new Set(args.movieIds)].sort((a, b) => a - b),
            [...new Set(args.showIds)].sort((a, b) => a - b),
          ]);
        if (!args.dryRun) {
          const previous = await ctx.readResource("archive-request-" + id);
          if (previous) {
            const request = ArchiveRequest.parse(previous);
            if (request.selection !== selection) {
              throw new Error(
                "Request ID already used for a different archive selection",
              );
            }
            return { dataHandles: [] };
          }
        }
        const volume = args.ownerReview ? await ownerVolume(ctx.globalArgs.libraryRoot) : undefined;
        const { items, targets, files } = await previewArchive(ctx, args);
        if (volume && await ownerVolume(ctx.globalArgs.libraryRoot) !== volume) {
          throw Error("Library volume changed during preview");
        }
        if (args.dryRun) {
          // The confirmation ID belongs to this snapshot even when a caller reuses --id.
          const previewId = args.verify && files.length && items.every((i) =>
              i.outcome === "would-archive"
            )
            ? crypto.randomUUID()
            : undefined;
          const handles = previewId
            ? [
              await ctx.writeResource("verifiedSelection", "archive-selection-" + previewId, {
                ...(args.ownerReview ? { ownerReview: true, ownerVolume: volume } : {}),
                files,
                expiresAt: new Date(Date.now() + 86400000).toISOString(),
              }),
            ]
            : [];
          return {
            dataHandles: [
              ...handles,
              await ctx.writeResource("preview", "archive-preview-" + id, {
                dryRun: true,
                ...(previewId ? { previewId } : {}),
                ...(args.verify ? { files } : {}),
                items,
                ...archiveTotals(items),
              }),
            ],
          };
        }
        return await writable(ctx, () =>
          save(ctx, {
            id,
            ...(args.approval ? { approved: true } : {}),
            acceptedAt: new Date().toISOString(),
            selection,
            items,
            targets: args.fixtureVolume && args.approval
              ? targets.map((t) => ({ ...t, fixtureVolume: args.fixtureVolume }))
              : targets,
            status: targets.length
              ? "queued"
              : items.some((i) => i.outcome === "needs-review")
              ? "needs-review"
              : "completed",
          }), !!args.approval);
      },
    },
    confirm: {
      arguments: Confirm,
      description: "Submit the verified preview whose exports the operator confirmed.",
      execute: async ({ id, ownerReview }: z.infer<typeof Confirm>, ctx: Context) => {
        const selection = (ownerReview ? "owner-preview:" : "preview:") + id;
        const existing = await ctx.readResource("archive-request-" + id);
        if (existing) {
          if (ArchiveRequest.parse(existing).selection !== selection) {
            throw new Error("Request ID collision");
          }
          return { dataHandles: [] };
        }
        const saved = await ctx.readResource("archive-selection-" + id);
        if (!saved || !(Date.parse(String(saved.expiresAt)) > Date.now())) {
          throw new Error("Verified preview missing or expired; preview the files again");
        }
        // A browser confirmation can only complete a selection shown by the owner controls.
        // Existing unmarked snapshots are still available to the operator until expiry.
        if (ownerReview && !saved.ownerReview) {
          throw Error("Preview authority changed. Review the selection in the library");
        }
        if (
          saved.ownerReview && saved.ownerVolume !== await ownerVolume(ctx.globalArgs.libraryRoot)
        ) {
          throw Error("Library volume changed or unconfirmed. Preview the files again");
        }
        const approval = Approval.parse({ exportConfirmed: true, files: saved.files });
        const { items, targets } = await previewArchive(
          ctx,
          SubmitArgs.parse({ owner: id, approval }),
        );
        return await writable(
          ctx,
          () =>
            save(ctx, {
              id,
              selection,
              approved: true,
              acceptedAt: new Date().toISOString(),
              status: "queued",
              items,
              targets: saved.ownerReview
                ? targets.map((t) => ({
                  ...t,
                  ownerVolume: z.string().parse(saved.ownerVolume),
                }))
                : targets,
            }),
          true,
        );
      },
    },
    cancel: {
      description: "Cancel a queued request before the worker claims it.",
      arguments: Id,
      execute: async ({ id }: z.infer<typeof Id>, ctx: Context) =>
        await writable(ctx, async () => {
          const request = await get(ctx, id);
          if (request.status === "cancelled") return { dataHandles: [] };
          if (request.status !== "queued") {
            throw new Error(
              "Only queued archives can be cancelled; current state: " + request.status,
            );
          }
          return await save(ctx, { ...request, status: "cancelled" });
        }),
    },
    claim: {
      description: "Claim one accepted request under the current library owner.",
      arguments: Claim,
      execute: async ({ id, owner }: z.infer<typeof Claim>, ctx: Context) => {
        await assertLease(ctx.repoDir, owner);
        const request = await get(ctx, id);
        if (!["running", "queued"].includes(request.status)) return { dataHandles: [] };
        return await save(ctx, { ...request, status: "running" });
      },
    },
    finish: {
      description: "Record the result of each accepted delivery.",
      arguments: Finish,
      execute: async (
        { id, owner, outcomes, checkpoint }: z.infer<typeof Finish>,
        ctx: Context,
      ) => {
        await assertLease(ctx.repoDir, owner);
        const request = await get(ctx, id);
        if (
          request.status !== "running" || (checkpoint
            ? outcomes.length !== 1 ||
              !request.targets.some((t) => t.key === outcomes[0].key)
            : request.targets.length !== outcomes.length ||
              !request.targets.every((t, i) => t.key === outcomes[i].key)) ||
          outcomes.some((i) =>
            !["archived", "already-archived", "needs-review"].includes(i.outcome)
          )
        ) throw new Error("Archive results differ from the accepted targets");
        const byKey = new Map(outcomes.map((item) => [item.key, item]));
        const items = request.items.map((i) => byKey.get(i.key) ?? i);
        return await save(ctx, {
          ...request,
          items,
          status: checkpoint
            ? "running"
            : items.some((i) => i.outcome === "needs-review")
            ? "needs-review"
            : "completed",
        });
      },
    },
  },
};
