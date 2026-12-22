import { z } from "npm:zod@4.5.1";
import { ownerOperation } from "../../cli/main.ts";
import { jsonCommand, queryData } from "../swamp.ts";
import { CommandResponse, Preview } from "./operations.ts";

async function preview(repo: string, id: string) {
  const rows = await queryData(
    repo,
    'workflowRunId == "' + z.uuid().parse(id) +
      '" && stepName == "final-plan" && modelName == "pipeline" && name == "work-current" && version >= 0',
    '{"observed":createdAt,"items":attributes.items.map(i,{"key":i.key,"title":i.query}),"additions":attributes.additions.map(i,i.key),"deliveries":attributes.deliveries.map(i,i.query)}',
  );
  const [plan] = z.array(
    z.object({
      observed: z.string(),
      items: z.array(z.object({ key: z.string(), title: z.string() })),
      additions: z.array(z.string()),
      deliveries: z.array(z.string()),
    }),
  ).length(1).parse(rows);
  const labels = new Map(plan.items.map((r) => [r.key, r.title]));
  return Preview.parse({
    observed: plan.observed,
    acquisitions: plan.additions.map((key) => labels.get(key)),
    deliveries: plan.deliveries,
  });
}
export async function fixedOperation(
  repo: string,
  mode: string,
  input: unknown,
  confirm: () => Promise<void>,
) {
  const parsed = z.object({
    runId: z.uuid().nullish(),
    execution: z.object({ runId: z.uuid().nullish() }).optional(),
    replacementStatus: z.string().optional(),
  }).parse(await ownerOperation(repo, mode, input, confirm));
  const runId = z.uuid().nullish().parse(
    mode === "replace" ? parsed.execution?.runId : parsed.runId,
  );
  if (["preview", "run", "discover"].includes(mode) && !runId) {
    throw Error("Run identity unavailable");
  }
  return CommandResponse.parse({
    status: "succeeded",
    runId,
    ...(mode === "replace" ? { replacementStatus: parsed.replacementStatus } : {}),
    ...(mode === "preview" ? { preview: await preview(repo, runId!) } : {}),
  });
}

const workflow = z.string().regex(/^(media|hoardarr-[a-z-]+)$/);
const run = z.object({
  runId: z.uuid(),
  workflowName: workflow,
  status: z.string().max(40),
  startedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullish(),
});
const step = z.object({
  name: z.string().max(160),
  status: z.string().max(40),
  duration: z.number().nonnegative().optional(),
  startedAt: z.iso.datetime().optional(),
  completedAt: z.iso.datetime().optional(),
});
export async function runReading(repo: string, input: unknown) {
  const { id, offset } = z.strictObject({
    id: z.uuid().optional(),
    offset: z.int().min(0).max(1e7).default(0),
  }).parse(input);
  if (!id) {
    const { results } = await jsonCommand<{ results: unknown[] }>(
      ["workflow", "history", "search"],
      repo,
    );
    const rows = results.flatMap((row) => {
      const r = run.safeParse(row);
      return r.success ? [r.data] : [];
    }).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return { total: rows.length, offset, rows: rows.slice(offset, offset + 30) };
  }
  const raw = await jsonCommand(["workflow", "history", "get", id], repo);
  const record = z.object({
    id: z.uuid(),
    workflowName: workflow,
    status: z.string().max(40),
    jobs: z.array(z.object({ name: z.string().max(160), steps: z.array(step) })),
  }).parse(raw);
  if (id !== record.id) throw Error("History identity mismatch");
  const rows = record.jobs.flatMap((job) => job.steps.map((s) => ({ job: job.name, ...s })));
  const reports = await queryData(
    repo,
    'workflowRunId == "' + id + '" && version >= 0 && dataType == "report"',
    '{"name":name,"version":version,"step":stepName}',
  );
  return {
    id,
    workflow: record.workflowName,
    status: record.status,
    total: rows.length,
    offset,
    rows: rows.slice(offset, offset + 30),
    reports: reports.slice(0, 40),
  };
}
