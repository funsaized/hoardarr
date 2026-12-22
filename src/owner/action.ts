import { dispatch } from "./dispatch.ts";
import { legacyOperations } from "./previous.ts";
import { readAuthority } from "./authority.ts";
import { freezeLineup, readCollection, weeklySelection } from "./lineup.ts";
import { previewCopies, removalStatus } from "./removals.ts";
import { MessageInput, Proposal } from "../../extensions/models/_lib/inbox.ts";
import { Acknowledge } from "../../extensions/models/_lib/arrivals.ts";
import { Subject } from "../../extensions/models/_lib/release_choice.ts";
import { Observation } from "../../extensions/models/_lib/owner_hunt.ts";
import { Choice } from "../../extensions/models/_lib/release_choice.ts";
import { Taste } from "../../extensions/models/_lib/curator.ts";
import { z } from "npm:zod@4.5.1";
import { assertAdmission, withOperatorGate } from "../../extensions/models/_lib/runtime.ts";
import { inventoryDigest } from "../../extensions/models/_lib/migration.ts";
import {
  OwnerRecord,
  ownerRecordName,
  OwnerStamp,
  type RecordOwner,
} from "../../extensions/models/_lib/owner_journal.ts";
import { type Config, readConfig } from "../config.ts";
import { ownerCall } from "../library_api.ts";
import { assertGuestContext, configurationPath } from "../native.ts";
import { jsonCommand, queryData } from "../swamp.ts";
import { actor, EffectFrame, effectInput, publicValue, ReadFrame } from "./owner-protocol.ts";
import { confirmBinding, installedBinding } from "./installed-binding.ts";
import { fixedOperation, runReading } from "./fixed.ts";
import { LibraryProblem } from "../library_contract.ts";
import { replyLimit } from "./protocol.ts";

function status(row: OwnerRecord) {
  const { key, op, subject, revision, started, finished, outcome } = row;
  return {
    key,
    op,
    actor,
    subject,
    revision,
    started,
    finished,
    ...(outcome ??
      { state: "reserved", result: { next: "Check the same key and run before retrying" } }),
  };
}
const query = 'modelName == "requests" && specName == "ownerCommand"';
async function lookup(repo: string, key: string) {
  const rows = await queryData(
    repo,
    query + " && name == " + JSON.stringify(ownerRecordName(key)),
    "content",
  );
  if (!rows.length) return;
  const [row] = OwnerRecord.array().length(1).parse(rows);
  if (row.key !== key || row.uid !== Deno.uid()) throw Error("Command account changed");
  return row;
}
async function record(repo: string, entry: RecordOwner, withdraw = false) {
  const result = await jsonCommand<
    { status: string; dataArtifacts?: { name: string; attributes?: unknown }[] }
  >(
    ["behavior", "run", "requests", "recordOwner", "--stdin"],
    repo,
    JSON.stringify(withdraw ? { ...entry, withdraw } : entry),
  );
  if (result.status !== "succeeded") throw Error("Check the owner method report");
  const value = result.dataArtifacts?.find((row) => row.name === ownerRecordName(entry.key))
    ?.attributes;
  const row = value ? OwnerRecord.parse(value) : await lookup(repo, entry.key);
  if (
    !row || entry.nonce !== row.nonce || entry.digest !== row.digest || entry.key !== row.key ||
    !!row.outcome !== (!!entry.outcome || withdraw)
  ) throw Error("Command evidence changed");
  return row;
}
async function taste(repo: string) {
  const rows = await queryData(
    repo,
    'modelName == "requests" && specName == "ownerTaste" && name == "owner-taste"',
    "content",
  );
  if (rows.length > 1) throw Error("Conflicting preferences");
  return Taste.parse(rows[0] ?? {});
}
function searchProvider(config: Config) {
  return config.profile === "demo"
    ? "demo"
    : config.guest && config.providers.search === "torlink"
    ? "protected"
    : "offline";
}
async function edition(repo: string, input: unknown, config: Config) {
  const { key } = z.strictObject({ key: z.uuid() }).parse(input);
  const rows = await queryData(
    repo,
    'modelName == "requests" && specName == "ownerComparison" && name == ' +
      JSON.stringify("owner-comparison-" + key),
    "content",
  );
  const [record] = Observation.array().length(1).parse(rows);
  const { hunt, restriction } = record;
  if (record.key !== key) throw Error("Wrong edition");
  return { key, hunt, restriction, provider: searchProvider(config) };
}
async function huntAction(repo: string, frame: EffectFrame, input: Record<string, unknown>) {
  const pin = frame.op === "release.pin";
  const method = pin ? "pinOwner" : "observeOwner";
  const result = await jsonCommand<
    { status: string; dataArtifacts?: { name: string; attributes?: unknown }[] }
  >(["behavior", "run", "requests", method, "--stdin"], repo, JSON.stringify(input));
  if (result.status !== "succeeded") throw Error("Cannot confirm release operation");
  const name = pin ? "release-choice-" + input.target : "owner-comparison-" + frame.key;
  const data = result.dataArtifacts?.find((r) => r.name === name);
  if (!data) return { version: 1, error: "conflict", review: "library" };
  if (pin) {
    const choice = Choice.parse(
      data.attributes ??
        (await queryData(
          repo,
          'modelName == "requests" && name == ' + JSON.stringify(name),
          "content",
        ))[0],
    );
    if (choice.key !== frame.key) throw Error("Evidence changed");
    return {
      target: choice.target,
      mode: choice.mode,
      confirmed: choice.candidate?.infoHash,
      expires: choice.expires,
    };
  }
  return { comparison: frame.key, target: input.target };
}
async function read(repo: string, config: Config, raw: unknown) {
  const { op, input } = ReadFrame.parse(raw);
  if (op === "authority.get") return await readAuthority(repo, config, input);
  if (op === "release.saved") {
    const { target } = z.strictObject({ target: Subject }).parse(input);
    const movie = target.startsWith("m-");
    const kind = movie ? "movie" : "episode";
    const field = movie ? "tmdbId" : "tmdbEpisodeId";
    const rows = await queryData(
      repo,
      'modelName == "' + kind + '-catalog" && specName == "' + kind +
        '" && ("catalogId" in attributes && attributes.catalogId != null ? attributes.catalogId : attributes.' +
        field + ") == " + Number(target.slice(2)),
      "content",
    );
    const [row] = z.array(
      z.object({
        title: z.string().nullish(),
        showName: z.string().nullish(),
        seasonNumber: z.int().optional(),
        episodeNumber: z.int().optional(),
        releaseName: z.string().nullish(),
        rankedReleases: z.array(z.object({ name: z.string(), selectedAt: z.iso.datetime() })).max(3)
          .default([]),
      }),
    ).length(1).parse(rows);
    const pins = await queryData(
      repo,
      'modelName == "requests" && name == "release-choice-' + target + '"',
      "content",
    );
    const pin = pins.length ? Choice.parse(pins[0]) : null;
    return {
      hunt: {
        target,
        title: movie ? row.title : row.showName + " S" + row.seasonNumber + "E" + row.episodeNumber,
        current: pin?.candidate?.name ?? pin?.mode ?? row.releaseName,
        prior: row.rankedReleases,
        rows: [],
      },
      provider: searchProvider(config),
    };
  }
  if (op === "release.edition") return await edition(repo, input, config);
  if (op === "week.read" || op === "lineups.read") {
    return await readCollection(repo, config, op, input);
  }
  if (op === "copies.status") return await removalStatus(repo, input);
  if (op === "taste.get") {
    z.strictObject({}).parse(input);
    return await taste(repo);
  }
  if (op === "runs.history") return await runReading(repo, input);
  if (op === "operations.status") {
    const { key } = z.strictObject({ key: z.uuid() }).parse(input);
    const row = await lookup(repo, key);
    if (row) return status(row);
    const old = (await legacyOperations(config)).find((r) => r.commandKey === key || r.id === key);
    return old ? { key, state: "historical", result: old } : {
      key,
      state: "unknown",
      result: {
        notRecorded: true,
        next: "No durable record found. The original command may still be in transit.",
      },
    };
  }
  if (op === "operations.list") {
    const { offset, subject } = z.strictObject({
      offset: z.int().min(0).max(1e7).default(0),
      subject: z.string().regex(/^[a-zA-Z0-9:-]{1,180}$/).optional(),
    }).parse(input);
    const records = await queryData<{ started: string }>(
      repo,
      query +
        (subject
          ? ' && "subject" in attributes && attributes.subject == ' + JSON.stringify(subject)
          : ""),
      '{"op":attributes.op,"actor":attributes.actor,"key":attributes.key,"started":attributes.started,"state":"outcome" in attributes ? attributes.outcome.state : "reserved","subject":"subject" in attributes ? attributes.subject : null}',
    );
    const previous = (await legacyOperations(config)).filter((r) =>
      !subject || r.subject === subject
    );
    const at = (row: { started: number | string }) =>
      typeof row.started === "number" ? row.started : Date.parse(row.started);
    const rows = [...records, ...previous].sort((a, b) => at(b) - at(a));
    return { offset, total: rows.length, rows: rows.slice(offset, offset + 30) };
  }
  if (
    ![
      "transfers.history",
      "automation.get",
      "automation.history",
      "briefs.preview",
      "history.find",
      "cases.get",
      "requests.get",
      "library.find",
    ].includes(op)
  ) throw Error("Unsupported operation");
  return await ownerCall(repo, config, { version: 1, op, input }, actor);
}
function compact(raw: unknown) {
  const value = publicValue(raw);
  if (new TextEncoder().encode(JSON.stringify(value)).length <= 26000) return value;
  const { id, runId, requestId, resolutionId, subject, revision } = value;
  return publicValue({
    id,
    runId,
    requestId,
    resolutionId,
    subject,
    revision,
    briefId: value.brief?.id,
    next: "Open the linked record for all pages",
  });
}
const unknown = {
  state: "unknown",
  result: { next: "Check command status, Swamp reports and the original effect. Do not repeat." },
} as const;

export async function handleAction(
  repo: string,
  raw: unknown,
  enabled: boolean,
  revision?: string,
) {
  const config = await readConfig(await configurationPath(repo));
  if (config.guest) await assertGuestContext(config, repo);
  const native = !!config.guest;
  const binding = await installedBinding(repo, native);
  const confirm = async () => {
    await confirmBinding(repo, native, binding);
  };
  if (ReadFrame.safeParse(raw).success) {
    return await withOperatorGate(repo, false, async () => {
      await confirm();
      const result = await read(repo, config, raw);
      await confirm();
      return result;
    });
  }
  // The new review authenticates the current connection. It cannot change
  // the payload, key or catalog revision covered by the original fingerprint.
  const { recovery, ...frame } = EffectFrame.parse(raw);
  const { key, op, installation, generation } = frame;
  if (!enabled || installation !== binding.installation || generation !== binding.generation) {
    return { key, state: "rejected", result: { error: "unauthorized" } };
  }
  // The old and new key spaces overlap. A prior command is lookup-only,
  // even on the first submission from a reconnected client.
  if (
    native && (await legacyOperations(config)).some((r) => r.commandKey === key || r.id === key)
  ) {
    return {
      key,
      state: "rejected",
      result: { error: "Historical command. Check the original result." },
    };
  }
  const digest = inventoryDigest(frame);
  const ordinary = op === "messages.put" || op === "arrivals.ack" || op === "titles.request";
  const existing = (old: OwnerRecord) =>
    old.digest === digest && old.uid === binding.uid && old.key === key
      ? status(old)
      : { key, state: "rejected", result: { error: "key conflict" } };
  if (recovery || !ordinary || !revision || revision !== frame.revision) {
    const old = await lookup(repo, key);
    if (
      old && !(recovery?.action === "retry" && ordinary && !old.outcome &&
        old.digest === digest && old.installation === installation && old.generation === generation)
    ) return existing(old);
  }
  if (!revision || revision !== (recovery?.revision ?? frame.revision)) {
    if (recovery) return { key, ...unknown };
    return { key, state: "rejected", result: { error: "Catalog changed. Review again." } };
  }
  const gated = <T>(work: () => Promise<T>) =>
    withOperatorGate(repo, false, async () => {
      await confirm();
      await assertAdmission(repo, native);
      return await work();
    });
  if (recovery?.action === "withdraw") {
    const cancel = OwnerStamp.parse({
      key,
      installation,
      generation,
      uid: binding.uid,
      actor,
      op,
      digest,
      nonce: crypto.randomUUID(),
      revision: frame.revision,
    });
    try {
      return status(await gated(() => record(repo, cancel, true)));
    } catch {
      const row = await lookup(repo, key);
      return row ? existing(row) : { key, ...unknown };
    }
  }
  if (recovery && !ordinary) return { key, ...unknown };
  let input: Record<string, unknown>;
  try {
    input = effectInput(frame);
    if (
      !native && (op === "operations.confirm" ||
        op === "operations.resolve" && !["link", "exclude"].includes(String(input.action)))
    ) {
      throw Error("Native session required");
    }
    if (op === "messages.put") {
      input = MessageInput.parse(input);
      if (input.askAgent && (!native || config.guest?.inboxAgent === "external")) {
        throw Error("Native inbox agent required");
      }
    }
    if (op === "titles.request") {
      const { text, key: _, ...options } = input;
      if ("defer" in options) throw Error("Deferred request unsupported");
      input = {
        text: z.string().trim().min(1).max(4000).parse(text),
        proposal: Proposal.parse(options),
      };
    }
    if (op === "arrivals.ack") {
      const args = Acknowledge.parse(input);
      if (!args.batch && args.receipts.length !== 1) throw Error("Explicit batch required");
      input = args;
    }
    if (op === "copies.remove") {
      const prior = await lookup(repo, String(input.preview));
      const preview = z.object({
        id: z.uuid(),
        needsReview: z.literal(false),
        files: z.int().positive(),
        manifest: z.array(z.object({
          subject: z.string(),
          path: z.string().min(1),
          bytes: z.int().nonnegative(),
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
        })).min(1),
      }).parse(prior?.outcome?.result);
      if (
        !prior || !["copies.week", "copies.preview"].includes(prior.op) ||
        prior.outcome?.state !== "complete" ||
        prior.generation !== generation || prior.installation !== installation ||
        preview.files !== preview.manifest.length || preview.id !== input.id
      ) throw Error("No verified preview");
      input = { id: preview.id };
    }
  } catch {
    if (ordinary) {
      const old = await lookup(repo, key);
      if (old) return existing(old);
    }
    return { key, state: "rejected", result: { error: "Invalid or unsupported choice" } };
  }
  const ref = [input.subject, input.id, input.target, input.review, input.resolutionId, input.run]
    .find((v) => typeof v === "string" && /^[a-zA-Z0-9:-]{1,180}$/.test(v));
  const stamp = OwnerStamp.parse({
    key,
    installation,
    generation,
    uid: binding.uid,
    actor,
    op,
    digest,
    nonce: crypto.randomUUID(),
    subject: ref,
    revision: frame.revision,
  });
  if (ordinary) {
    const body = op === "messages.put"
      ? { stamp, message: input, region: config.interests.region }
      : op === "titles.request"
      ? { stamp, title: input }
      : { stamp, arrivals: input };
    try {
      const result = await gated(() =>
        jsonCommand<{
          status: string;
          dataArtifacts?: { name: string; attributes?: unknown }[];
        }>(
          ["behavior", "run", "requests", "acceptOwner", "--stdin"],
          repo,
          JSON.stringify({
            ...body,
            resume: recovery?.action === "retry",
          }),
        )
      );
      const entry = result.dataArtifacts?.findLast((r) => r.name === ownerRecordName(key))
        ?.attributes;
      if (entry && result.status === "succeeded") {
        const row = OwnerRecord.parse(entry);
        if (row.outcome) return existing(row);
      }
    } catch {
      // No resubmission after a disconnected or interrupted writer.
    }
    const prior = await lookup(repo, key);
    return prior ? existing(prior) : { key, ...unknown };
  }
  try {
    await gated(() => record(repo, stamp));
  } catch {
    const row = await lookup(repo, key);
    if (row && row.digest === digest) return status(row);
    return { key, ...unknown };
  }
  let outcome: RecordOwner["outcome"];
  try {
    const value = op.startsWith("operations.")
      ? await fixedOperation(repo, op.slice(11), input, confirm)
      : op.startsWith("release.")
      ? await gated(() => huntAction(repo, frame, input))
      : op === "lineups.save"
      ? await gated(() =>
        freezeLineup(repo, config, input).catch(() => ({
          version: 1,
          error: "conflict",
          review: "discover",
        }))
      )
      : op === "copies.week"
      ? await gated(async () => {
        const members = await weeklySelection(repo, config, input).catch(() => null);
        if (!members) return { version: 1, error: "conflict", review: "library" };
        return await previewCopies(repo, config, { members }, true);
      })
      : op === "taste.change"
      ? await gated(async () => {
        if ((await taste(repo)).revision !== input.revision) {
          return { version: 1, error: "conflict", review: "discover" };
        }
        const result = await jsonCommand<{ status: string }>(
          ["behavior", "run", "requests", "changeTaste", "--stdin"],
          repo,
          JSON.stringify(input),
        );
        if (result.status !== "succeeded") {
          throw Error("Review blocked");
        }
        return await taste(repo);
      })
      : await gated(() => ownerCall(repo, config, { version: 1, op, input }, actor));
    const problem = LibraryProblem.safeParse(value).data;
    outcome = {
      state: problem ? (problem.error === "unavailable" ? "unknown" : "rejected") : "complete",
      result: compact(value),
    };
  } catch {
    outcome = unknown;
  }
  try {
    return status(await gated(() => record(repo, { ...stamp, outcome })));
  } catch {
    return { key, ...unknown };
  }
}
if (import.meta.main) {
  let response;
  try {
    const input = await dispatch(Deno.stdin.readable);
    if (!input) Deno.exit(0);
    const value = await handleAction(
      Deno.cwd(),
      input.frame,
      Deno.args[0] === "enabled",
      input.revision,
    );
    response = JSON.stringify(publicValue(value));
    if (new TextEncoder().encode(response).length >= replyLimit) throw Error("Oversized response");
  } catch {
    response = JSON.stringify({ error: "unavailable" });
  }
  console.log(response);
}
