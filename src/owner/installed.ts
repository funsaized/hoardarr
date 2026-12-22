/** Private read service. Commands are performed by a separate, authenticated process. */
import { z } from "npm:zod@4.5.1";
import { serve } from "./service.ts";
import { confirmBinding, installedBinding } from "./installed-binding.ts";
import { readConfig } from "../config.ts";
import { assertCommissioned, assertGuestContext, configurationPath } from "../native.ts";
import { installationPolicy } from "../automation_reading.ts";
import { OwnerQuery } from "./view.ts";
import { settings } from "./settings.ts";
import { guard } from "./guard.ts";
import { measured } from "./stats.ts";
import { checkpointMeter, transferHistory } from "./meter.ts";
import { EffectFrame, ownerReads, publicValue, ReadFrame } from "./owner-protocol.ts";
import { OwnerVerb } from "../../extensions/models/_lib/owner_journal.ts";
import { indexedReads } from "./catalog-library.ts";
import { replyLimit, Sample, Window } from "./protocol.ts";
import {
  commandGroups,
  operationCatalog,
  stepDescriptions,
  workflowDescriptions,
} from "./reference.js";
import { type FeedEntry, itemFeed, overview, runFeed } from "./feed.ts";
import { journalEntry } from "./journal.ts";
import { ChatStreams } from "../chat_stream.ts";
import { idInput } from "../owner_reading.ts";
import { live } from "./live.ts";
import { fixedSampler, protection, sampleChange } from "./health.ts";
import { legacyOperations } from "./previous.ts";

const repo = Deno.cwd();
const [root, reader, access] = Deno.args;
const enabled = access === "enabled";
const config = await readConfig(await configurationPath(repo));
const native = !!config.guest;
if (native) await assertGuestContext(config, repo);
const binding = await installedBinding(repo, native);
if (native && (reader === "paged" || binding.installation !== config.guest!.installationId)) {
  throw Error("Native reader unavailable");
}
const server = await serve(
  root,
  {
    repo,
    installed: { native },
    reader: reader === "paged" ? "paged" : "session",
    sessionExecutable: reader === "paged" ? undefined : reader,
    path: root + "/checkpoint",
    binding,
    sourceNotices: true,
  },
  enabled,
  enabled && native && config.guest?.inboxAgent !== "external",
);
const project = server.project;
const confirm = () => confirmBinding(repo, native, binding);
const page = { view: "tonight", q: "", sort: "delivery", offset: 0, limit: 1 } as const;
async function revision() {
  const snapshot = Window.parse(await project({ kind: "window", query: page, available: false }));
  if (snapshot.freshness !== "current" || Date.now() - Date.parse(snapshot.observedAt) >= 20000) {
    throw Error("Not current");
  }
  return snapshot.revision;
}
const guarded = guard(repo);
const rules = settings(() => installationPolicy(repo, config, true));
const feed = new Map<string, FeedEntry>();
let connected = false;
async function watch() {
  for (;;) {
    let socket: Deno.UnixConn | undefined;
    try {
      socket = await Deno.connect({ transport: "unix", path: "/run/hoardarr/swamp-feed.sock" });
      connected = true;
      let carry = "";
      for await (const part of socket.readable.pipeThrough(new TextDecoderStream())) {
        const lines = (carry + part).split("\n");
        carry = lines.pop() ?? "";
        if (carry.length > 262144) throw Error("Oversized entry");
        for (const line of lines) {
          const event = journalEntry(line);
          if (event) feed.set(event.id, event);
        }
        while (feed.size > 240) feed.delete(feed.keys().next().value!);
      }
    } catch {
      /* Reconnect without treating a missed feed as current. */
    } finally {
      connected = false;
      try {
        socket?.close();
      } catch { /* closed */ }
    }
    await new Promise((done) => setTimeout(done, 3000));
  }
}
if (native) void watch();
const chats = new ChatStreams();
const chatPath = root + "/chat.sock";
try {
  const old = await Deno.lstat(chatPath);
  if (!old.isSocket || old.uid !== Deno.uid()) throw Error("Unexpected publisher socket");
  await Deno.remove(chatPath);
} catch (error) {
  if (!(error instanceof Deno.errors.NotFound)) throw error;
}
const chat = Deno.listen({ transport: "unix", path: chatPath });
await Deno.chmod(chatPath, 0o600);
void (async () => {
  for await (const publisher of chat) void chats.receive(publisher);
})();
const meterPath = config.guest?.projectRoot + "/state/maintenance/board-history.json.transfers";
const persist = native && enabled && root === "/run/hoardarr-terminal" && fixedSampler(config);
const history = await transferHistory(
  native ? meterPath : undefined,
  persist
    ? async (save) => {
      await confirm();
      await assertCommissioned(config, repo);
      await checkpointMeter(repo, save);
    }
    : undefined,
);
const meter = history.meter;
const flush = persist ? setInterval(() => void history.flush(), 60_000) : undefined;
let stopping = false;
let rows: Awaited<ReturnType<typeof live>> = [], observed: number | null = null;
let changed: number | null = null, lastSample: number | null = null;
async function sample() {
  try {
    const values = await live(meter);
    const now = Date.now();
    const samples = values.flatMap((r) => {
      const reading = Sample.safeParse({
        hash: r.id.toLowerCase(),
        status: ["downloading", "paused", "seeding"].includes(r.state) ? r.state : undefined,
        seed: r.seed,
        bytes: r.bytes,
        total: r.total,
        observedAt: new Date(now).toISOString(),
      });
      return reading.success ? [reading.data] : [];
    });
    server.observe(samples.slice(0, 64));
    if (lastSample === null || sampleChange(rows, values)) changed = now;
    lastSample = now;
    rows = values;
    observed = now;
  } catch {
    meter.observe(Date.now(), undefined, []);
    observed = null;
    rows = [];
    server.observe([]);
  }
  if (!stopping) {
    setTimeout(() => {
      if (!stopping) sampling = sample();
    }, 3000);
  }
}
let sampling = fixedSampler(config) ? sample() : undefined;

async function read(raw: unknown) {
  const frame = ReadFrame.safeParse(raw);
  if (!frame.success) {
    if (!enabled || !EffectFrame.safeParse(raw).success) {
      return { value: { error: "unauthorized" } };
    }
    // Revocation can never turn a replay into another mutation. Ask the writer for status first.
    const current = await revision().catch(() => "unavailable");
    return { dispatch: "effect", revision: current };
  }
  const { op, input } = frame.data;
  if (op === "capabilities") {
    return {
      value: {
        v: 2,
        reader: reader === "paged" ? "paged" : "companion",
        reads: ownerReads,
        effects: enabled ? OwnerVerb.options : [],
        installation: binding.installation,
        generation: binding.generation,
        profile: config.profile,
        model: false,
        ownerAsk: enabled && native && config.guest?.inboxAgent !== "external",
        automatic: false,
      },
    };
  }
  if (op === "messages.progress") {
    const { id } = idInput.parse(input);
    return { value: { event: chats.snapshot(id) } };
  }
  if (op === "reference.get") {
    return {
      value: {
        commandGroups,
        operations: operationCatalog.operations,
        workflowDescriptions,
        stepDescriptions,
      },
    };
  }
  if (op === "service.health") {
    z.strictObject({}).parse(input);
    const protectionReading = await protection(config);
    const snapshot = await project({ kind: "window", query: page, available: false })
      .then((value) => Window.parse(value)).catch(() => null);
    const recent = observed !== null && Date.now() - observed < 4000;
    return {
      value: {
        checkedAt: new Date().toISOString(),
        protection: protectionReading,
        reader: reader === "paged" ? "paged" : "companion",
        commands: enabled,
        catalog: snapshot?.freshness ?? "unavailable",
        catalogAt: snapshot?.observedAt ?? null,
        catalogRevision: snapshot?.revision ?? null,
        recovery: snapshot?.recovery ?? null,
        feed: connected ? "connected" : "history only",
        sample: !fixedSampler(config) ? "not configured" : recent ? "current" : "unavailable",
        lastSample,
        changed,
        meterAvailable: history.available,
      },
    };
  }
  if (op === "service.feed") {
    const { id, kind, subject } = z.strictObject({
      id: z.uuid().optional(),
      kind: z.enum(["workflow", "method"]).default("workflow"),
      subject: z.string().regex(/^[me]-[1-9]\d{0,15}$/).optional(),
    }).parse(input);
    const summary = id
      ? await runFeed(id, kind)
      : subject
      ? await itemFeed(subject)
      : await overview();
    if (!summary) throw Error("Feed unavailable");
    return {
      value: {
        ...summary,
        connected,
        entries: [...summary.entries, ...(id || subject ? [] : feed.values())].sort((a, b) =>
          b.at.localeCompare(a.at)
        ).slice(0, 240),
      },
    };
  }
  if (!indexedReads.has(op) && op !== "owner.read" && op !== "library.stats") {
    return { dispatch: "read" };
  }
  const snapshot = await rules.get();
  const policy = native ? await guarded(snapshot) : snapshot;
  const policyStale = !!policy.rules.stale;
  if (policyStale && op !== "owner.read" && op !== "library.stats") {
    throw Error("Settings unavailable");
  }
  function checked(value: unknown) {
    if (!policyStale && !rules.current(snapshot)) throw Error("Settings expired");
    return { value, policy: snapshot };
  }
  const offline = policy.rules.storage === "unconfirmed";
  const stale = observed === null || Date.now() - observed >= 4000;
  if (op === "library.stats") {
    const { range, page, summary } = z.strictObject({
      range: z.enum(["1h", "24h", "7d"]).default("24h"),
      page: z.int().min(1).max(50000).default(1),
      summary: z.boolean().default(false),
    }).parse(input);
    const end = Date.now();
    const sample = measured(range, meter, end);
    return checked(
      await project({
        kind: "stats",
        range,
        page,
        summary,
        sample,
        end,
        downloads: rows,
        offline,
        liveStale: stale || !history.available,
        policyStale,
      }),
    );
  }
  if (op === "owner.read") {
    const request = OwnerQuery.parse(input);
    const result = await project({
      kind: "owner",
      input: request,
      available: false,
      canOperate: enabled && !policyStale,
      commands: request.item ? await legacyOperations(config) : [],
      rules: policy.rules,
      weekly: policy.weekly,
      downloads: rows,
      live: { source: "live", observed, changed, revision: null, refreshing: false, stale },
    });
    const transfer = z.object({
      detail: z.object({
        row: z.object({ hash: z.string() }),
        transfer: z.object({ id: z.string(), state: z.string() }),
      }),
    }).safeParse(result);
    if (native && !stale && transfer.success && policy.rules.admission === "open" && !offline) {
      const { row, transfer: live } = transfer.data.detail;
      const same = rows.filter((r) =>
        r.id === live.id && r.id.toLowerCase() === row.hash.toLowerCase() &&
        r.state === live.state && !r.recovery && !r.recoveryBlock && r.session
      );
      if (same.length === 1) return checked({ ...(result as object), control: same[0].session });
    }
    return checked(result);
  }
  return checked(await project({ kind: "auxiliary", op, input, offline }));
}
const encoder = new TextEncoder();
function send(seq: number, body: unknown) {
  const text = JSON.stringify({ seq, ...body as object });
  if (encoder.encode(text).length > replyLimit - 32) throw Error("Reply too large");
  console.log(text);
}
async function answer(seq: number, raw: unknown) {
  try {
    await confirm();
    const response = await read(raw);
    await confirm();
    if (
      "policy" in response && response.policy && !response.policy.rules.stale &&
      !rules.current(response.policy)
    ) throw Error("Settings expired");
    send(seq, "dispatch" in response ? response : { value: publicValue(response.value) });
  } catch {
    send(seq, { value: { error: "unavailable" } });
  }
}
send(0, { ready: true });
let pending = "";
for await (
  const chunk of Deno.stdin.readable.pipeThrough(new TextDecoderStream("utf-8", { fatal: true }))
) {
  const lines = (pending + chunk).split("\n");
  pending = lines.pop()!;
  if (pending.length > 65536) throw Error("Oversized broker frame");
  for (const line of lines) {
    const { seq, frame, changed } = JSON.parse(line);
    if (changed) {
      rules.invalidate();
      server.catalogChanged();
    } else void answer(seq, frame);
  }
}
stopping = true;
clearInterval(flush);
await sampling;
server.close();
await history.close();
Deno.exit();
