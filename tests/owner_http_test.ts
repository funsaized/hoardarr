import { deepStrictEqual, equal, match, ok } from "node:assert/strict";
import { boardHandler, cache, catalog } from "../deploy/board/service.ts";
import { ChatStreams } from "../src/chat_stream.ts";
import { temporary } from "./helpers.ts";
import { fixtureRules, synthetic } from "./owner_fixture.ts";
import { parseCommand } from "../deploy/board/commands.ts";
import { readFrame } from "../src/library_api.ts";
import { boardChanges } from "../deploy/board/changes.ts";
import { rejects } from "./helpers.ts";

const origin = "https://library.example.test";
const address = new URL(origin).host;
const controller = () => new AbortController();
const input = (route: string, payload?: unknown, header: Record<string, string> = {}) =>
  new Request(origin + route, {
    headers: { host: address, ...(payload !== undefined ? { origin } : {}), ...header },
    ...(payload !== undefined
      ? { method: "POST", body: typeof payload === "string" ? payload : JSON.stringify(payload) }
      : {}),
  });
const library = { version: 1, op: "owner.read", input: {} };
const browsing = { prefer: "wait=0" };

Deno.test("a busy writer can shift early policy renewal but cannot extend the setting's validity", async () => {
  const clock = Date.now;
  let now = 100, reads = 0, warned = 0;
  const next = Promise.withResolvers<number>();
  const policy = cache(
    () => ++reads === 1 ? Promise.resolve(1) : next.promise,
    () => 60000,
    undefined,
    undefined,
    () => warned++,
    undefined,
    "policy",
  );
  Date.now = () => now;
  try {
    const first = await policy();
    equal(first.observed, now);
    now += 48000;
    equal((await policy(false, 8000)).refreshing, false);
    equal(reads, 1);
    now += 4000;
    equal((await policy(false, 8000)).refreshing, false);
    equal(reads, 2);
    now += 8000;
    const expired = await policy(false, 8000);
    equal(expired.observed, first.observed);
    equal(expired.refreshing, true);
    equal(warned, 1);
    const strict = policy();
    next.resolve(2);
    const fresh = await strict;
    equal(fresh.rows, 2);
    equal(fresh.observed, now);
    equal(fresh.refreshing, false);
  } finally {
    Date.now = clock;
    next.resolve(2);
  }
});

const command = {
  action: "link",
  target: "review-tracked-" + "a".repeat(32) + "-episodes",
  revision: "def",
  candidate: 87,
  match: 1001,
};
function dependencies(signal: AbortSignal, journal?: string) {
  const calls: unknown[] = [], commands: string[] = [];
  const { source } = synthetic();
  const options = {
    signal,
    origin,
    journal,
    chats: new ChatStreams(),
    stream: () => new Response(),
    downloads: () => Promise.resolve([]),
    catalog: () => Promise.resolve(source as unknown as Awaited<ReturnType<typeof catalog>>),
    library: (frame: unknown) => {
      calls.push(frame);
      return Promise.resolve(fixtureRules);
    },
    command: (text: string) => {
      commands.push(text);
      return Promise.resolve(
        JSON.stringify({ status: "succeeded", secret: "must never be returned" }),
      );
    },
  };
  return { options, calls, commands };
}

Deno.test("native startup shares a single read with the first tab and never invents an empty library", async () => {
  const stop = controller();
  const { options, calls, commands } = dependencies(stop.signal);
  const good = await options.catalog();
  const cold = Promise.withResolvers<typeof good>();
  let loads = 0;
  try {
    const handle = await boardHandler({
      ...options,
      preload: true,
      catalog: () => {
        loads++;
        return cold.promise;
      },
    });
    equal(loads, 1);
    deepStrictEqual(calls, [{ version: 1, op: "automation.get", input: {} }]);
    let early = false;
    const tab = handle(input("/api/library", library, browsing)).then((r) => r.json());
    void tab.then(() => early = true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    equal(early, false);
    cold.resolve(good);
    const first = await tab;
    ok(first.summary.titles > 0);
    equal(first.catalog.refreshing, false);
    equal(first.catalog.stale, false);
    equal(loads, 1);
    equal(calls.length, 1);
    equal(commands.length, 0);
  } finally {
    cold.resolve(good);
    stop.abort();
  }
});

Deno.test("returning tabs can read the last checked library during a slow refresh, never through an invalidation", async () => {
  const stop = controller(), now = Date.now, start = now();
  const { options, commands } = dependencies(stop.signal);
  const good = await options.catalog();
  const catalogRefresh = Promise.withResolvers<typeof good>();
  const settingsRefresh = Promise.withResolvers<typeof fixtureRules>();
  const afterWrite = Promise.withResolvers<typeof good>();
  let loads = 0, settings = 0;
  const handle = await boardHandler({
    ...options,
    catalog: () => [Promise.resolve(good), catalogRefresh.promise, afterWrite.promise][loads++],
    library: (frame) =>
      (frame as { op: string }).op !== "automation.get"
        ? Promise.resolve({ ok: true })
        : ++settings === 1
        ? Promise.resolve(fixtureRules)
        : settingsRefresh.promise,
  });
  const read = (headers: Record<string, string> = browsing, receipt?: string) =>
    handle(
      input(
        "/api/library",
        { ...library, input: { view: "library", item: "m-1", receipt } },
        headers,
      ),
    )
      .then((reply) => reply.json());
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const first = await read();
    const events = (await handle(input("/api/changes"))).body!.getReader();
    await events.read();
    try {
      Date.now = () => start + 61000;
      const strict = read({});
      const latest = read(browsing, "latest");
      let finished = 0;
      for (const task of [strict, latest]) void task.then(() => finished++);
      const prior = await Promise.race([
        Promise.all([read(), read()]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error("Return visit waited for the catalog")), 1000);
        }),
      ]);
      for (const value of prior) {
        equal(value.catalog.observed, first.catalog.observed);
        equal(value.catalog.revision, first.catalog.revision);
        equal(value.catalog.refreshing, true);
        equal(value.catalog.stale, false);
        equal(value.rules.refreshing, true);
        equal(value.summary.titles, first.summary.titles);
        ok(value.detail.work.actions.length);
        ok(value.detail.work.actions.every((a: { disabled?: string }) => a.disabled));
      }
      equal(finished, 0);
      deepStrictEqual([loads, settings], [2, 2]);
      catalogRefresh.resolve(good);
      // Even an unchanged reading needs to clear the visible progress indicator.
      const pulse = await events.read();
      match(new TextDecoder().decode(pulse.value), /"kind":"catalog"/);
      const halfway = await read();
      equal(halfway.catalog.refreshing, false);
      equal(halfway.rules.refreshing, true);
      settingsRefresh.resolve(fixtureRules);
      const [done] = await Promise.all([strict, latest]);
      equal(done.catalog.revision, first.catalog.revision);
      equal(done.catalog.observed, start + 61000);
      ok(!done.rules.refreshing);
      ok(done.detail.work.actions.some((a: { disabled?: string }) => !a.disabled));
      match(new TextDecoder().decode((await events.read()).value), /"kind":"catalog"/);
      const write = await handle(input("/api/library", {
        version: 1,
        op: "messages.put",
        input: { key: crypto.randomUUID(), text: "hello" },
      }));
      equal(write.status, 200);
      const next = read();
      let early = false;
      void next.then(() => early = true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      equal(early, false);
      afterWrite.resolve({ ...good, rows: [] });
      equal((await next).detail, null);
      equal(loads, 3);
      equal(commands.length, 0);
    } finally {
      await events.cancel();
    }
  } finally {
    clearTimeout(timer);
    Date.now = now;
    catalogRefresh.resolve(good);
    settingsRefresh.resolve(fixtureRules);
    afterWrite.resolve(good);
    stop.abort();
  }
});
Deno.test("HTTP requires enrolled host, matching origin, bounded frames and the exact browser capability", async () => {
  const stop = controller();
  const { options, calls, commands } = dependencies(stop.signal);
  try {
    const handler = await boardHandler(options);
    equal((await handler(input("/api/library", { installationPolicy: 1 }))).status, 400);
    equal((await handler(input("/api/library", { kind: "saving" }))).status, 400);
    for (
      const headers of [
        { host: "elsewhere.test" },
        { host: address + ":443" },
        { origin: "http://library.example.test" },
        { origin: "null" },
        { origin: "https://other.example.test" },
      ] as Record<string, string>[]
    ) {
      equal((await handler(input("/api/library", library, headers))).status, 403);
      equal((await handler(input("/api/operate/resolve", command, headers))).status, 403);
    }
    const absent = input("/api/library", library);
    absent.headers.delete("origin");
    equal((await handler(absent)).status, 403);
    equal((await handler(input("/", undefined, { host: "localhost" }))).status, 403);
    for (
      const op of [
        "work.claim",
        "work.reply",
        "archives.confirm",
        "cases.reply",
        "history.get",
        "requests.accept",
        "command/shell",
        "data.query",
        "installationPolicy",
        "invalidate",
        "__proto__",
      ]
    ) {
      equal((await handler(input("/api/library", { ...library, op }))).status, 403);
    }
    equal((await handler(input("/api/library", { ...library, actor: "operator" }))).status, 400);
    equal(
      (await handler(input("/api/library", { ...library, input: { op: "command/shell" } }))).status,
      400,
    );
    equal((await handler(input("/api/library", "ø".repeat(16385)))).status, 413);
    equal((await handler(input("/api/operate/preview", "x".repeat(4097)))).status, 413);
    equal((await handler(input("/api/operate/run", { extra: true }))).status, 400);
    equal((await handler(input("/api/operate/command", {}))).status, 404);
    equal(
      (await handler(input("/api/operate/resolve", { ...command, action: "resume" }))).status,
      400,
    );
    deepStrictEqual([calls.length, commands.length], [0, 0]);
    equal((await handler(input("/api/board"))).status, 410);
    for (const file of ["mesh.js", "night-shift.js", "night-shift.css", "stock/atlas.webp"]) {
      equal((await handler(input("/" + file))).status, 404);
    }
    const response = await handler(input("/api/library", library));
    equal(response.status, 200);
    equal((await response.json()).summary.decisions, 1);
    deepStrictEqual(calls, [{ version: 1, op: "automation.get", input: {} }]);
    equal(commands.length, 0);
    match(response.headers.get("content-security-policy")!, /frame-ancestors 'none'/);
    await rejects(() => readFrame(new Blob([" ".repeat(32768) + "{}"]).stream()));
    deepStrictEqual(await readFrame(new Blob([" ".repeat(32766) + "{}"]).stream()), {});
  } finally {
    stop.abort();
  }
});

Deno.test("a lost operation response replays its durable outcome after restart and conflicting keys are rejected", () =>
  temporary(async (root) => {
    const first = controller(), second = controller();
    const path = root + "/history.json", headers = { "X-Command-Key": crypto.randomUUID() };
    const { options, commands } = dependencies(first.signal, path);
    const request = () => input("/api/operate/resolve", command, headers);
    try {
      const handle = await boardHandler(options);
      const [a, b] = await Promise.all([handle(request()), handle(request())]);
      deepStrictEqual([a.status, b.status].sort(), [200, 202]);
      const original = await a.json();
      equal((await b.json()).id, original.id);
      equal(
        (await handle(input("/api/operate/resolve", { ...command, match: 35 }, headers))).status,
        409,
      );
      for (let i = 0; i < 100; i++) {
        if (JSON.parse(await Deno.readTextFile(path)).history[0].finished) break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      equal((await Deno.stat(path)).mode! & 0o777, 0o600);
      first.abort();
      const restart = await boardHandler({ ...options, signal: second.signal });
      const prior = await restart(request());
      equal(prior.status, 200);
      const result = await prior.json();
      equal(result.id, original.id);
      equal(result.status, "Succeeded");
      equal(result.revision, command.revision);
      equal(result.authority, "board");
      ok(!JSON.stringify(result).includes("secret"));
      equal(commands.length, 1);
      equal((await (await restart(input("/api/operations"))).json()).history.length, 1);
      const detail = (await (await restart(
        input("/api/library", { ...library, input: { item: command.target } }),
      )).json()).detail;
      const attempts = detail.timeline.filter((e: { source: string }) => e.source === "Command");
      equal(attempts.length, 2);
      ok(
        attempts.every((e: { attempt: string; revision: string; command: string }) =>
          e.attempt === original.id && e.revision === command.revision &&
          e.command === headers["X-Command-Key"]
        ),
      );
      equal(detail.work.phase, "decision"); // A command acknowledgement does not resolve the catalog case.
    } finally {
      first.abort();
      second.abort();
    }
  }));
Deno.test("only typed command subjects and action arguments reach the operator process", () => {
  const hash = "b".repeat(40), id = "r-" + "e".repeat(64);
  ok(parseCommand("replace", { id, hash }));
  ok(parseCommand("resolve", { action: "recheck", target: "e-1", revision: hash }));
  ok(
    parseCommand("resolve", {
      action: "retry",
      target: "m-2",
      revision: "2026-01-21T10:13:45.021Z",
    }),
  );
  ok(parseCommand("resolve", command));
  for (
    const data of [
      { ...command, match: undefined },
      { ...command, action: "exclude" },
      { ...command, target: "e-1" },
      { ...command, candidate: -2 },
      { action: "retry", target: "e-1", revision: hash },
      { action: "resume", target: "m-1", revision: "1" },
    ]
  ) {
    equal(parseCommand("resolve", data), undefined);
  }
});

Deno.test("an internal stats reader uses the exact board Host on a private Unix socket", async () => {
  const stop = controller(), root = await Deno.makeTempDir();
  const { options } = dependencies(stop.signal);
  const handler = await boardHandler(options);
  const path = root + "/http.sock";
  const server = Deno.serve({ path, onListen: () => {} }, handler);
  try {
    await handler(input("/api/library", library));
    const { readLibraryStats } = await import("../src/library_stats.ts");
    const snapshot = await readLibraryStats("7d", path);
    equal(snapshot.range, "7d");
    equal(snapshot.localCopies, 25);
    equal(snapshot.transfers, 118);
    const stats = await handler(input("/api/stats?range=7d&deliveryPage=2"));
    const { recent, transfers } = await stats.json();
    equal(recent.length, 30);
    equal(transfers, 118);
    equal(recent[0].id, "m-31");
    equal((await handler(input("/api/stats?range=7d&deliveryPage=0"))).status, 400);
  } finally {
    stop.abort();
    await server.shutdown();
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("a settings outage cannot silently clear an unconfirmed volume or reopen actions", async () => {
  const stop = controller(), realNow = Date.now;
  const start = realNow();
  let checks = 0;
  try {
    const { options } = dependencies(stop.signal);
    const handle = await boardHandler({
      ...options,
      library: () => {
        checks++;
        if (checks === 2) return Promise.reject(new Error("Interrupted"));
        return Promise.resolve({
          ...fixtureRules,
          storage: checks === 1 ? "unconfirmed" : "confirmed",
          checkedAt: new Date(Date.now()).toISOString(),
        });
      },
    });
    const read = async () =>
      await (await handle(
        input("/api/library", { ...library, input: { view: "library", item: "m-1" } }),
      )).json();
    const first = await read();
    equal(first.summary.held, 0);
    Date.now = () => start + 61000;
    const failed = await read();
    equal(failed.rules.stale, true);
    equal(failed.rules.admission, "unknown");
    equal(failed.rules.checkedAt, first.rules.checkedAt);
    equal(failed.summary.held, 0);
    equal(failed.detail.work.reason, "volume");
    ok(failed.detail.work.actions.every((a: { disabled?: string }) => a.disabled));
    const stats = await (await handle(input("/api/stats?range=7d"))).json();
    equal(stats.catalogStale, true);
    equal(stats.localCopies, null);
    equal(checks, 2);
    Date.now = () => start + 77000;
    const restored = await read();
    equal(restored.summary.held, 25);
    equal(restored.rules.admission, "open");
    ok(!restored.rules.stale);
  } finally {
    Date.now = realNow;
    stop.abort();
  }
});

Deno.test("module loading shares only read operations and malformed refreshes keep the prior catalog", async () => {
  const stop = controller();
  const { options, calls, commands } = dependencies(stop.signal);
  let loads = 0;
  const good = await options.catalog();
  const typed = Promise.withResolvers<typeof good>();
  const handler = await boardHandler({
    ...options,
    catalog: () => {
      loads++;
      if (loads === 1) return typed.promise;
      return Promise.resolve({ ...good, rows: [{ id: null }] } as unknown as typeof good);
    },
  });
  try {
    equal(
      (await handler(input("/board.js", undefined, { origin: "https://other.test" }))).status,
      403,
    );
    equal((await handler(input("/board.js"))).status, 200);
    equal(loads, 0);
    const module = () => handler(input("/board.js", undefined, { origin }));
    await Promise.all([module(), module()]);
    equal(loads, 1);
    const request = () => handler(input("/api/library", library)).then((r) => r.json());
    const initial = request();
    typed.resolve(good);
    const warm = await initial;
    equal(warm.catalog.stale, false);
    equal(loads, 1);
    deepStrictEqual(calls, [{ version: 1, op: "automation.get", input: {} }]);
    equal(commands.length, 0);
    // A fixture write invalidates the cache. The next source reading fails validation.
    equal(
      (await handler(
        input("/api/library", {
          version: 1,
          op: "messages.put",
          input: { key: crypto.randomUUID(), text: "hello" },
        }),
      )).status,
      200,
    );
    const failed = await request();
    equal(failed.catalog.stale, true);
    equal(failed.catalog.observed, warm.catalog.observed);
    equal(failed.catalog.revision, warm.catalog.revision);
    deepStrictEqual(failed.decisions, warm.decisions);
    equal(loads, 2);
  } finally {
    typed.resolve(good);
    stop.abort();
  }
});

Deno.test("a dropped change stream reconnects to a new revision without replaying private data", async () => {
  const feed = boardChanges();
  const channels = Array.from({ length: 64 }, () => feed.stream({ "Cache-Control": "no-store" }));
  equal(feed.stream({}).status, 503);
  equal(channels[0].headers.get("cache-control"), "no-store");
  const first = channels[0].body!.getReader();
  const frame = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
    const result = await reader.read();
    ok(!result.done);
    const text = new TextDecoder().decode(result.value);
    ok(text.length < 200);
    const [, wire] = text.split("\n");
    const value = JSON.parse(wire.slice(6));
    deepStrictEqual(Object.keys(value).sort(), ["kind", "revision"]);
    equal(text.split("\n")[0], "id: " + value.revision);
    return value;
  };
  equal((await frame(first)).kind, "sync");
  feed.publish("live");
  equal((await frame(first)).kind, "live");
  for (const name of ["messages", "arrivals", "briefs", "catalog"] as const) feed.publish(name);
  // A client that misses the queue limit must be disconnected. Its old
  // frame is harmless after reconnection, even out of order.
  const next = feed.stream({}).body!.getReader();
  const sync = await frame(next);
  equal(sync.kind, "sync");
  equal(sync.revision, feed.revision);
  const late = await frame(first);
  ok(late.revision !== sync.revision);
  equal((await first.read()).done, true);
  await next.cancel();
  equal(feed.watching, false);
});
