import { accountLegacy } from "./curator_account.ts";
import { z } from "npm:zod@4.5.1";
import {
  Brief,
  type BriefRun,
  BriefSettings,
  contradicts,
  digest,
  rank,
  sameMovie,
} from "./briefs.ts";
import {
  changeTaste,
  CuratorPolicy,
  Desk,
  different,
  firstFriday,
  Grant,
  occurrence,
  ranked,
  reconcileWeek,
  reserveCost,
  scheduled,
  settleCost,
  suggestion,
} from "./curator.ts";
import { alternatives, december, fridayNow, samples, zone } from "./curator_fixture.ts";
import { Ledger, ledger, outstanding, reserveDemand } from "./media_reservation.ts";
import {
  bound,
  commandDigest,
  commandName,
  fixtureBinding,
  type Intake,
  Journal,
} from "./terminal_command.ts";
import { type HuntSettings, inspectHunt } from "./hunt_review.ts";
import { Choice } from "./release_choice.ts";
import { requestId, RequestSchema, ResolutionSchema } from "./requests.ts";
import { messageId, messageKey } from "./inbox.ts";
import type { Runtime } from "./runtime.ts";
import { capacity, guardedCapacity, volume } from "./reservations.ts";
import { weekStart } from "./release_feed.ts";

export const CuratorSettings = z.strictObject({
  discovery: z.string().default("movie-discovery"),
  policy: CuratorPolicy,
  regional: z.int().nonnegative(),
  region: z.string().length(2),
  enabled: z.boolean(),
  feeds: z.string().array().max(8),
});
type Context = Runtime & {
  globalArgs: {
    curator?: z.infer<typeof CuratorSettings>;
    huntSettings?: z.infer<typeof HuntSettings>;
    libraryRoot?: string;
    storage?: unknown;
    movies: string;
    episodes: string;
  };
  readResource(name: string): Promise<Record<string, unknown> | null>;
};
type Command = Extract<Intake, { op: "curator.compose" | "curator.review" | "curator.apply" }>;
type Apply = Extract<Command, { op: "curator.apply" }>;
const stamp = () => new Date().toISOString();
const settings = BriefSettings.parse({
  text: "One mystery like The Snow Line every Friday",
  cadence: "friday",
  timezone: zone,
  region: "US",
  genres: ["Mystery"],
  limit: 1,
});
const quota = "Suggestions only · storage quota unproven";
const retention =
  "Forget removes active features. Earlier conversations, Swamp versions, exports and backups can retain words. Explicit examples need a rule edit.";
const subject = (n?: number) => "m-" + n;
export async function curate(
  ctx: Context,
  c: Command,
  idle: boolean,
  accept: (key: string, resolution: string, text: string, id: string) => Promise<void>,
  queue: (brief: z.infer<typeof Brief>, key: string) => Promise<void>,
) {
  const { curator: cfg, huntSettings: h, libraryRoot } = ctx.globalArgs;
  if (
    !cfg || !h || ctx.globalArgs.storage || libraryRoot !== ctx.repoDir + "/payload/library" ||
    h.staging !== ctx.repoDir + "/payload/downloads" || !await bound(ctx.repoDir, c)
  ) throw Error("Private curator fixture required");
  const load = async (key: string) => {
    const row = await ctx.readResource(commandName(key));
    if (!row) return;
    const j = Journal.parse(row);
    if (
      j.command.key !== key || !await bound(ctx.repoDir, j.command) ||
      commandDigest(j.command) !== j.digest
    ) throw Error("Ambiguous history");
    return j;
  };
  const prior = await load(c.key), hash = commandDigest(c);
  if (prior && prior.digest !== hash) throw Error("Command conflict");
  const save = async (fields: Partial<Journal>) => ({
    dataHandles: [
      await ctx.writeResource(
        "terminalCommand",
        commandName(c.key),
        Journal.parse({
          command: c,
          digest: hash,
          at: prior?.at ?? stamp(),
          actor: "terminal",
          provenance: "deterministic",
          ...fields,
        }),
      ),
    ],
  });
  if (prior && prior.state !== "reserved") return { dataHandles: [] };
  const reject = (outcome: string) => save({ state: "rejected", reason: "changed", outcome });
  const state = await ledger(ctx), desk = state.desk ??= Desk.parse({});
  const persist = () => ctx.writeResource("reservation", "media-reservations", Ledger.parse(state));
  const done = desk.decisions.find((d) => d.key === c.key);
  if (done) return save({ state: "accepted", outcome: done.action, requestId: done.requestId });
  if (
    c.op === "curator.apply" &&
    desk.decisions.some((d) => d.review === c.review && d.slot === c.ifMatch)
  ) return reject("Already decided");
  const original = c.op === "curator.apply" ? await load(c.review) : undefined;
  const review = c.op === "curator.apply" ? original?.command : c;
  if (!review || review.op !== "curator.review" && review.op !== "curator.compose") {
    return reject("Unknown review");
  }
  const section = review.op === "curator.compose" ? "plan" : review.section;
  const turn = review.op === "curator.compose" ? review.key : original?.turn ?? desk.latest;
  const composed = turn === review.key ? review : turn ? (await load(turn))?.command : undefined;
  const input = composed?.op === "curator.compose" ? composed.input : undefined;
  const lines: string[] = [], choices: string[] = [], slots: string[] = [];
  const effects: Array<(a: Apply) => Promise<string | undefined> | void> = [];
  function offer(label: string, binding: unknown, effect: typeof effects[number]) {
    choices.push(label);
    slots.push(digest([section, label, binding]));
    effects.push(effect);
  }
  const policy = cfg.policy, rule = desk.rules.at(-1);
  const now = policy.automatic && section !== "lineup" ? new Date() : fridayNow;
  const movies = (await ctx.readModelData(ctx.globalArgs.movies, "movie")).map((x) => x.attributes);
  const requests = (await ctx.readModelData("requests", "request")).map((x) =>
    RequestSchema.parse(x.attributes)
  );
  const film = Math.min(policy.filmBytes, h.policies.movie.maxSizeBytes, 4 * 2 ** 30);
  const accounted = await accountLegacy(
    ctx,
    state.account,
    c.installation,
    cfg.discovery,
    movies,
    requests,
    now,
    film,
  );
  if (accounted.changed) await persist();
  const floor = Math.max(h.floor, policy.guard.floor);
  const legacy = (await ctx.readModelData("requests", "brief")).map((x) =>
    Brief.parse(x.attributes)
  ).filter((b) => b.settings.acquisition === "automatic").sort((a, b) => a.id.localeCompare(b.id));
  const sources = [
    { name: "Digital " + cfg.region + " · " + cfg.regional + "/week", enabled: cfg.enabled },
    ...cfg.feeds.map((name) => ({ name, enabled: cfg.enabled })),
    ...legacy.map((b) => ({
      name: b.id + " r" + b.revision + " · " + b.settings.limit + "/run",
      enabled: !b.paused,
    })),
  ];
  const terms = sources.map((x) =>
    digest([
      x,
      cfg,
      legacy,
      state.account.charges.filter((d) => d.source !== "direct"),
      accounted.ambiguous,
    ])
  );
  const conversion = digest(terms);
  const reviews = terms;
  const reviewed = terms.every((x) => desk.reviewed.includes(x));
  const live = state.account.charges.filter((x) =>
    x.source !== "direct" && (x.actual === undefined || x.week === weekStart(now))
  );
  const available = policy.common - new Set(live.map((x) => x.target)).size;
  const remaining = live.reduce((n, x) => n - (x.actual ?? x.reserved), policy.weeklyBytes);
  const regionalUsed = new Set(
    state.account.decisions.filter((d) =>
      d.region === cfg.region && ["reserved", "shared"].includes(d.decision) &&
      live.some((x) => x.target === d.target)
    ).map((d) => d.target),
  ).size;
  const commitments = (cfg.enabled ? Math.max(0, cfg.regional - regionalUsed) : 0) +
    legacy.reduce((n, b) => n + (b.paused ? 0 : b.settings.limit), 0) + 1;
  const fits = !accounted.ambiguous && available >= commitments &&
    Math.floor(remaining / film) >= commitments && !state.account.charges.some((x) => x.uncertain);
  let collection: string[] | undefined;
  if (section === "refine") {
    const seed = samples[0];
    if (
      !desk.taste.votes.some((v) =>
        v.target === subject(seed.tmdbId) && v.vote === "+" && v.evidence === digest([seed])
      )
    ) return reject("Review the seed first");
    const options = ranked(
      rank(samples, movies, { ...settings, maxMinutes: 89 }, "2026-12-18"),
      desk.taste,
    );
    const titles = options.filter(({ pick }) =>
      pick.eligible && !pick.local && pick.genres.length > 1 &&
      !requests.some((r) => sameMovie(pick, r.intent.media))
    );
    const visitor = samples[2];
    collection = [...titles.map((x) => subject(x.pick.tmdbId)), subject(visitor.tmdbId)];
    lines.push(
      "This search only · Like The Snow Line",
      "Mystery + a second genre · 89 min max",
      ...titles.map(({ pick, score }) =>
        pick.title + " · " + pick.genres.join("/") + " · " + pick.minutes + " min · score " +
        score!.total
      ),
      "The Visitor · two possible years · verify before including",
    );
  } else if (section === "legacy") {
    lines.push(
      "Review existing authority · stays unchanged",
      available + " shared slots · " + remaining + " bytes remaining",
      fits ? "Capacity fits" : "Insufficient capacity · suggestions only",
    );
    sources.forEach((x, i) => {
      const seen = desk.reviewed.includes(terms[i]);
      lines.push(
        (i + 1) + " " + x.name + (x.enabled ? " · enabled" : " · paused or disabled") +
          (seen ? " · reviewed" : ""),
      );
      if (!seen) {
        offer("Review source " + (i + 1), terms[i], () => {
          desk.reviewed.push(terms[i]);
        });
      }
    });
    offer("Decline conversion", conversion, () => {
      desk.reviewed = [];
    });
  } else if (section === "taste") {
    const target = review.op === "curator.review" ? review.target : undefined;
    const seed = samples.find((x) => subject(x.tmdbId) === target);
    if (!seed || seed.title === "The Visitor") {
      return reject("Check identity and genre evidence first");
    }
    const v = desk.taste.votes.find((x) => x.target === subject(seed.tmdbId));
    lines.push(
      "Taste r" + desk.taste.revision + " · " + seed.title + " " + (v?.vote ?? "no vote"),
      seed.genres.join(" / ") + " · Store " + seed.evidence[0].retrievedAt,
      ...desk.taste.votes.map((v) =>
        v.vote + " " + samples.find((s) => subject(s.tmdbId) === v.target)?.title + " · " + v.at
      ),
      "Used by " +
        (desk.rules.filter((x) => x.useTaste && x.status !== "revoked").map((x) =>
          "Friday r" + x.revision
        ).join(", ") || "no active rules"),
    );
    for (
      const { pick: p, score, missing } of ranked(
        rank(samples.filter((x) => [4002, 4005].includes(x.tmdbId!)), [], settings, "2026-12-18"),
        desk.taste,
      )
    ) {
      lines.push(
        p.title + " · " + p.genres.join("/") + " · " + p.minutes + " min · " +
          (score
            ? score.total + " = " + score.matched.length + " stated + " + score.votes + " votes"
            : "ineligible"),
        ...score?.seeds.map((x) => x.target + " " + x.shared.join(", ") + " " + x.points) ?? [],
        ...missing,
      );
    }
    lines.push("No watch history. Pass and removal leave taste alone.", retention);
    for (const a of ["+", "-", "undo", "forget", "clear"] as const) {
      if (
        a === "undo" && desk.taste.undo?.target !== subject(seed.tmdbId) || a === "forget" && !v
      ) continue;
      offer(a === "clear" ? "Forget all taste" : a + " " + seed.title, [
        seed,
        desk.taste,
        desk.rules,
      ], () => {
        if (changeTaste(desk.taste, seed, a, stamp()) && (a === "clear" || a === "forget")) {
          for (const g of desk.rules) {
            if (g.useTaste && g.status !== "revoked") {
              g.status = "paused";
              g.revision++;
            }
          }
        }
      });
    }
    offer("Prefer Fantasy", desk.taste, () => {
      desk.taste.preferences = ["Fantasy"];
      desk.taste.revision++;
    });
  } else if (section === "lineup") {
    const { picks, arrivals } = december();
    const w = reconcileWeek(now, zone, picks, arrivals);
    const blocked = (await ctx.readModelData("requests", "briefDecision")).filter((x) =>
      ["pass", "save", "get"].includes(String(x.attributes.decision))
    );
    const list = rank(alternatives, movies, settings, "2026-12-18").filter((p) =>
      !requests.some((r) => sameMovie(p, r.intent.media)) && !blocked.some((x) =>
        x.attributes.pick === p.id || x.attributes.subject === subject(p.tmdbId)
      ) && !movies.some((m) =>
        sameMovie(p, m) && m.wrongDeliveryHash
      )
    );
    const frozen = desk.edition;
    const edition = different(
      list,
      desk.taste,
      w.start,
      frozen?.week === w.start ? frozen.excluded : w.auto,
    );
    const next = different(list, desk.taste, w.start, [
      ...new Set([...edition.excluded, ...edition.titles]),
    ]);
    if (edition.titles.length) collection = edition.titles;
    const n = (source: string) => w.events.filter((x) => x.source === source).length;
    const reset = w.resetLocal;
    lines.push(
      "Different lineup · Dec 18, 2026 21:30 " + zone,
      "Picks " + w.start + " 00:00 UTC · digital " + n("digital") + " + feed " + n("feed") + " · " +
        w.auto.length + "/20 · scan closed",
      "Arrived " + w.local + " 00:00 EST · " + w.arrived.length + " current · " + w.both.length +
        " in both",
      w.earlier.length + " earlier · " + w.waiting.length + " waiting · Friday " + n("friday") +
        " shared · named " + n("named"),
      w.receipts + " receipts · " + w.unique + " distinct · " + w.removed + " removed",
      Math.max(0, policy.common - w.auto.length) + " automatic slots · no removals · " + quota,
      "Reset " + w.reset + " 00:00 UTC / " + reset.date + " " + reset.time + " " + reset.zone,
      "Eligible Monday · no run scheduled",
      edition.titles.length + " of 20" +
        (edition.titles.length < 20
          ? " · " + (20 - edition.titles.length) + " unfilled · Try other criteria"
          : ""),
      ...edition.titles.map((t, i) =>
        (i + 1) + "  " + alternatives.find((x) => subject(x.tmdbId) === t)?.title + " · " + t
      ),
      "Extra · first 2 × 4 GB · 8 GB maximum · expires " + reset.time + " EST",
      "Dated batch · first " + Math.min(policy.common, edition.titles.length) + " from " + w.reset +
        " UTC · recheck before use",
      ...desk.batches.map((b) =>
        b.kind + " · " + b.week + " · " + b.titles.length + " · " +
        (b.revoked ? "revoked" : b.kind === "draft" ? "draft" : "held")
      ),
    );
    const snapshot = [
      edition,
      list,
      desk.batches,
      policy,
      conversion,
      film,
      remaining,
      state.space,
    ];
    offer("Save different lineup", snapshot, () => {
      desk.edition = edition;
    });
    for (const b of desk.batches) {
      if (b.kind !== "draft" && !b.revoked && !b.used) {
        offer("Revoke " + b.kind + " " + b.week, [b], () => {
          b.revoked = true;
        });
      }
    }
    if (desk.edition && next.titles.length) {
      offer("Reshuffle again", snapshot, () => {
        desk.edition = next;
      });
    }
    for (const kind of ["draft", "dated", "extra"] as const) {
      if (
        kind !== "draft" &&
          (!policy.reviews || accounted.ambiguous || desk.pending ||
            state.account.charges.some((c) => c.uncertain)) ||
        desk.batches.some((b) => b.kind === kind && b.edition === edition.revision) ||
        !edition.titles.length
      ) continue;
      if (
        kind === "extra" &&
        (edition.titles.length < 2 || film < 4e9 || remaining < 8e9 ||
          desk.batches.some((b) => b.kind === "extra" && b.week === w.start))
      ) continue;
      offer(
        kind === "draft"
          ? "Keep for Monday"
          : kind === "dated"
          ? "Authorize dated batch · held"
          : "Extra this week · held",
        snapshot,
        (a) => {
          desk.edition = edition;
          desk.batches.push({
            owner: "terminal",
            installation: a.installation,
            generation: a.generation,
            policy: digest([policy, film, floor, conversion]),
            revoked: false,
            key: a.key,
            edition: edition.revision,
            kind,
            week: kind === "extra" ? w.start : w.reset,
            titles: edition.titles.slice(
              0,
              kind === "extra" ? 2 : kind === "draft" ? 20 : policy.common,
            ),
            filmBytes: kind === "extra" ? 4e9 : film,
            used: false,
          });
        },
      );
    }
  } else if (section === "friday") {
    const first = firstFriday(now, zone);
    const terms = {
      owner: "terminal",
      installation: c.installation,
      generation: c.generation,
      settings,
      first,
      time: "10:00",
      sources: ["Store"],
      useTaste: true,
      tasteRevision: desk.taste.revision,
      seed: "m-4001",
      shared: policy.common,
      regional: cfg.regional,
      weekly: 1,
      filmBytes: film,
      weekBytes: policy.weeklyBytes,
      floor,
      modelMicros: policy.modelMicros,
      perCall: policy.perCall,
      conversion,
    };
    lines.push(
      "Friday · " + (rule ? rule.status + " r" + rule.revision : "no grant"),
      "Like The Snow Line · Mystery · US · Store · taste r" + desk.taste.revision,
      "One per Friday and week · " + first + " 10:00 " + zone,
      "Until paused · under 90 minutes was this search only",
      film + " bytes per film · " + policy.weeklyBytes + " weekly",
      policy.common + " shared · regional " + cfg.regional + " · keep " + floor + " bytes free",
      "Model " + policy.modelMicros + " µ weekly · " + policy.perCall + " per call · no removal",
      quota,
      !policy.reviews
        ? "New grants disabled"
        : !reviewed
        ? "Review each legacy source first"
        : !fits
        ? "Insufficient shared capacity"
        : "Legacy review complete",
    );
    const guard = { ...policy.guard, floor };
    const configuration = digest([cfg, h, legacy]);
    const pressure = policy.automatic
      ? await guardedCapacity(h.staging, libraryRoot, guard, outstanding(state), film)
      : quota;
    if (policy.automatic) {
      lines[7] = pressure ?? "Local fixture · best-effort free space checks";
      lines.push(
        "Safety buffer " + guard.buffer + " bytes · up to " + guard.parallel + " at once",
        "First automatic pick now, then Fridays · one total per UTC week",
      );
    }
    const binding = [terms, rule, reviewed, fits, policy, configuration, pressure];
    if (rule) {
      lines.push(
        "Existing rule · " + (rule.useTaste ? "uses taste" : "no taste") + " · " + rule.filmBytes +
          " bytes each · " + rule.weekBytes + " weekly",
      );
    }
    if (!rule || rule.status === "revoked") {
      offer("Save suggestions only", binding, (a) => {
        desk.rules.push(Grant.parse({ ...terms, rule: a.key, revision: 1, status: "suggestions" }));
      });
    }
    if (
      policy.automatic && policy.reviews && reviewed && fits && !pressure &&
      cfg.discovery === "fixture" && cfg.enabled && cfg.region === "US" &&
      rule?.status !== "automatic" && !desk.pending
    ) {
      offer("Authorize Fridays + one now", binding, (a) => {
        if (rule && rule.status !== "revoked") {
          rule.status = "revoked";
          rule.revision++;
        }
        desk.rules.push(
          Grant.parse({
            ...terms,
            rule: a.key,
            revision: 1,
            status: "automatic",
            initial: stamp(),
            configuration,
            reviews,
            guard,
          }),
        );
      });
    }
    if (
      !policy.automatic && policy.reviews && fits && reviewed && (!rule || rule.status !== "held")
    ) {
      offer("Authorize Fridays · held", binding, (a) => {
        if (rule && rule.status !== "revoked") {
          rule.status = "revoked";
          rule.revision++;
        }
        desk.rules.push(Grant.parse({ ...terms, rule: a.key, revision: 1, status: "held" }));
      });
    }
    if (rule && rule.status !== "revoked") {
      if (rule.status !== "paused") {
        offer("Pause Fridays", binding, () => {
          rule.status = "paused";
          rule.revision++;
        });
      }
      offer("Revoke Fridays", binding, () => {
        rule.status = "revoked";
        rule.revision++;
      });
    }
    if (rule && rule.status !== "revoked" && rule.status !== "paused") {
      offer("Run now · suggestions", binding, async (a) => {
        await queue(suggestion({ ...rule, status: "suggestions" }, desk.taste, now), a.key);
        return undefined;
      });
    }
    const availablePicks = rank(alternatives, movies, settings, "2026-12-18").filter((p) =>
      p.eligible && !p.local && !requests.some((r) => sameMovie(p, r.intent.media))
    );
    const sample = rule?.useTaste ? ranked(availablePicks, desk.taste)[0]?.pick : availablePicks[0];
    lines.push("Run now · suggestion only · " + (sample?.title ?? "no eligible films"));
  } else {
    if (!input || !turn) return reject("Compose a selection first");
    if (c.op === "curator.compose" && input.seed && input.seed !== "m-4001") {
      return reject("Unknown seed");
    }
    const proposal = /\b(every friday|fridays)\b/i.test(input.text) && input.seed === "m-4001";
    const snow = samples[0];
    lines.push(
      "Saved for review · " + input.subjects.length + " marked · deterministic",
      input.text.slice(0, 200),
      "Seed " + (input.seed === subject(snow.tmdbId) ? snow.title : "none") + " · " +
        (input.short ? "89 min max" : "no time limit") + (input.second ? " · second genre" : "") +
        " · this search only",
      "Query " + input.query + " · filter " + input.filter + " · r" + input.revision,
    );
    for (const [i, target] of input.subjects.entries()) {
      const f = samples.find((x) => subject(x.tmdbId) === target);
      const tag = String.fromCharCode(65 + i);
      const slot = digest([turn, target, f]);
      const decided = desk.decisions.find((x) => x.slot === slot);
      if (!f || f.title === "The Visitor") {
        lines.push(
          tag + "  " +
            (f ? "The Visitor · 1978 or 2003? · unresolved" : target + " · check identity"),
        );
        continue;
      }
      lines.push(
        tag + "  " + f.title + " (" + f.year + ") · " + (decided?.action ?? "once"),
        "Store · " + f.genres.join("/") + " · " + (f.minutes ?? "?") + " min · " +
          f.evidence[0].retrievedAt,
      );
      if (decided || target !== "m-4002") continue;
      const rows = movies.filter((x) => sameMovie(f, x));
      const matching = requests.filter((x) =>
        x.intent.media.mediaKind === "movie" && sameMovie(f, x.intent.media)
      );
      const hunt = await inspectHunt(ctx, { ...c, op: "release.review", target, fresh: false }, h);
      if (
        rows.length !== 1 || rows[0].tmdbId !== f.tmdbId || rows[0].title !== f.title ||
        contradicts(f, rows[0]) || !hunt || hunt.hunt.blocker || hunt.hunt.current ||
        hunt.hunt.active || matching.length
      ) {
        lines.push("Check existing request, pin or identity");
        continue;
      }
      if (
        accounted.ambiguous || !idle || desk.pending ||
        state.account.charges.some((x) => x.uncertain || x.target === target)
      ) {
        lines.push("Reconcile existing demand first");
        continue;
      }
      if (input.short && (!f.minutes || f.minutes >= 90) || input.second && f.genres.length < 2) {
        lines.push("Outside this search");
        continue;
      }
      const estimate = 2576980378, live = state.space.filter((x) => x.phase !== "complete");
      if (
        estimate > h.policies.movie.maxSizeBytes ||
        capacity(
          await volume(h.staging, h.floor),
          await volume(libraryRoot, h.floor),
          live.reduce((n, x) => n + x.stage, estimate),
          live.reduce((n, x) => n + x.copy + x.scratch, estimate),
          1048576,
        ).some((x) => x.shortfall)
      ) {
        lines.push("Hold · insufficient space");
        continue;
      }
      lines.push("Hold for my choice · 2.4 GiB estimate · no automatic slot");
      offer("Get once · hold Radio Salt", [slot, hunt.hunt.ifMatch], async (a) => {
        const key = "curator/" + turn + "/" + target;
        const rid = requestId(messageKey(messageId("terminal", key)));
        if (
          reserveDemand(state.account, { attempt: a.key, target, source: "direct", estimate }, {
            count: policy.common,
            weekly: policy.weeklyBytes,
            film,
            regional: cfg.regional,
          }, new Date()) !== "reserved"
        ) throw Error("Check prior demand");
        const charge = state.account.charges.at(-1)!;
        charge.requestId = rid;
        charge.uncertain = true;
        desk.pending = {
          key: a.key,
          slot,
          turn,
          target,
          requestId: rid,
          choice: Choice.parse({
            actor: "terminal",
            key: a.key,
            installation: c.installation,
            generation: c.generation,
            target,
            mode: "hold",
            acquisition: hunt.hunt.acquisition,
            policy: hunt.hunt.policy,
            evidence: hunt.hunt.ifMatch,
            edition: hunt.hunt.edition,
            expires: hunt.hunt.expires,
            attempts: hunt.attempts,
          }),
        };
        await persist();
        await finish();
        return rid;
      });
    }
    if (proposal) {
      const slot = digest([turn, "friday"]);
      const decision = desk.decisions.find((d) => d.slot === slot);
      lines.push("C  Friday · " + (decision?.action ?? "Suggest 1 · review separately"));
      if (!decision && (!rule || rule.status === "revoked")) {
        offer("Save Friday suggestion", [slot, rule, policy, cfg], (a) => {
          desk.rules.push(Grant.parse({
            owner: "terminal",
            installation: c.installation,
            generation: c.generation,
            rule: a.key,
            revision: 1,
            status: "suggestions",
            settings,
            first: firstFriday(now, zone),
            time: "10:00",
            sources: ["Store"],
            useTaste: false,
            tasteRevision: 0,
            seed: "m-4001",
            shared: policy.common,
            regional: cfg.regional,
            weekly: 1,
            filmBytes: film,
            weekBytes: policy.weeklyBytes,
            floor,
            modelMicros: 0,
            perCall: 0,
            conversion,
          }));
        });
      }
    }
  }
  async function finish() {
    const p = desk.pending!;
    const existing = await ctx.readResource("release-choice-" + p.target);
    if (!await ctx.readResource("request-" + p.requestId)) {
      if (!idle || !await bound(ctx.repoDir, p.choice)) throw Error("Check ownership");
      if (existing && Choice.parse(existing).key !== p.key) throw Error("Choice changed");
      const fresh = await inspectHunt(ctx, {
        ...c,
        op: "release.review",
        target: p.target,
        fresh: false,
      }, h!);
      if (
        !fresh || fresh.hunt.blocker || fresh.hunt.active || fresh.hunt.claims.length ||
        fresh.hunt.policy !== p.choice.policy || fresh.hunt.acquisition !== p.choice.acquisition ||
        fresh.attempts !== p.choice.attempts ||
        (!existing && fresh.hunt.ifMatch !== p.choice.evidence) || requests.some((r) =>
          sameMovie(samples[1], r.intent.media)
        )
      ) throw Error("Review changed before acceptance");
      const row = movies.find((x) => x.tmdbId === 4002);
      if (
        !row || row.title !== "Radio Salt" || row.year !== 1986 ||
        !["wanted", "selected"].includes(String(row.status))
      ) throw Error("Reconcile identity");
      if (!existing) {
        await ctx.writeResource("releaseChoice", "release-choice-" + p.target, p.choice);
      }
      const media = { mediaKind: "movie", tmdbId: 4002, title: "Radio Salt", year: 1986 };
      await ctx.writeResource(
        "resolution",
        "resolution-" + p.key,
        ResolutionSchema.parse({
          resolutionId: p.key,
          mediaKind: "movie",
          query: media.title,
          year: media.year,
          checkedAt: stamp(),
          candidates: [media],
        }),
      );
    }
    await accept("curator/" + p.turn + "/" + p.target, p.key, "Get Radio Salt (1986)", p.requestId);
    state.account.charges.find((x) => x.attempt === p.key)!.uncertain = false;
    delete desk.pending;
  }
  if (c.op !== "curator.apply") {
    const library = {
      lines,
      choices,
      ifMatch: digest([lines, choices, slots]),
      expires: new Date(Date.now() + 120000).toISOString(),
    };
    const result = await save({ state: "review", library, slots, turn, collection });
    if (c.op === "curator.compose") {
      desk.latest = c.key;
      await persist();
    }
    return result;
  }
  const old = original?.library;
  if (!old || original?.state !== "review" || original.slots?.[c.choice] !== c.ifMatch) {
    return reject("Review changed");
  }
  let rid;
  if (desk.pending?.key === c.key) {
    rid = desk.pending.requestId;
    await finish();
  } else {
    if (desk.pending) return reject("Uncertain Get · reconcile first");
    const index = slots.indexOf(c.ifMatch);
    if (
      index < 0 || Date.parse(old.expires) <= Date.now() ||
      original.turn !== turn && section === "plan"
    ) {
      // Only compare server-generated Friday terms. Keep free text and film
      // evidence out of the rejection, and never send executable choices.
      if (section === "friday" && index < 0) {
        const changes = [
          ...old.lines.filter((line) => !lines.includes(line)).map((line) => "Was · " + line),
          ...lines.filter((line) => !old.lines.includes(line)).map((line) => "Now · " + line),
        ];
        if (!changes.length) changes.push("Rule binding changed");
        return save({
          state: "rejected",
          reason: "changed",
          outcome: "Friday changed · review again",
          changes,
        });
      }
      return reject("Changed or expired · review again");
    }
    await save({ state: "reserved" });
    rid = await effects[index](c);
  }
  const action = old.choices[c.choice];
  const slot = rid
    ? digest([original.turn, "m-4002", samples[1]])
    : section === "plan"
    ? digest([turn, "friday"])
    : c.ifMatch;
  desk.decisions.push({
    key: c.key,
    review: c.review,
    slot,
    action,
    requestId: rid || undefined,
    at: stamp(),
  });
  await persist();
  return save({ state: "accepted", outcome: action, requestId: rid || undefined });
}

// Only the requests writer may reserve this occurrence. A prior reservation is
// ambiguous until its exact durable request is found. No provider I/O here.
export async function authorizePick(
  ctx: Context,
  run: z.infer<typeof BriefRun>,
  target: string,
  requestId: string,
  attempt: string,
  now: Date,
) {
  const { curator: cfg, huntSettings: h, libraryRoot } = ctx.globalArgs;
  if (
    !cfg?.policy.automatic || cfg.discovery !== "fixture" || !cfg.policy.reviews || !h ||
    ctx.globalArgs.storage ||
    h.staging !== ctx.repoDir + "/payload/downloads" ||
    libraryRoot !== ctx.repoDir + "/payload/library" ||
    run.queuedBy !== "schedule" || run.brief.settings.acquisition !== "automatic" ||
    Date.parse(run.deadline) < +now
  ) return;
  const state = await ledger(ctx), desk = state.desk;
  const rule = desk?.rules.find((g) => g.rule === run.brief.id);
  if (
    !desk || !rule || desk.pending || !rule.guard || rule.status !== "automatic" ||
    rule.revision !== run.brief.revision || !await bound(ctx.repoDir, rule) ||
    occurrence(rule, now) !== run.occurrence || run.id !== digest([rule.rule, run.occurrence]) ||
    digest([scheduled(rule, desk.taste, now).settings]) !== digest([run.brief.settings]) ||
    desk.taste.revision !== run.brief.curator?.tasteRevision ||
    desk.taste.revision !== rule.tasteRevision || !desk.reviewed.length
  ) return;
  const legacy = (await ctx.readModelData("requests", "brief")).map((x) =>
    Brief.parse(x.attributes)
  )
    .filter((b) => b.settings.acquisition === "automatic").sort((a, b) => a.id.localeCompare(b.id));
  if (
    rule.configuration !== digest([cfg, h, legacy]) ||
    !rule.reviews?.length || digest(rule.reviews) !== rule.conversion ||
    !rule.reviews.every((key) => desk.reviewed.includes(key))
  ) return;
  const rows = (await ctx.readModelData(ctx.globalArgs.movies, "movie")).map((x) => x.attributes);
  const requests = (await ctx.readModelData("requests", "request")).map((x) =>
    RequestSchema.parse(x.attributes)
  );
  const previous = await accountLegacy(
    ctx,
    state.account,
    rule.installation,
    cfg.discovery,
    rows,
    requests,
    now,
    rule.filmBytes,
  );
  const book = state.account;
  if (
    previous.ambiguous || book.charges.some((c) =>
      c.uncertain || c.rule &&
        (c.week === weekStart(now) || c.actual === undefined)
    ) ||
    book.charges.filter((c) => c.source !== "direct" && c.actual === undefined).length >=
      rule.guard.parallel ||
    book.charges.some((c) => c.target === target) ||
    await guardedCapacity(h.staging, libraryRoot, rule.guard, outstanding(state), rule.filmBytes)
  ) return;
  const result = reserveDemand(
    book,
    { target, attempt, source: "brief", estimate: rule.filmBytes },
    { count: rule.shared, weekly: rule.weekBytes, film: rule.filmBytes, regional: rule.regional },
    now,
  );
  if (result === "reserved") {
    Object.assign(book.charges.at(-1)!, {
      requestId,
      rule: rule.rule,
      guard: rule.guard,
      uncertain: true,
    });
  }
  await ctx.writeResource("reservation", "media-reservations", Ledger.parse(state));
  return result === "reserved";
}

export async function confirmPick(ctx: Context, id: string) {
  const state = await ledger(ctx);
  const charge = state.account.charges.find((c) => c.rule && c.requestId === id);
  const request = RequestSchema.parse(await ctx.readResource("request-" + id));
  if (
    !charge || !request.discovery?.automatic || request.discovery.brief !== charge.rule ||
    request.id !== id || charge.target !== "m-" + request.intent.media.tmdbId
  ) throw Error("Automatic link changed");
  if (charge.uncertain && !state.space.some((s) => s.target === charge.target)) {
    charge.uncertain = false;
    await ctx.writeResource("reservation", "media-reservations", Ledger.parse(state));
  }
}

// Closed offline meter. No provider operation or model credentials exist on this path.
export const Meter = z.object({
  key: z.uuid(),
  quote: z.strictObject({
    input: z.int().nonnegative(),
    output: z.int().positive(),
    inputRate: z.int().nonnegative(),
    outputRate: z.int().positive(),
  }).optional(),
  actual: z.int().nonnegative().optional(),
});
export async function meter(ctx: Context, a: z.infer<typeof Meter>) {
  const cfg = ctx.globalArgs.curator;
  if (
    !cfg || ctx.globalArgs.storage ||
    ctx.globalArgs.libraryRoot !== ctx.repoDir + "/payload/library"
  ) throw Error("Offline meter only");
  await fixtureBinding(ctx.repoDir);
  const state = await ledger(ctx);
  const desk = state.desk ??= Desk.parse({});
  if (a.quote) {
    const q = a.quote;
    const maximum = q.input * q.inputRate + q.output * q.outputRate;
    if (
      a.actual !== undefined || !reserveCost(desk.costs, a.key, new Date(), maximum, cfg.policy)
    ) throw Error("Model spend held");
  } else settleCost(desk.costs, a.key, a.actual);
  return {
    dataHandles: [
      await ctx.writeResource("reservation", "media-reservations", Ledger.parse(state)),
    ],
  };
}
