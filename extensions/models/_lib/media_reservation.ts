import { z } from "npm:zod@4.5.1";
import { Desk } from "./curator.ts";
import { weekStart } from "./release_feed.ts";
import { capacity, Guard, guardedCapacity, volume } from "./reservations.ts";
import { acquisitionId, allowed, choices, Hash, Subject } from "./release_choice.ts";
import { episodeCatalogId, movieCatalogId } from "./catalog_identity.ts";
import { assertLease, type Runtime } from "./runtime.ts";
import { ReleaseSwitch } from "./switch_release.ts";
import { compareHunt, Search } from "./hunt.ts";
import { installedChoice } from "./release_choice.ts";
import { bound, fixtureBinding } from "./terminal_command.ts";
import type { HuntSettings } from "./hunt_review.ts";

const bytes = z.int().nonnegative();
const Source = z.enum(["direct", "brief", "digital", "feed"]);
export const Limits = z.object({
  count: bytes,
  weekly: bytes,
  film: bytes.positive(),
  regional: bytes,
});
export const Demand = z.object({
  attempt: z.uuid(),
  target: Subject,
  source: Source,
  region: z.string().length(2).optional(),
  estimate: bytes.positive(),
  retry: z.uuid().optional(),
});
const Charge = Demand.extend({
  week: z.iso.date(),
  reserved: bytes,
  actual: bytes.optional(),
  uncertain: z.boolean(),
  requestId: z.string().optional(),
  rule: z.uuid().optional(),
  guard: Guard.optional(),
});
type Charge = z.infer<typeof Charge>;
const Decision = z.enum([
  "reserved",
  "shared",
  "count",
  "bytes",
  "regional",
  "unknown",
  "conflict",
]);
export const Account = z.object({
  charges: z.array(Charge),
  decisions: z.array(Demand.extend({ decision: Decision })),
});
export type Account = z.infer<typeof Account>;

// The caller owns the requests lock and supplies canonical demand and trusted ceilings.
// A decision is accounting evidence only. It never authorizes a provider call.
export function reserveDemand(
  book: Account,
  d: z.infer<typeof Demand>,
  limits: z.infer<typeof Limits>,
  today: Date,
) {
  const week = weekStart(today);
  const prior = book.decisions.find((x) => x.attempt === d.attempt);
  if (prior) {
    return JSON.stringify(Demand.parse(prior)) === JSON.stringify(Demand.parse(d))
      ? prior.decision
      : "conflict";
  }
  const finish = (decision: z.infer<typeof Decision>) => {
    book.decisions.push({ ...d, decision });
    return decision;
  };
  if (book.charges.some((x) => x.uncertain)) return finish("unknown");
  const existing = book.charges.filter((x) => x.target === d.target);
  if (!d.retry && existing.length) return finish("shared");
  const last = existing.at(-1);
  if (
    d.retry &&
    (!last || last.attempt !== d.retry || last.actual === undefined || last.source !== d.source ||
      last.region !== d.region)
  ) {
    return finish("conflict");
  }
  const auto = d.source !== "direct", reserved = auto ? limits.film : d.estimate;
  if (auto) {
    const active = book.charges.filter((x) =>
      x.source !== "direct" && (x.week === week || x.actual === undefined)
    );
    const slots = new Set(active.map((x) => x.target));
    if (!slots.has(d.target) && slots.size >= limits.count) return finish("count");
    if (
      d.region && !active.some((x) => x.target === d.target && x.region === d.region) &&
      new Set(active.filter((x) => x.region === d.region).map((x) => x.target)).size >=
        limits.regional
    ) return finish("regional");
    let left = limits.weekly;
    for (const x of active) left -= x.actual ?? x.reserved;
    if (d.estimate > reserved || reserved > left) return finish("bytes");
  }
  book.charges.push({ ...d, reserved, week, uncertain: false });
  return finish("reserved");
}

export function settle(book: Account, attempt: string, actual: number | undefined) {
  const c = book.charges.find((x) => x.attempt === attempt);
  if (!c || c.actual !== undefined && c.actual !== actual) throw Error("Different settlement");
  if (actual === undefined || !bytes.safeParse(actual).success || actual > c.reserved) {
    c.uncertain = true;
    return;
  }
  c.actual = actual;
  c.uncertain = false;
}

const Space = z.object({
  target: Subject,
  hash: Hash,
  acquisition: z.string(),
  owner: z.uuid(),
  stage: bytes,
  copy: bytes,
  scratch: bytes,
  phase: z.enum(["adding", "active", "publishing", "complete"]),
});
export const Ledger = z.object({ space: Space.array(), account: Account, desk: Desk.optional() });
// Pending admissions still need room before the add creates a space record.
// Never refund an unresolved or retained transfer based on expected cleanup.
export function outstanding(state: z.infer<typeof Ledger>) {
  const live = state.space.filter((x) => x.phase !== "complete");
  const waiting = state.account.charges.filter((c) =>
    c.requestId && c.actual === undefined &&
    !live.some((x) => x.target === c.target)
  );
  return [
    ...live,
    ...waiting.map((c) => ({
      stage: c.reserved,
      copy: c.reserved,
      scratch: 1048576,
      phase: "waiting",
    })),
  ];
}
const Items = z.array(z.object({ target: Subject, hash: Hash.optional(), total: bytes.optional() }))
  .min(1).max(500);
export const Reserve = z.object({
  operation: z.enum(["forecast", "add", "deliver", "check", "complete"]),
  owner: z.uuid().optional(),
  attempt: z.uuid().optional(),
  items: Items.optional(),
});
const Action = z.union([
  z.object({ operation: z.literal("forecast"), attempt: z.uuid() }),
  z.object({
    owner: z.uuid(),
    operation: z.enum(["add", "deliver", "check", "complete"]),
    items: Items,
  }),
]);
type Context = Runtime & {
  globalArgs: {
    movies: string;
    episodes: string;
    huntSettings?: z.infer<typeof HuntSettings>;
    libraryRoot?: string;
    storage?: unknown;
  };
  readResource(name: string): Promise<Record<string, unknown> | null>;
};
export async function ledger(ctx: Pick<Context, "readResource">) {
  return Ledger.parse(
    await ctx.readResource("media-reservations") ??
      { space: [], account: { charges: [], decisions: [] } },
  );
}
export async function reserveMedia(input: z.infer<typeof Reserve>, ctx: Context) {
  const a = Action.parse(input);
  const g = ctx.globalArgs, s = g.huntSettings;
  if (
    !s || g.storage || g.libraryRoot !== ctx.repoDir + "/payload/library" ||
    s.staging !== ctx.repoDir + "/payload/downloads"
  ) {
    throw Error("Requires isolated fixture storage");
  }
  if (a.operation !== "forecast") await assertLease(ctx.repoDir, a.owner);
  const state = await ledger(ctx);
  if (a.operation === "forecast") {
    await fixtureBinding(ctx.repoDir);
    const f = s.forecast;
    const bids = f?.bids.filter((d) => d.attempt === a.attempt);
    if (!f || f.paused || Date.now() >= Date.parse(f.expires) || bids?.length !== 1) {
      throw Error("Forecast unavailable");
    }
    reserveDemand(state.account, bids[0], f.limits, new Date());
    return {
      dataHandles: [
        await ctx.writeResource("reservation", "media-reservations", Ledger.parse(state)),
      ],
    };
  }
  const rows = new Map<string, Record<string, unknown>>();
  for (const [name, kind] of [[g.movies, "movie"], [g.episodes, "episode"]] as const) {
    for (const { attributes: r } of await ctx.readModelData(name, kind)) {
      const key = kind === "movie" ? "m-" + movieCatalogId(r) : "e-" + episodeCatalogId(r);
      if (rows.has(key)) throw Error("Duplicate reservation identity");
      rows.set(key, r);
    }
  }
  const switches = (await ctx.readModelData("pipeline", "releaseSwitch")).map((x) =>
    ReleaseSwitch.parse(x.attributes)
  )
    .filter((j) => !["committed", "cancelled"].includes(j.phase));
  const pins = await choices(ctx);
  const evidence = await ctx.readModelData("fixture", "evidence");
  for (const x of state.space) {
    const r = rows.get(x.target);
    if (!r || x.hash !== r.infoHash || x.acquisition !== acquisitionId(x.target, r)) continue;
    if (r.transferredAt && r.sha256 && r.remotePath) x.phase = "complete";
    else if (
      x.phase === "adding" &&
      ["downloading", "seeding", "seed-stopped", "transfer-ready"].includes(String(r.status))
    ) x.phase = "active";
  }
  const finished = [];
  const unresolved = state.space.some((x) => x.phase === "adding");
  const seen = new Set<string>();
  for (const { target, hash, total } of a.items) {
    const r = rows.get(target);
    if (!r || seen.has(target)) throw Error("Ambiguous reservation");
    seen.add(target);
    const acquisition = acquisitionId(target, r);
    const live = state.space.filter((x) => x.phase !== "complete");
    const pin = pins.get(target), journal = switches.find((x) => x.key === target);
    const policy = target.startsWith("m-") ? s.policies.movie : s.policies.episode;
    const previous = live.find((x) => x.target === target && x.acquisition === acquisition);
    if (a.operation === "complete") {
      if (!r.transferredAt || !r.remotePath || !r.sha256) throw Error("Verify catalog delivery");
      const receipts = await ctx.readModelData("pipeline", "deliveryReceipt");
      const matching = receipts.filter((x) => {
        const receipt = x.attributes.receipt as Record<string, unknown>;
        return x.attributes.item === target && receipt?.verifiedAt === r.transferredAt &&
          receipt.manifestSha256 === r.sha256 && receipt.destination === r.remotePath &&
          receipt.totalBytes === r.bytes;
      });
      if (matching.length !== 1) throw Error("Delivery receipt changed");
      for (const charge of state.account.charges) {
        if (
          charge.target === target &&
          (charge.requestId || charge.source === "digital" || charge.source === "feed") &&
          charge.actual === undefined
        ) {
          if (charge.requestId) {
            const linked = await ctx.readResource("request-" + charge.requestId);
            if (!linked || linked.id !== charge.requestId) throw Error("Check reservation link");
          }
          settle(state.account, charge.attempt, bytes.parse(r.bytes));
        }
      }
      if (pin?.acquisition === acquisition && pin.candidate?.infoHash === r.infoHash) {
        finished.push({ ...pin, mode: "automatic" });
      }
      continue;
    }
    const guarded = state.account.charges.find((c) =>
      c.target === target && c.rule && c.actual === undefined
    );
    if (guarded) {
      const request = guarded.requestId && await ctx.readResource("request-" + guarded.requestId);
      if (
        !guarded.guard || guarded.uncertain || (a.operation === "deliver" && !previous) ||
        !request || request.id !== guarded.requestId ||
        !bytes.positive().max(guarded.reserved).safeParse(
          a.operation === "deliver" ? total : journal?.candidate.sizeBytes ?? r.bytes,
        ).success
      ) {
        throw Error("Hold · automatic charge or byte limit");
      }
    }
    if (a.operation === "deliver") {
      if (
        !total || !["transfer-ready", "transferred"].includes(String(r.status)) ||
        previous && (previous.hash !== r.infoHash || total > previous.copy)
      ) throw Error("Hold publication · check manifest and reservation");
      const publication = Space.parse({
        target,
        acquisition,
        hash: r.infoHash,
        owner: a.owner,
        stage: 0,
        copy: total,
        scratch: 1048576,
        phase: "publishing",
      });
      if (previous) Object.assign(previous, publication);
      else state.space.push(publication);
      continue;
    }
    if (
      !hash || unresolved || live.some((x) => x.hash === hash) ||
      [...rows].some(([k, x]) => k !== target && String(x.infoHash).toLowerCase() === hash) ||
      [...pins].some(([k, x]) => k !== target && x.candidate?.infoHash === hash) ||
      switches.some((j) => j.key !== target && [j.oldHash, j.candidate.infoHash].includes(hash))
    ) throw Error("Hold · unresolved or shared add");
    if (
      journal
        ? journal.candidate.infoHash !== hash || journal.oldHash !== r.infoHash ||
          r.status !== "downloading" ||
          a.operation === "add" && journal.phase !== "adding"
        : r.status !== "selected" || r.infoHash !== hash
    ) {
      throw Error("Selection changed");
    }
    if (pin) {
      const edition = Search.parse(
        evidence.find((x) =>
          x.name ===
            (pin.actor === "terminal-owner" ? "comparison-" + pin.edition : "hunt-" + target)
        )?.attributes,
      );
      const match = compareHunt(edition, r, policy, new Set()).rows.find((x) =>
        x.infoHash === hash
      );
      const c = pin.candidate;
      if (
        !c || !allowed(pin, r, policy) || !(pin.actor === "terminal-owner"
          ? installedChoice(pin, s.installation)
          : await bound(ctx.repoDir, pin)) ||
        c.infoHash !== hash ||
        pin.mode !== (journal ? "switch" : "choose") || edition.target !== target ||
        edition.edition !== pin.edition ||
        !match || match.reasons.length || match.name !== c.name ||
        match.sizeBytes !== c.sizeBytes ||
        match.source !== c.source || match.seeders !== c.seeders
      ) {
        throw Error("Hold · review release again");
      }
    }
    if (previous && !journal) throw Error("Hold · resolve prior submission");
    const n = bytes.positive().max(policy.maxSizeBytes).parse(
      journal?.candidate.sizeBytes ?? r.bytes,
    );
    const reservation = Space.parse({
      target,
      acquisition,
      hash,
      owner: a.owner,
      stage: n,
      copy: n,
      scratch: 1048576,
      phase: "adding",
    });
    if (previous && journal && previous.hash === journal.oldHash) {
      Object.assign(previous, reservation);
    } else state.space.push(reservation);
  }
  const live = state.space.filter((x) => x.phase !== "complete");
  const sum = (field: "stage" | "copy" | "scratch") =>
    live.reduce((a, b) => bytes.parse(a + b[field]), 0);
  const devices = capacity(
    await volume(s.staging, s.floor),
    await volume(g.libraryRoot, s.floor),
    sum("stage"),
    sum("copy"),
    sum("scratch"),
  );
  if (a.operation !== "complete" && devices.some((d) => d.shortfall)) {
    throw Error("Hold · insufficient space to verify safely");
  }
  if (a.operation !== "complete") {
    for (const c of state.account.charges) {
      if (
        !c.rule || c.actual !== undefined || !c.guard || !a.items.some((i) => i.target === c.target)
      ) continue;
      const hold = await guardedCapacity(
        s.staging,
        g.libraryRoot,
        { ...c.guard, floor: Math.max(s.floor, c.guard.floor) },
        outstanding(state),
        0,
      );
      if (hold) throw Error(hold);
    }
  }
  await assertLease(ctx.repoDir, a.owner);
  for (const pin of finished) {
    await ctx.writeResource("releaseChoice", "release-choice-" + pin.target, pin);
  }
  return {
    dataHandles: a.operation === "check"
      ? []
      : [await ctx.writeResource("reservation", "media-reservations", Ledger.parse(state))],
  };
}
