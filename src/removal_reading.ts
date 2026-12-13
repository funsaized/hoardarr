import { z } from "npm:zod@4.5.1";

// Never project selection strings, absolute paths or a worker's raw diagnostic.
export const removalPredicate = '(modelName == "archives" && specName == "request")';
export const removalProjection =
  '{"id":attributes.id,"at":createdAt,"acceptedAt":attributes.acceptedAt,' +
  '"owner":attributes.selection.startsWith("owner-preview:"),"status":attributes.status,' +
  '"targets":attributes.targets.map(t,{"key":t.key,"verifiedAt":t.transferredAt})}';

const Attempt = z.object({
  id: z.uuid(),
  at: z.iso.datetime(),
  acceptedAt: z.iso.datetime(),
  owner: z.boolean(),
  status: z.enum(["queued", "running", "needs-review", "cancelled", "completed"]),
});
export const Removal = Attempt.extend({ verifiedAt: z.string() });
export type Removal = z.infer<typeof Removal>;
const Batch = Attempt.extend({
  targets: z.array(z.object({ key: z.string(), verifiedAt: z.string() })),
});

export function indexRemovals(values: unknown[]) {
  const index = new Map<string, Removal[]>();
  for (const value of values) {
    const { targets, ...attempt } = Batch.parse(value);
    for (const { key, verifiedAt } of targets) {
      const history = index.get(key) ?? [];
      history.push({ ...attempt, verifiedAt });
      index.set(key, history);
    }
  }
  for (const history of index.values()) {
    history.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  }
  return index;
}

// A stopped batch can leave any of its members uncertain. Never infer absence or
// permission to replace a file from this observation. A later exact check supersedes it.
export function uncertainRemoval(row: {
  delivered?: unknown;
  removals?: Removal[];
  copyCheck?: { verifiedAt: string; checkedAt?: string };
}) {
  return row.removals?.find((r) =>
    r.verifiedAt === row.delivered &&
    (r.status === "running" || r.status === "needs-review" &&
        !(row.copyCheck?.verifiedAt === r.verifiedAt && row.copyCheck.checkedAt &&
          row.copyCheck.checkedAt > r.at))
  );
}
