/** Loopback Playwright target. No native socket, publisher, credential or downloader access. */
import { boardHandler, catalog } from "../deploy/board/service.ts";
import { chatPublisher, ChatStreams } from "../src/chat_stream.ts";
import { fixtureRules, synthetic } from "./owner_fixture.ts";
import { workflowReference } from "../src/workflows.ts";
import { defaultConfig, readConfig } from "../src/config.ts";
import { BriefQuery, readBrief } from "../src/brief_reading.ts";
import { requestCommand } from "../src/requests.ts";
import { boardCall } from "../src/library_api.ts";
import { automationHistory } from "../src/automation_reading.ts";
import { previewBrief } from "../extensions/models/_lib/briefs.ts";
import { permittedOperations } from "../src/library_contract.ts";

const [port = "17938", n = "118", repo, mode] = Deno.args;
const drill = !repo && mode === "initial"
  ? await (await import("./owner_switch.ts")).rehearsal()
  : null;
const streams = new Set<AbortController>();
let heldRead: PromiseWithResolvers<void> | undefined;
const clock = Date.now;
let offset = 0;
let disconnected = false;
let connectionCount = 0;
const origin = "http://127.0.0.1:" + Number(port);
let fixture = synthetic(
    mode === "empty" ? 0 : Number(n),
    mode === "timing" ? [0.25, 2, 4, 14, 32, 45, 60, 72, 120] : undefined,
  ),
  stage = mode ?? "initial";
if (!repo && mode === "timing") {
  // Keep the 1/4/9 recent stats counts while exercising receipt links far past
  // the first history page for both browser contexts.
  for (const row of fixture.source.rows.slice(0, 2)) {
    if (!("deliveries" in row)) throw Error("Missing delivery fixture");
    for (let day = 1; day <= 82; day++) {
      const at = new Date(Date.UTC(2024, 0, day)).toISOString();
      const id = row.key + "@" + at;
      row.deliveries.push({
        id,
        at,
        bytes: 123456789,
        removedAt: day === 1 ? null : "2024-05-01T00:00:00.000Z",
      });
      fixture.source.receipts.push(id);
    }
  }
}
const seen = new Set<string>();
const commands: string[] = [];
let closed = false, measured = false;
const config = repo ? await readConfig(repo + "/hoardarr.yaml") : null;
if (
  config &&
  (config.profile !== "demo" ||
    Object.values(config.providers).some((v) => !["local", "fixture"].includes(v)) ||
    config.guest ||
    Object.values(config.paths).some((path) => !path.startsWith(repo + "/payload/")))
) throw Error("Disposable demos only");
const chats = new ChatStreams();
const replies = new Map<string, AbortController>();
// Exercise the same private publisher, hub and HTTP response with a hostile
// preview. It has no access to the demo writer or the installed socket.
async function previewReply(id: string) {
  const dir = await Deno.makeTempDir({ dir: "/tmp" });
  const path = dir + "/chat";
  const input = Deno.listen({ transport: "unix", path });
  const receive = input.accept().then((socket) => chats.receive(socket));
  const publisher = chatPublisher(id, path);
  try {
    await publisher.send("Checking", "<img src=x onerror=alert(1)> Verified!");
  } finally {
    publisher.close();
    input.close();
    await receive;
    await Deno.remove(dir, { recursive: true });
  }
}
const handler = await boardHandler({
  origin,
  chats,
  catalog: async () => {
    if (repo) return await catalog(repo);
    if (heldRead) await heldRead.promise;
    if (stage === "stale") throw Error("Fixture catalog unavailable");
    const { source } = fixture;
    const rows = source.rows.filter((r) => !closed || !("review" in r)).map((r) => {
      if (mode === "art" && (r.id === "m-1" || r.id === "m-2")) {
        const image = "/api/artwork/" + (r.id === "m-1" ? "a" : "b").repeat(64);
        return {
          ...r,
          title: r.id === "m-1" ? "Atlas" : "No photo",
          artwork: {
            thumbnail: image,
            full: image,
            width: 768,
            height: 512,
            attribution: "Fixture",
            creditUrl: "https://example.org/atlas",
          },
        };
      }
      if (!("hash" in r)) return r;
      if (stage === "vpn") return { ...r, health: { ...r.health, networkReady: false } };
      if (!drill) return r;
      const health = drill.observations[r.episode - 1];
      if (r.key === "e-103" && ["switch", "complete", "offline"].includes(stage)) {
        const committed = stage !== "switch";
        return {
          ...r,
          releaseSwitch: committed ? drill.final : drill.pending,
          health: committed ? undefined : health,
          hash: committed ? drill.final.newHash : r.hash,
          attempts: committed ? 2 : 1,
        };
      }
      if (r.key === drill.receipt.key && completion) {
        const { at, bytes } = drill.receipt;
        return {
          ...r,
          state: "transferred",
          verified: true,
          delivered: at,
          cleaned: at,
          deliveries: [{ id: r.key + "@" + at, at, bytes }],
        };
      }
      if (health) return { ...r, health: { ...health, session: "fixture" } };
      return r;
    });
    return {
      ...source,
      rows,
      incidents: mode === "incident"
        ? [{
          source: "TVmaze",
          kind: "rate-limit",
          affected: ["e-101", "e-103"],
          observedAt: "2026-12-11T17:00:00Z",
          nextProbeAt: "2026-12-11T18:00:00Z",
        }]
        : [],
      receipts: stage === "arrivals"
        ? []
        : [...source.receipts, ...(completion ? ["e-104@" + completion] : [])],
      arrivals: { through: null, seen: [...seen] },
    } as unknown as Awaited<ReturnType<typeof catalog>>;
  },
  downloads: async (meter) => {
    if (repo) return [];
    if (mode === "chart" && !measured) {
      // Feed the real meter, leaving a leading gap and a break between sessions.
      measured = true;
      const now = Date.now();
      let counter = 0;
      for (let n = 2800; n >= 0; n--) {
        if (n > 840 && n < 1260 || n > 42 && n < 68) continue;
        if (n === 840 || n === 420) counter = 0;
        if (n > 480 || n < 360) counter += (9 + Math.round(8 * Math.cos(n / 90))) * 1048576;
        meter.observe(now - n * 30000, n > 840 ? "earlier" : "recent", [{
          id: "fixture",
          status: "downloading",
          downloadedBytes: counter,
          metadataReady: true,
        }]);
      }
    }
    if (stage === "offline") throw Error("Fixture telemetry unavailable");
    if (stage === "growth") {
      return fixture.downloads.map((row, i) =>
        i ? row : { ...row, progress: 81, bytes: 810000000, speed: 1234000 }
      );
    }
    if (!drill) return fixture.downloads;
    return fixture.downloads.map((r, i) => {
      const total = drill.receipt.bytes;
      const progress = stage === "initial" ? r.progress : i === 0 ? 81 : i === 2 ? 1 : r.progress;
      return {
        ...r,
        total,
        progress,
        bytes: total * progress / 100,
        ...(stage !== "initial" && i === 0 ? { speed: 12340 } : {}),
        ...(stage !== "initial" && i === 2 ? { id: drill.pending.newHash } : {}),
      };
    }).filter((_, i) => !(completion && i === 3));
  },
  stream: (headers) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("event: entries\ndata: []\n\n"));
        },
      }),
      { headers: { ...headers, "Content-Type": "text/event-stream" } },
    ),
  library: async (raw) => {
    const { op, input } = raw as {
      op: string;
      input: {
        subject: string;
        receipts: { subject: string; verifiedAt: string }[];
        verifiedAt: string;
      };
    };
    if (config) {
      // Simulate the failed mount check only, retaining actual request and receipt evidence.
      if (mode === "volume" && op === "briefs.get") {
        return await readBrief(repo, BriefQuery.parse(input).id, input, true);
      }
      const value = await boardCall(repo, config, raw);
      if (mode === "volume" && op === "automation.get") {
        return { ...value, storage: "unconfirmed" };
      }
      return value;
    }
    switch (op) {
      case "automation.history":
        return automationHistory({
          results: mode === "art"
            ? [{
              workflowName: "hoardarr-observation",
              status: "running",
              runId: "df1fcb9b-1ec3-4b77-aa39-486bf0300cdd",
              startedAt: new Date(Date.now() - 86400000).toISOString(),
            }]
            : [],
        }, { runs: [] });
      case "automation.get":
        return { ...fixtureRules, storage: mode === "volume" ? "unconfirmed" : "confirmed" };
      case "briefs.preview":
        return previewBrief(input);
      case "capabilities":
        return { version: 1, principal: "board", operations: permittedOperations("board") };
      case "arrivals.ack":
        for (const r of input.receipts) seen.add(r.subject + "@" + r.verifiedAt);
        return { through: null, seen: [...seen] };
      case "transfers.history": {
        const r = fixture.source.rows.find((r) => "key" in r && r.key === input.subject);
        return {
          version: 1,
          subject: input.subject,
          checkedAt: new Date().toISOString(),
          rows: r && "health" in r
            ? [{
              sample: {
                hash: r.hash,
                sequence: 1,
                observedAt: r.health.observedAt,
                bytes: r.health.bytes,
              },
              decision: r.health.decision,
            }]
            : [],
        };
      }
      case "files.get":
        return [{
          verifiedAt: input.verifiedAt,
          manifest: "f".repeat(64),
          dir: "Movies",
          files: [{ path: "White night.mkv", bytes: 123456789, sha256: "f".repeat(64) }],
        }];
      case "briefs.list":
      case "messages.list":
        return [];
      case "history.find":
        return {
          generation: "test",
          rows: [{ title: "The Crossing", locator: "import-1", group: "TV" }],
        };
      default:
        throw Error("Unsupported fixture command");
    }
  },
  command: async (request) => {
    commands.push(request);
    if (request.startsWith("{")) {
      const command = JSON.parse(request);
      if (config && mode === "report" && command.action === "replace") {
        // The real request writer on the guarded disposable profile. Only a
        // report against an existing delivery may enter this rehearsal.
        const result = await requestCommand(
          ["request", "replace", "--id", command.id, "--hash", command.hash],
          repo,
          config,
        ) as { replacementStatus: string; execution: { started: boolean } };
        if (result.execution.started || result.replacementStatus !== "awaiting-archive") {
          throw Error("Unexpected acquisition");
        }
        return JSON.stringify({ status: "succeeded", replacementStatus: result.replacementStatus });
      }
      if (command.action === "link") {
        if (
          closed || command.revision !== "def" || command.match !== 1001 || command.candidate !== 87
        ) return JSON.stringify({ status: "failed", reason: "stale" });
        closed = true;
      }
    }
    return JSON.stringify({ status: "succeeded" });
  },
});
let completion: string | undefined;
Deno.serve({ hostname: "127.0.0.1", port: Number(port) }, async (req, info) => {
  const path = new URL(req.url).pathname;
  if (
    req.headers.get("host") !== new URL(origin).host ||
    req.headers.has("origin") && req.headers.get("origin") !== origin
  ) return new Response(null, { status: 403 });
  if (!repo && path === "/proof") {
    return Response.json({ seen: [...seen], closed, commands, stage, connectionCount, drill });
  }
  const turn = /^\/api\/library\/live\/(msg-[a-f0-9]{64})\/stream$/.exec(path)?.[1];
  if (!repo && mode === "art" && turn) {
    const response = await handler(req, info);
    if (!response.ok || !response.body) return response;
    const stop = new AbortController();
    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    replies.set(turn, stop);
    response.body.pipeTo(pipe.writable, { signal: stop.signal, preventAbort: true }).catch(() =>
      pipe.writable.close().catch(() => {})
    ).finally(() => replies.delete(turn));
    await previewReply(turn);
    return new Response(pipe.readable, { headers: response.headers });
  }
  if (!repo && path === "/api/changes") {
    connectionCount++;
    if (disconnected) return new Response(null, { status: 503 });
    const controller = new AbortController();
    streams.add(controller);
    const response = await handler(req);
    if (!response.body) return response;
    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    response.body.pipeTo(pipe.writable, { signal: controller.signal, preventAbort: true }).catch(
      () => pipe.writable.close().catch(() => {}),
    ).finally(() => streams.delete(controller));
    return new Response(pipe.readable, { headers: response.headers, status: response.status });
  }
  if (
    !repo && path.startsWith("/proof/") && req.method === "POST" &&
    req.headers.get("origin") === origin
  ) {
    const next = path.slice(7);
    if (mode === "art" && next === "hold-catalog" && !heldRead) {
      heldRead = Promise.withResolvers<void>();
      offset += 61000;
      Date.now = () => clock() + offset;
      return Response.json({ held: true });
    }
    if (mode === "art" && next === "release-catalog" && heldRead) {
      heldRead.resolve();
      heldRead = undefined;
      return Response.json({ held: false });
    }
    if (mode === "art" && next.startsWith("drop-reply/")) {
      const stop = replies.get(next.slice("drop-reply/".length));
      if (!stop) return new Response(null, { status: 404 });
      stop.abort();
      return Response.json({ disconnected: true });
    }
    if (next === "drop" || next === "connect") {
      disconnected = next === "drop";
      if (disconnected) { for (const stream of streams) stream.abort(); }
      return Response.json({ disconnected });
    }
    if (!["empty", "initial", "switch", "complete", "offline", "stale", "growth"].includes(next)) {
      return new Response(null, { status: 400 });
    }
    if (next === "initial" || next === "empty") {
      fixture = synthetic(next === "empty" ? 0 : Number(n));
      seen.clear();
      commands.length = 0;
      closed = false;
      completion = undefined;
    }
    if (next === "complete" && drill) completion ??= drill.receipt.at;
    stage = next;
    return Response.json({ stage });
  }
  if (path === "/api/reference/workflows") {
    return Response.json(workflowReference(defaultConfig("/fixture", "demo")), {
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (path === "/api/feed") {
    return Response.json({
      entries: [{
        label: new URL(req.url).searchParams.get("item")?.startsWith("e-")
          ? "Downloading"
          : "Receipt committed",
        source: "Swamp",
        at: new Date().toISOString(),
      }],
    }, { headers: { "Cache-Control": "no-store" } });
  }
  if (!repo && mode === "art" && path === "/api/artwork/" + "a".repeat(64)) {
    return new Response(
      await Deno.readFile(new URL("../deploy/board/stock/atlas.webp", import.meta.url)),
      { headers: { "Content-Type": "image/webp", "Cache-Control": "no-store" } },
    );
  }
  if (path.startsWith("/api/artwork/")) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  return handler(req, info);
});
