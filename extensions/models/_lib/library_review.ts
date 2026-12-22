import { z } from "npm:zod@4.5.1";
import { join } from "node:path";
import { digest } from "./briefs.ts";
import { collectionRows } from "./collection.ts";
import { type CopyReading, inspectDelivery } from "./copy_inspection.ts";
import { previewArchive, SubmitArgs, type VerifiedFile } from "./archive.ts";
import { ReceiptSchema, TransferSchema } from "./contracts.ts";
import { checkExport, fixtureVolume } from "./export_check.ts";
import { RequestSchema, targetKey } from "./requests.ts";
import { type Runtime } from "./runtime.ts";
import { RefreshStatus, TrackedEpisodeList } from "./tracked_tv.ts";
import { catalogEpisodeRevision, comparisonRevision, episodeRevision } from "./episode_revision.ts";
import { episodeCatalogId } from "./catalog_identity.ts";
import { TransferObservation } from "./transfer_observation.ts";
import { decisionName } from "./attention.ts";
import { type Intake, LibraryEvidence } from "./terminal_command.ts";

type Context = Runtime & { globalArgs: { movies: string; episodes: string; libraryRoot?: string } };
type Action =
  | { kind: "pause" | "resume"; session: string; hash: string }
  | {
    kind: "report";
    requestId: string;
    hash: string;
    delivery: { key: string; at: string; sha256: string };
  }
  | { kind: "remove"; files: z.infer<typeof VerifiedFile>[]; volume: string }
  | {
    kind: "restore";
    volume: string;
    at: string;
    sha: string;
    absence?: { verifiedAt: string; revision: string };
  }
  | { kind: "series"; id: number; revision: string }
  | { kind: "link" | "exclude"; candidate: number; match?: number; revision: string };

export async function libraryReview(ctx: Context, c: Extract<Intake, { op: "library.review" }>) {
  const target = c.target, lines: string[] = [target], choices: string[] = [];
  const actions: Action[] = [], evidence: unknown[] = [c];
  let reading: CopyReading | undefined;
  function offer(label: string, action: Action) {
    if (actions.length >= 100) return;
    choices.push(label);
    actions.push(action);
  }
  function finish() {
    const ifMatch = digest([evidence, lines, choices, actions]);
    return {
      review: LibraryEvidence.parse({
        lines,
        choices,
        ifMatch,
        expires: new Date(Date.now() + 120000).toISOString(),
      }),
      actions,
      reading,
    };
  }
  if (target.startsWith("tracked-")) {
    const saved = (await ctx.readModelData("tracked-tv", "refreshStatus")).find((r) =>
      r.name === target
    );
    const s = RefreshStatus.parse(saved?.attributes);
    evidence.push(saved?.version, s);
    lines.push(s.title, "Choose series · check the guide IDs");
    const previous = (await ctx.readModelData("tracked-tv", "seriesDecision")).find((r) =>
      r.name === target.replace(/-status$/, "-decision")
    );
    if (s.state === "confirm-series" && previous?.attributes.revision !== s.retryAt) {
      for (const show of s.choices ?? []) {
        lines.push(show.id + " · " + show.name + " · " + (show.premiered ?? "unknown year"));
        offer("Confirm series " + show.id, { kind: "series", id: show.id, revision: s.retryAt });
      }
    }
    return finish();
  }
  if (target.startsWith("review-")) {
    const record = (await ctx.readModelData("pipeline", "episodeReview")).find((r) =>
      r.name === target
    );
    const review = record?.attributes;
    if (
      !review || review.resolved || review.provider !== "tvmaze" ||
      review.entityType === "series" || !Array.isArray(review.ids)
    ) {
      lines.push("Case closed or needs operator inspection");
      return finish();
    }
    const list = (await ctx.readModelData("tracked-tv", "episodeList")).find((r) =>
      r.name === target.slice(7)
    );
    const { show, tracked, episodes } = TrackedEpisodeList.parse(list?.attributes);
    evidence.push(record.version, review, list?.version, show, tracked);
    lines.push(show.name + " · TVmaze " + show.id, String(review.reason));
    const rows = (await ctx.readModelData(ctx.globalArgs.episodes, "episode")).map((r) =>
      r.attributes
    );
    const decisions = await ctx.readModelData("pipeline", "operatorDecision");
    for (const ep of episodes.filter((e) => (review.ids as unknown[]).includes(e.id))) {
      const revision = episodeRevision(show.id, ep);
      const prior = decisions.find((r) => r.name === decisionName(target, ep.id))?.attributes;
      if (
        rows.some((r) => r.tvmazeEpisodeId === ep.id) ||
        prior?.action === "exclude" && prior.revision === revision
      ) continue;
      evidence.push(ep, prior);
      lines.push(
        (prior ? "Reopened · " : "") + "Guide " + ep.id + " · S" + ep.season + " E" + ep.number +
          " · " + ep.name + " · " + (ep.airdate ?? "?"),
        revision,
      );
      const hits = rows.filter((r) =>
        r.seasonNumber === ep.season && r.episodeNumber === ep.number &&
        (r.tvmazeSeriesId === show.id ||
          !r.tvmazeSeriesId && tracked.tmdbId &&
            (r.showTmdbId === tracked.tmdbId || r.seriesCatalogId === tracked.tmdbId))
      );
      if (hits.length === 1 && ep.season && ep.number && !hits[0].tvmazeEpisodeId) {
        const row = hits[0], match = episodeCatalogId(row);
        lines.push("Catalog e-" + match + " · " + row.episodeTitle + " · " + row.airDate);
        offer("Link " + ep.id + " to e-" + match, {
          kind: "link",
          candidate: ep.id,
          match,
          revision: comparisonRevision(show, tracked.tmdbId, ep, catalogEpisodeRevision(row)),
        });
      }
      offer("Exclude " + ep.id + " for this revision", {
        kind: "exclude",
        candidate: ep.id,
        revision,
      });
    }
    return finish();
  }
  const rows = await collectionRows(ctx, { subject: target });
  if (rows.length !== 1) {
    lines.push("Identity changed · inspect catalog");
    return finish();
  }
  const row = rows[0], at = String(row.transferredAt);
  const root = ctx.globalArgs.libraryRoot!;
  lines.push(
    String(
      row.showName
        ? row.showName + " · S" + row.seasonNumber + " E" + row.episodeNumber
        : row.title,
    ),
    String(row.status),
  );
  const history = (await ctx.readModelData("pipeline", "deliveryReceipt")).filter((r) =>
    r.attributes.item === target
  );
  const records = history.map((r) => ({
    name: r.name,
    receipt: ReceiptSchema.parse(r.attributes.receipt),
    manifest: TransferSchema.parse(r.attributes.manifest),
  }));
  for (const { receipt: r, manifest: m } of records) {
    lines.push("Receipt " + r.verifiedAt, "Manifest " + r.manifestSha256);
    for (const e of m.entries) {
      lines.push(
        "Library / " + m.libraryRelativeDir + "/" + e.relativePath,
        e.bytes + " bytes",
        e.sha256,
      );
    }
  }
  if (target.startsWith("e-")) {
    lines.push("Wrong episode? Review identity · escalate to operator. Keep the file.");
  }
  if (!row.transferredAt) {
    if (row.status === "downloading") {
      const key = "transfer-health-" + (target.startsWith("m-") ? "movie-" : "episode-") +
        target.slice(2);
      const observation = (await ctx.readModelData("pipeline", "transferObservation")).find((r) =>
        r.name === key
      );
      const health = TransferObservation.safeParse(observation?.attributes).data;
      if (health && health.sample.hash === String(row.infoHash).toLowerCase()) {
        const { sample: s } = health, n = s.native, age = Date.now() - s.observedAt;
        lines.push("Release " + s.hash, "Observed " + new Date(s.observedAt).toISOString());
        for (const t of health.transitions ?? []) {
          lines.push(
            new Date(t.at).toISOString() + " · " + t.state + (t.block ? " · " + t.block : ""),
          );
        }
        if (n?.recovery === "isolated") {
          lines.push("Operator inspection required · interrupted probe");
        }
        if (n?.ownerPause) lines.push("Paused by owner " + n.ownerPause);
        if (
          n && !n.block && !n.recovery && s.networkReady && age >= 0 && age <= 15000 &&
          z.uuid().safeParse(s.session).success && ["paused", "downloading"].includes(n.status)
        ) {
          evidence.push(s, observation?.version);
          const paused = n.status === "paused";
          if (paused && !n.ownerPause) lines.push("Pause origin unknown · check before resuming");
          offer(paused ? "Resume download" : "Pause download", {
            kind: paused ? "resume" : "pause",
            session: s.session,
            hash: s.hash,
          });
        }
      }
    }
    return finish();
  }
  let volume;
  try {
    volume = await fixtureVolume(ctx.repoDir);
  } catch {
    reading = {
      state: "offline",
      subject: target,
      verifiedAt: at,
      checkedAt: new Date().toISOString(),
    };
    lines.push("Storage offline · no proof of absence");
    return finish();
  }
  const current = records.filter((r) => r.receipt.verifiedAt === at);
  const ordinal = Array.isArray(row.previousDeliveries) ? row.previousDeliveries.length + 1 : 1;
  const receiptKey = target.startsWith("m-") ? target.slice(2) : target;
  if (
    current.length !== 1 || current[0].manifest.key !== receiptKey ||
    current[0].receipt.key !== receiptKey ||
    current[0].manifest.totalBytes !== row.bytes ||
    current[0].name !== "delivery-" + target + "-" + ordinal + "-" + row.sha256 ||
    current[0].receipt.manifestSha256 !== row.sha256 ||
    current[0].manifest.aggregateSha256 !== row.sha256 ||
    current[0].receipt.totalBytes !== row.bytes || current[0].receipt.destination !== row.remotePath
  ) {
    lines.push("Receipt conflict · hold for operator");
    return finish();
  }
  const pending = (await ctx.readModelData("archives", "request")).some(({ attributes: a }) =>
    ["running", "queued", "needs-review"].includes(String(a.status)) && Array.isArray(a.targets) &&
    a.targets.some((t) => t.key === target && t.transferredAt === at)
  );
  if (pending) {
    lines.push("Removal pending · reconcile archive status");
    return finish();
  }
  // A reported release remains on disk. Check its bytes for removal, never for fulfillment.
  const check = await inspectDelivery(ctx, root, { ...row, wrongDeliveryHash: null }, {
    subject: target,
    verifiedAt: at,
  });
  if (!row.wrongDeliveryHash) reading = check;
  lines.push("Copy · " + check.state);
  evidence.push(volume, row, check.state, check.revision);
  if (row.wrongDeliveryHash) lines.push("Reported · replacement waiting for removal");
  const restore = { volume, at, sha: String(row.sha256) };
  if (check.state === "absent" && check.revision && !row.wrongDeliveryHash) {
    offer("Get missing copy", {
      kind: "restore",
      ...restore,
      absence: { verifiedAt: at, revision: check.revision },
    });
  }
  if (check.state === "archived" && !row.wrongDeliveryHash) {
    offer("Get archived copy", { kind: "restore", ...restore });
  }
  if (await fixtureVolume(ctx.repoDir) !== volume) throw Error("Library changed during review");
  if (check.state !== "present") return finish();
  const hash = String(row.infoHash).toLowerCase();
  if (target.startsWith("m-") && !row.wrongDeliveryHash && /^[a-f0-9]{40}$/.test(hash)) {
    const requests = (await ctx.readModelData("requests", "request")).map((r) =>
      RequestSchema.parse(r.attributes)
    ).filter((r) =>
      !r.discovery && !r.copySelection && r.intent.selection.scope === "movie" &&
      r.targets?.length === 1 && targetKey(r.targets[0]) === target
    );
    if (requests.length === 1) {
      const requestId = requests[0].id;
      evidence.push(requests[0]);
      lines.push(
        "Named request " + requestId,
        "Release " + hash,
        "Reporting keeps the file and receipt. Replacement waits for separate removal.",
      );
      offer("Report wrong release", {
        kind: "report",
        hash,
        requestId,
        delivery: { key: target, at, sha256: String(row.sha256) },
      });
    }
  }
  const preview = await previewArchive(
    {
      ...ctx,
      readModelData: ctx.readModelData.bind(ctx),
      globalArgs: { ...ctx.globalArgs, files: "media-files" },
    },
    SubmitArgs.parse({
      owner: c.key,
      dryRun: true,
      verify: true,
      catalogSelection: { subject: target },
    }),
  );
  const files = preview.files, manifest = current[0].manifest;
  if (
    files.length && files.length === manifest.entries.length && files.every((f, i) => {
      const e = manifest.entries[i];
      return f.key === target && f.transferredAt === at && f.manifestSha256 === row.sha256 &&
        f.path === join(String(row.remotePath), e.relativePath) && f.bytes === e.bytes &&
        f.currentSha256 === e.sha256;
    })
  ) {
    try {
      for (const f of files) {
        evidence.push(await checkExport(ctx.repoDir, f.path, f.bytes, f.currentSha256, ctx.signal));
      }
      lines.push("Independent export checked · remove only these " + files.length + " files");
      for (const f of files) {
        lines.push(
          f.path.slice(root.length + 1),
          f.bytes + " bytes · recorded and current SHA-256",
          f.currentSha256,
        );
      }
      lines.push(
        "Total " + manifest.totalBytes + " bytes · keep history. Removed files stay removed.",
      );
      offer("Remove local copy", { kind: "remove", files, volume });
    } catch {
      lines.push("Removal blocked · export and verify the files first");
    }
  }
  await fixtureVolume(ctx.repoDir);
  return finish();
}
