import { TerminalFrame, terminalOperations } from "../library_contract.ts";
import {
  bound,
  commandDigest,
  commandName,
  type Intake,
  Journal,
} from "../../extensions/models/_lib/terminal_command.ts";
import { ArchiveRequest } from "../../extensions/models/_lib/archive_queue.ts";
import { jsonCommand, queryData } from "../swamp.ts";
import {
  requestId,
  RequestSchema,
  targetKey,
  validateTargets,
} from "../../extensions/models/_lib/requests.ts";
import { inspectDelivery } from "../../extensions/models/_lib/copy_inspection.ts";
import { TransferSchema } from "../../extensions/models/_lib/contracts.ts";
import { digest } from "../../extensions/models/_lib/briefs.ts";
import { messageId, messageKey } from "../../extensions/models/_lib/inbox.ts";

async function lookup(repo: string, key: string) {
  const rows = await queryData(
    repo,
    'modelName == "requests" && specName == "terminalCommand" && name == ' +
      JSON.stringify(commandName(key)),
    "content",
  );
  if (!rows.length) return;
  const journal = Journal.parse(rows[0]);
  if (
    rows.length !== 1 || journal.command.key !== key ||
    journal.digest !== commandDigest(journal.command) || !await bound(repo, journal.command)
  ) throw Error("Ambiguous history");
  return journal;
}

async function run(repo: string, method: string, args: unknown) {
  const result = await jsonCommand<
    { status: string; dataArtifacts?: { name: string; attributes?: unknown }[] }
  >(["behavior", "run", "requests", method, "--stdin"], repo, JSON.stringify(args));
  if (result.status !== "succeeded") throw Error("Check method report");
  return result.dataArtifacts;
}
async function submit(repo: string, command: Intake) {
  if (command.op === "release.review" && command.fresh) {
    const saved = await lookup(repo, command.key);
    if (saved) {
      if (saved.digest !== commandDigest(command)) throw Error("Conflict");
      return saved;
    }
    await jsonCommand(
      ["behavior", "run", "fixture", "hunt", "--stdin"],
      repo,
      JSON.stringify({ target: command.target, query: command.key }),
    );
  }
  if (command.op === "episode.review") {
    await run(repo, "resolve", { resolutionId: command.key, mediaKind: "tv", query: "Fixture" });
  }
  if (command.op === "library.apply" && command.exportConfirmed) {
    const archive = await jsonCommand<{ name: string; id: string; type: string }>([
      "behavior",
      "get",
      "archives",
    ], repo);
    if (archive.name !== "archives" || !archive.id || !archive.type.endsWith("/archives")) {
      throw Error("Verify archive behavior");
    }
  }
  const artifacts = await run(repo, "terminalIntake", { command });
  const saved = artifacts?.findLast((a) => a.name === commandName(command.key))?.attributes;
  const j = saved ? Journal.parse(saved) : await lookup(repo, command.key);
  if (!j || j.digest !== commandDigest(command) || commandDigest(j.command) !== j.digest) {
    throw Error("Command conflict");
  }
  return j;
}
export async function resumeTerminal(repo: string, key: string) {
  const j = await lookup(repo, key);
  if (!j || j.state !== "reserved" || !["episode.get", "release.apply"].includes(j.command.op)) {
    throw Error("Check command history");
  }
  return await submit(repo, j.command);
}

type Row = Record<string, unknown>;
async function delivery(repo: string, j: Journal) {
  const c = j.command;
  if (
    c.op !== "episode.get" || !j.requestId ||
    j.requestId !== requestId(messageKey(messageId("terminal", "slot/" + c.target + "/0")))
  ) throw Error("Wrong child");
  const requests = await queryData(
    repo,
    'modelName == "requests" && specName == "request" && name == "request-' + j.requestId + '"',
    "content",
  );
  if (requests.length !== 1) throw Error("Ambiguous request");
  const req = RequestSchema.parse(requests[0]);
  const media = req.intent.media;
  if (
    req.id !== j.requestId || req.resolutionId !== c.input.resolutionId ||
    digest([req.intent.selection]) !== digest([c.input.selection]) ||
    media.tmdbId !== c.input.candidate.tmdbId || media.title !== c.input.candidate.title ||
    media.year !== c.input.candidate.year
  ) throw Error("Identity mismatch");
  if (!req.targets?.length) return {};
  const [target] = validateTargets(req, req.targets, req.expandedAt!);
  const subject = targetKey(target);
  if (target.mediaKind !== "episode" || !target.tmdbEpisodeId) throw Error("Expected episode");
  const data = await queryData<{ name: string; spec: string; attributes: Row }>(
    repo,
    '(modelName == "episode-catalog" && specName == "episode" && "tmdbEpisodeId" in attributes && attributes.tmdbEpisodeId == ' +
      target.tmdbEpisodeId + ") || " +
      '(modelName == "pipeline" && specName == "deliveryReceipt" && attributes.item == ' +
      JSON.stringify(subject) + ")",
    '{"name": name, "spec":specName, "attributes":attributes}',
  );
  const rows = data.filter((r) =>
    r.spec === "episode" && "e-" + r.attributes.tmdbEpisodeId === subject
  );
  if (rows.length > 1) throw Error("Duplicate identity");
  if (!rows.length) return { subject };
  const episode = rows[0].attributes;
  if (
    episode.showTmdbId !== media.tmdbId || episode.seasonNumber !== target.seasonNumber ||
    episode.episodeNumber !== target.episodeNumber
  ) throw Error("Changed episode");
  if (!episode.transferredAt) return { subject };
  const row = rows[0].attributes, verifiedAt = String(row.transferredAt);
  const receipts = data.filter((r) =>
    r.spec === "deliveryReceipt" && r.attributes.item === subject
  );
  const record = receipts[0];
  const inspection = await inspectDelivery(
    {
      signal: AbortSignal.timeout(45000),
      readModelData: () => Promise.resolve(receipts),
    },
    repo + "/payload/library",
    row,
    { subject, verifiedAt },
  );
  if (
    inspection.state !== "present" || receipts.length !== 1 ||
    record.name !== "delivery-" + subject + "-1-" + row.sha256
  ) throw Error("Receipt needs reconciliation");
  const manifest = TransferSchema.parse(record.attributes.manifest);
  if (manifest.entries.length !== 1) throw Error("Expected one fixture file");
  const { relativePath, sha256, bytes } = manifest.entries[0];
  return {
    state: "complete",
    subject,
    receipt: {
      verifiedAt,
      path: manifest.libraryRelativeDir + "/" + relativePath,
      bytes,
      sha256,
      manifest: manifest.aggregateSha256,
    },
  };
}

export async function terminalCall(repo: string, endpoint: string, enabled: boolean, raw: unknown) {
  const c = TerminalFrame.parse(raw);
  const base = { v: 2, key: c.key };
  if (!terminalOperations(endpoint, enabled).includes(c.op) || !await bound(repo, c)) {
    return { ...base, state: "denied" };
  }
  const status = c.op === "command.status";
  let j;
  try {
    j = status ? await lookup(repo, c.key) : await submit(repo, c);
  } catch (e) {
    if (status) throw e;
    // A concurrent submission may have won. Only a different durable
    // envelope establishes a conflict. All other errors remain uncertain.
    const prior = await lookup(repo, c.key);
    if (prior && prior.digest !== commandDigest(c)) return { ...base, state: "conflict" };
    throw e;
  }
  const progress = status && j?.state === "accepted" && j.command.op === "episode.get"
    ? await delivery(repo, j)
    : {};
  let archive;
  if (status && j?.archiveId) {
    const rows = await queryData(
      repo,
      'modelName=="archives" && specName=="request" && name==' +
        JSON.stringify("archive-request-" + j.archiveId),
      "content",
    );
    if (rows.length !== 1) throw Error("Check archive history");
    const record = ArchiveRequest.parse(rows[0]);
    if (
      j.command.op !== "library.apply" || !j.command.exportConfirmed ||
      j.command.key !== record.id || !record.approved ||
      record.targets.length !== 1 || record.targets[0].key !== j.command.target ||
      !record.targets[0].fixtureVolume ||
      record.items.length !== 1 || record.items[0].key !== j.command.target
    ) throw Error("Archive subject changed");
    const { status, items } = record;
    archive = {
      status,
      removed: items.reduce((n, i) => n + (i.outcome === "archived" ? i.bytes ?? 0 : 0), 0),
    };
  }
  if (!await bound(repo, c)) return { ...base, state: "unknown" };
  if (!j) return { ...base, state: "absent" };
  return {
    ...base,
    state: j.state,
    digest: j.digest,
    command: j.command,
    reason: j.reason,
    review: j.review,
    hunt: j.hunt,
    library: j.library,
    collection: j.collection,
    slots: j.slots,
    turn: j.turn,
    provenance: j.provenance,
    outcome: j.outcome,
    changes: j.changes,
    archiveId: j.archiveId,
    archive,
    requestId: j.requestId,
    ...progress,
  };
}
