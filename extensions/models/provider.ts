/** Dispatch one provider capability through Swamp, retaining fresh per-item evidence. */
import { z } from "npm:zod@4.5.1";
import { DescriptorSchema, TransferSchema } from "./_lib/contracts.ts";
import { assertLease, invoke, recordExternalIntent, type Runtime } from "./_lib/runtime.ts";
const Globals = z.object({
  reserve: z.boolean().optional(),
  definition: z.string(),
  descriptor: DescriptorSchema,
});
const Args = z.object({
  owner: z.uuid(),
  operation: z.string(),
  inputs: z.record(z.string(), z.unknown()).default({}),
  tolerateFailure: z.boolean().default(false),
});
/** Swamp behavior implementing provider operations. */
export const model = {
  type: "@funsaized/hoardarr/provider",
  version: "2026.12.22.1",
  upgrades: [{
    toVersion: "2026.11.09.1",
    description: "Preserve existing arguments; new native settings are optional or defaulted",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.12.1",
    description: "Preserve catalog state while enabling named imports and phase-specific planning",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.11.25.2",
    description: "Preserve settings for pipelined local delivery",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }, {
    toVersion: "2026.12.22.1",
    description: "Keep the current provider binding with optional media reservations",
    upgradeAttributes: (old: Record<string, unknown>) => ({ ...old }),
  }],
  globalArguments: Globals,
  resources: {
    effect: {
      description:
        "Whether a downloader mutation still needs reconciliation after an ambiguous result",
      schema: z.object({ owner: z.string(), pending: z.boolean() }),
      lifetime: "30d",
      garbageCollection: 100,
    },
    result: {
      description: "Fresh evidence for a single provider invocation",
      schema: z.object({
        ok: z.boolean(),
        operation: z.string(),
        records: z.array(
          z.object({ name: z.string(), attributes: z.record(z.string(), z.unknown()) }),
        ),
        error: z.string().nullable(),
      }),
      lifetime: "30d",
      garbageCollection: 100,
    },
  },
  methods: {
    invoke: {
      description:
        "Invoke one configured capability and retain only outputs produced by this call.",
      arguments: Args,
      execute: async (
        args: z.infer<typeof Args>,
        ctx: Runtime & {
          globalArgs: z.infer<typeof Globals>;
          readResource?(name: string): Promise<Record<string, unknown> | null>;
        },
      ) => {
        await assertLease(ctx.repoDir, args.owner);
        const method = ctx.globalArgs.descriptor.methods[args.operation];
        if (ctx.globalArgs.reserve && ["add", "deliver"].includes(args.operation)) {
          let items;
          if (args.operation === "add") {
            items = z.array(z.object({ key: z.string(), input: z.string() })).parse(
              args.inputs.inputs,
            )
              .map((x) => ({ target: x.key, hash: x.input.toLowerCase() }));
          } else {
            const manifest = TransferSchema.parse(args.inputs);
            if (
              manifest.entries.reduce((n, e) => n + BigInt(e.bytes), 0n) !==
                BigInt(manifest.totalBytes)
            ) throw Error("Inconsistent publication manifest");
            items = [{
              target: manifest.mediaKind === "movie" ? "m-" + manifest.key : manifest.key,
              total: manifest.totalBytes,
            }];
          }
          await invoke(ctx, "requests", "reserveMedia", {
            owner: args.owner,
            operation: args.operation,
            items,
          });
        }
        if (!method) throw new Error(`Unsupported operation: ${args.operation}`);
        if (
          !(args.operation === "prepare" && args.inputs.preview === true) &&
          ["add", "control", "stage", "prepare", "deliver", "cleanup"].includes(args.operation)
        ) {
          await recordExternalIntent(
            ctx.repoDir,
            args.owner,
            `${ctx.globalArgs.definition}.${method}`,
          );
        }
        const before = args.tolerateFailure
          ? new Map(
            (await ctx.readModelData(ctx.globalArgs.definition)).map((r) => [r.name, r.version]),
          )
          : undefined;
        const effectName = `effect-${args.owner}`;
        const mutation = ["add", "control"].includes(args.operation);
        const priorPending = mutation && (await ctx.readResource?.(effectName))?.pending === true;
        if (mutation) {
          await ctx.writeResource("effect", effectName, { owner: args.owner, pending: true });
        }
        const result = await ctx.runModel({
          definition: ctx.globalArgs.definition,
          method,
          arguments: args.inputs,
        });
        if (mutation) {
          await ctx.writeResource("effect", effectName, {
            owner: args.owner,
            pending: priorPending || !result.ok,
          });
        }
        const records = result.ok
          ? result.resources
          : before
          ? (await ctx.readModelData(ctx.globalArgs.definition)).filter((r) =>
            r.version !== before.get(r.name)
          )
          : [];
        const handle = await ctx.writeResource("result", "result-current", {
          ok: result.ok,
          operation: args.operation,
          records: records.map((r) => ({ name: r.name, attributes: r.attributes })),
          error: result.ok ? null : "Provider failed; inspect its method report",
        });
        if (!result.ok && !args.tolerateFailure) {
          throw new Error(
            `${ctx.globalArgs.definition}.${method} failed; inspect its method report`,
          );
        }
        return { dataHandles: [handle] };
      },
    },
  },
};
