import { z } from "npm:zod@4.5.1";
const item = z.string().regex(/^[me]-[1-9]\d{0,15}$/).refine((k) =>
  Number.isSafeInteger(Number(k.slice(2)))
);
const evidence = z.string().regex(/^[A-Za-z0-9:.-]{1,80}$/);
const hash = z.string().regex(/^[a-f0-9]{40}$/i);
const tracked = z.string().regex(/^review-tracked-[a-f0-9]{32}-episodes$/);
const candidate = z.number().int().positive();
const resolution = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("link"),
    target: tracked,
    revision: evidence,
    candidate,
    match: candidate,
  }),
  z.strictObject({ action: z.literal("exclude"), target: tracked, revision: evidence, candidate }),
  z.strictObject({ action: z.literal("retry"), target: item, revision: z.iso.datetime() }),
  z.strictObject({ action: z.enum(["resume", "reseed", "recheck"]), target: item, revision: hash }),
]);
const schemas = {
  preview: z.strictObject({}),
  discover: z.strictObject({}),
  run: z.strictObject({}),
  replace: z.strictObject({ id: z.string().regex(/^r-[a-f0-9]{64}$/), hash }),
  resolve: resolution,
  confirm: z.strictObject({
    review: z.string().regex(/^tracked-[a-f0-9]{32}-status$/),
    id: candidate,
    revision: z.iso.datetime({ precision: 3 }),
  }),
};
export function parseCommand(mode: string, raw: unknown) {
  if (!Object.hasOwn(schemas, mode)) return;
  const result = schemas[mode as keyof typeof schemas].safeParse(raw);
  if (!result.success) return;
  const data = result.data;
  if ("action" in data) {
    return {
      request: JSON.stringify(data),
      subject: data.target,
      action: data.action,
      revision: data.revision,
    };
  }
  if ("review" in data) {
    return {
      request: JSON.stringify(data),
      subject: data.review,
      action: mode,
      revision: data.revision,
    };
  }
  if ("hash" in data) {
    return {
      request: JSON.stringify({ action: "replace", ...data }),
      subject: data.id,
      action: mode,
      revision: data.hash,
    };
  }
  return { request: mode, subject: undefined, action: mode, revision: undefined };
}
// Never store the command process's raw output or a provider response.
const titles = z.array(z.string().max(1500)).max(20000);
export const Preview = z.object({
  observed: z.string().max(64),
  acquisitions: titles,
  deliveries: titles,
});
export const CommandResponse = z.object({
  status: z.enum(["succeeded", "failed"]),
  reason: z.string().max(100).optional(),
  runId: z.uuid().nullish(),
  preview: Preview.optional(),
  replacementStatus: z.enum([
    "awaiting-archive",
    "downloader-confirmed",
    "alternate-failed",
    "alternate-selected",
    "no-eligible-alternate",
    "pending",
  ]).optional(),
});

/** Fixed argument vectors only. Values came through the exact reviewed operation schema. */
export function operationArguments(mode: string, raw: unknown) {
  // Session evidence is private to the installed, authenticated connection.
  if (mode === "resolve" && raw && typeof raw === "object" && "control" in raw) {
    const { action, target, revision, control } = z.strictObject({
      action: z.enum(["pause", "resume", "reseed"]),
      target: item,
      revision: hash,
      control: z.string().regex(/^[a-f0-9]{64}$/),
    }).parse(raw);
    return ["resolve", action, "--target", target, "--revision", revision, "--control", control];
  }
  const command = parseCommand(mode, raw);
  if (!command) throw Error("Invalid operation");
  if (mode === "run") return ["run"];
  if (mode === "preview") return ["plan"];
  if (mode === "discover") return ["plan", "--refresh"];
  if (mode === "replace") {
    const { id, hash } = schemas.replace.parse(raw);
    return ["request", "replace", "--id", id, "--hash", hash];
  }
  if (mode === "confirm") {
    const { review, id, revision } = schemas.confirm.parse(raw);
    return ["confirm-series", "--review", review, "--id", String(id), "--revision", revision];
  }
  const choice = resolution.parse(raw);
  const args = ["resolve", choice.action, "--target", choice.target, "--revision", choice.revision];
  if ("candidate" in choice) args.push("--candidate", String(choice.candidate));
  if ("match" in choice) args.push("--match", String(choice.match));
  return args;
}
