import { legacyOperations } from "../../src/owner/previous.ts";
import { fixedSampler, protection } from "../../src/owner/health.ts";
import { assert, rejects, temporary } from "../helpers.ts";
import { nativeConfig } from "../native_config.ts";
import { defaultConfig } from "../../src/config.ts";

Deno.test("legacy lookup keeps the original evidence and never resumes a running action", async () => {
  await temporary(async (root) => {
    const config = nativeConfig(root);
    const dir = root + "/state/maintenance";
    const path = dir + "/board-history.json";
    await Deno.mkdir(dir, { recursive: true });
    assert((await legacyOperations(config)).length === 0);
    const running = {
      id: crypto.randomUUID(),
      mode: "resolve",
      status: "Running",
      started: 701,
      action: "retry",
      revision: "2026-01-01T00:00:00Z",
      subject: "m-3",
      commandKey: crypto.randomUUID(),
      authority: "operator",
      raw: "untrusted",
    };
    const completed = {
      id: crypto.randomUUID(),
      mode: "preview",
      status: "Succeeded",
      runId: crypto.randomUUID(),
      started: 409,
      finished: 601,
    };
    const source = JSON.stringify({ history: [running, completed], plan: { entries: ["old"] } });
    await Deno.writeTextFile(path, source);
    for (let i = 0; i < 2; i++) {
      const [a, b] = await legacyOperations(config);
      assert(
        a.status === "Check original operation" && a.actor === "operator" &&
          a.commandKey === running.commandKey,
      );
      assert(
        a.action === "retry" && a.subject === "m-3" && a.revision === running.revision &&
          !("raw" in a),
      );
      assert(b.runId === completed.runId && b.actor === "board" && b.status === completed.status);
      assert(await Deno.readTextFile(path) === source);
    }
    for (
      const history of [[running, running], [running, { ...completed, id: running.commandKey }], [{
        ...completed,
        runId: "other",
      }]]
    ) {
      await Deno.writeTextFile(path, JSON.stringify({ history }));
      await rejects(() => legacyOperations(config));
    }
    await Deno.rename(path, path + ".saved");
    await Deno.symlink(path + ".saved", path);
    await rejects(() => legacyOperations(config));
    assert((await legacyOperations(defaultConfig(root, "demo"))).length === 0);
  });
});

Deno.test("health reports only fresh protected observations and never probes egress", async () => {
  const config = nativeConfig("/srv/demo");
  const value = {
    schemaVersion: 1 as const,
    observedAt: new Date().toISOString(),
    authenticated: true,
    connected: true,
    firewall: true,
    killswitch: true,
    autoconnect: true,
    protocol: "NordLynx",
    interface: "nordlynx",
    interfaceUp: true,
    guardReady: true,
    egressChecked: false as const,
  };
  const good = await protection(config, () => Promise.resolve(value));
  assert(good.state === "guard ready" && good.reason === "Public egress not tested");
  for (
    const change of [
      { observedAt: "2022-01-01T00:00:00.000Z" },
      { interface: "unexpected" },
      { connected: false },
      { guardReady: false },
      { firewall: false },
      { interfaceUp: false },
      { killswitch: false },
      { authenticated: false },
      { autoconnect: false },
    ]
  ) {
    const failed = await protection(config, () => Promise.resolve({ ...value, ...change }));
    assert(failed.state === "blocked");
  }
  const missing = () => Promise.reject(Error("private reason"));
  const result = await protection(config, missing);
  assert(result.state === "unavailable" && !JSON.stringify(result).includes("private reason"));
  assert(
    (await protection(defaultConfig("/tmp/guest", "demo"), missing)).state === "not applicable",
  );
  assert(
    (await protection(defaultConfig("/tmp/guest", "compose-vpn-local"), missing)).state ===
      "unconfirmed",
  );
  assert(fixedSampler(config));
  assert(
    !fixedSampler({ ...config, torlink: { ...config.torlink, baseUrl: "http://127.0.0.1:9000" } }),
  );
});

import { Automation, ownerView } from "../../src/owner/view.ts";
import { fixtureRules, synthetic } from "../owner_fixture.ts";

Deno.test("timeline order is global, all pages are reachable and the old key remains usable", () => {
  const { source, downloads } = synthetic(500);
  const meta = {
    observed: Date.now(),
    changed: Date.now(),
    revision: "time",
    stale: false,
    refreshing: false,
  };
  const commands = Array.from({ length: 125 }, (_, i) => ({
    id: crypto.randomUUID(),
    status: "Succeeded",
    mode: "resolve",
    subject: "e-102",
    started: 1000 + 2 * i,
    finished: 1001 + 2 * i,
  }));
  for (const timelineOrder of ["oldest", "newest"]) {
    const run = (timelinePage: number) =>
      ownerView(
        source,
        downloads,
        Automation.parse(fixtureRules),
        meta,
        meta,
        { item: "e-102", timelinePage, timelineOrder },
        false,
        commands,
      ).detail!;
    const first = run(1);
    assert(first.work.actions.every((a) => a.disabled));
    const all = [first, run(2), run(3)].flatMap((d) => d.timeline);
    assert(first.timeline.length === 120 && first.timelineCount === all.length);
    assert(
      all.every((r, i) =>
        !i || (timelineOrder === "oldest" ? all[i - 1].at <= r.at : all[i - 1].at >= r.at)
      ),
    );
    const ops = all.filter((a) => a.source === "Command");
    assert(ops.length === 250 && ops.every((o) => o.command === o.attempt && o.actor === "board"));
    assert(new Set(ops.map((r) => r.command)).size === 125);
  }
});
