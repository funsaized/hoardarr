import { deepStrictEqual } from "node:assert";
import { ConfigSchema, defaultConfig } from "../src/config.ts";
import { workflowDefinitions } from "../src/workflows.ts";
import { builtins, resolveProviders } from "../src/providers.ts";
import { validateBinding } from "../extensions/models/_lib/contracts.ts";
import { model as network } from "../extensions/models/network_session.ts";
import { nativeConfig } from "./native_config.ts";
import { assert, rejects } from "./helpers.ts";

type Step = {
  name: string;
  guard?: string;
  task: { inputs?: Record<string, unknown> };
  dependsOn: unknown[];
};
const steps = (workflow: Record<string, unknown>) =>
  (workflow.jobs as { steps: Step[] }[]).flatMap((job) => job.steps);

Deno.test("all deployment modes reconcile in-flight work without waiting or switching networks", () => {
  const configurations = [
    defaultConfig("/tmp/demo", "demo"),
    defaultConfig("/tmp/compose", "compose-vpn-local"),
    nativeConfig("/tmp/native"),
  ];
  const graphs = configurations.map((config) => workflowDefinitions(config, {}));
  for (const graph of graphs) {
    const root = graph.find((w) => w.name === "media")!;
    assert(!root.trigger, "fresh installations must not start scheduled downloads");
    const acquisition = graph.find((w) => w.name === "hoardarr-acquisition")!;
    const work = steps(acquisition);
    const observation = steps(graph.find((w) => w.name === "hoardarr-observation")!);
    assert(observation.find((s) => s.name === "snapshot")?.task.inputs?.tolerateFailure);
    assert(observation.find((s) => s.name === "snapshot-audited")?.guard);
    assert(!work.some((s) => s.task.inputs?.operation === "sync"));
    assert(!work.some((s) => s.task.inputs?.operation === "wait"));
    assert(
      steps(root).find((s) => s.name === "readiness")?.task.inputs?.operation === "assertReady",
    );
    const jobs = root.jobs as { name: string; dependsOn: { job: string }[] }[];
    assert(root.concurrency === 2);
    const deliveries = steps(root).filter((s) => s.name.startsWith("deliver-"));
    assert(
      deliveries.length === 1 &&
        (deliveries[0] as Step & { concurrency: number }).concurrency === 1,
    );
    for (const name of ["delivery", "online"]) {
      deepStrictEqual(jobs.find((j) => j.name === name)?.dependsOn.map((d) => d.job), ["initial"]);
    }
    deepStrictEqual(
      jobs.find((j) => j.name === "final-plan")?.dependsOn.map((d) => d.job),
      ["ownership", "initial", "delivery", "online"],
    );
    assert(
      !work.some((s) => s.name === "capacity") || work.find((s) => s.name === "capacity")?.guard,
    );
    deepStrictEqual(steps(graph.find((w) => w.name === "hoardarr-delivery")!).map((s) => s.name), [
      "reserve",
      "files",
      "prepare",
      "publish",
      "commit",
      "cleanup",
    ]);
    assert(!JSON.stringify(graph).match(/enterDownload|enterTransfer|host-bootstrap|torlink-unit/));
    const recovery = steps(graph.find((w) => w.name === "hoardarr-recovery")!);
    deepStrictEqual(recovery.map((s) => s.name), ["ownership", "snapshot", "reconcile"]);
    assert(recovery[1].task.inputs?.operation === "sync");
    assert(!recovery.some((s) => s.task.inputs?.tolerateFailure === true));
  }
  const acquisitionNames = (graph: Record<string, unknown>[]) =>
    steps(graph.find((w) => w.name === "hoardarr-acquisition")!).map((s) => s.name)
      .filter((name) => !["binding", "switch-releases"].includes(name));
  deepStrictEqual(acquisitionNames(graphs[1]), acquisitionNames(graphs[2]));
});

Deno.test("configured schedules use the same owned media workflow and never catch up missed ticks", () => {
  const config = defaultConfig("/tmp/demo", "demo");
  config.schedule.enabled = true;
  const graphs = workflowDefinitions(config, { media: "fixture-root" });
  const scheduled = graphs.filter((w) => w.trigger);
  assert(scheduled.length === 1 && scheduled[0].id === "fixture-root");
  deepStrictEqual(scheduled[0].trigger, {
    schedule: "0 2,8,14,22 * * *",
    inputs: { dryRun: false },
    catchUp: { policy: "none" },
  });
  const rootSteps = steps(scheduled[0]);
  assert(
    rootSteps.find((s) => s.name === "readiness")?.guard ===
      "${{ !inputs.acquire || (inputs.dryRun && !inputs.refresh) }}",
  );
  assert(rootSteps.some((s) => s.name === "acquire" && s.guard?.includes("inputs.dryRun")));
  assert(rootSteps.find((s) => s.name === "release"));
});

Deno.test("configuration rejects retired deployment inputs instead of silently accepting them", async () => {
  const config = defaultConfig("/tmp/demo", "demo");
  assert(config.schemaVersion === 2);
  for (
    const change of [
      { schemaVersion: 1 },
      { profile: "systemd-nordvpn-ssh" },
      { host: {} },
      { ssh: {} },
      { download: { ...config.download, timeoutSeconds: 86400 } },
    ]
  ) await rejects(() => ConfigSchema.parse({ ...config, ...change }));
  assert(
    !network.globalArguments.safeParse({
      guestInterface: "nordtun",
      guestProtocol: "OPENVPN_TCP",
      vpnCountry: "Netherlands",
    }).success,
  );
});

Deno.test("provider contracts require observation and reconciliation, without a blocking wait API", async () => {
  for (const descriptor of builtins) {
    for (const role of descriptor.roles) validateBinding(descriptor, role);
  }
  const selected = await resolveProviders(defaultConfig("/tmp/demo", "demo"));
  assert(!selected.downloader.methods.wait);
  assert(selected.network.methods.assertReady === "inspect");
});

Deno.test("native sampling fits the telemetry gap without scheduling acquisition", () => {
  const config = nativeConfig("/tmp/native");
  config.schedule.enabled = true;
  const graph = workflowDefinitions(config, {});
  const sampling = graph.find((w) => w.name === "hoardarr-transfer-sampling")!;
  deepStrictEqual(sampling.trigger, {
    schedule: "*/5 * * * *",
    inputs: {},
    catchUp: { policy: "none" },
  });
  deepStrictEqual(steps(sampling).map((s) => s.name), ["sample"]);
  assert(!JSON.stringify(sampling).includes("control"));
});
