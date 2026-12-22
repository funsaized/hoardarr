/** Exercise the installed projection against the real interrupted switch journal and publisher. */
import { deepStrictEqual as equal, match, ok } from "node:assert/strict";
import { Automation, ownerView } from "../../src/owner_view.ts";
import { fixtureRules, synthetic } from "../owner_fixture.ts";
import { rehearsal } from "../owner_switch.ts";

const rules = Automation.parse(fixtureRules);
const reading = () => ({
  observed: Date.now(),
  changed: Date.now(),
  revision: "checked",
  stale: false,
  refreshing: false,
});

Deno.test("a lost add response, independent delivery and stale telemetry keep separate owners", async () => {
  const drill = await rehearsal();
  const { source, downloads } = synthetic(118);
  const { receipt, pending, final } = drill;
  const project = (stage: "initial" | "switch" | "complete" | "offline", item = "e-103") => {
    const committed = stage === "complete" || stage === "offline";
    const rows = source.rows.map((r) => {
      if (!("hash" in r)) return r;
      const observation = drill.observations[r.episode - 1];
      const health = observation ? { ...observation, session: "fixture" } : r.health;
      if (r.key === "e-103" && stage !== "initial") {
        return {
          ...r,
          releaseSwitch: committed ? final : pending,
          health: committed ? undefined : health,
          hash: committed ? final.newHash : r.hash,
          attempts: committed ? 2 : 1,
        };
      }
      if (committed && r.key === receipt.key) {
        const { at, bytes } = receipt;
        return {
          ...r,
          state: "transferred",
          verified: true,
          delivered: at,
          cleaned: at,
          deliveries: [{ id: r.key + "@" + at, at, bytes }],
        };
      }
      return { ...r, health };
    });
    const live = downloads.map((r, i) => {
      const total = receipt.bytes;
      const progress = stage === "initial" ? r.progress : i === 0 ? 81 : i === 2 ? 1 : r.progress;
      return {
        ...r,
        total,
        progress,
        bytes: total * progress / 100,
        ...(stage !== "initial" && i === 0 ? { speed: 12340 } : {}),
        ...(stage !== "initial" && i === 2 ? { id: pending.newHash } : {}),
      };
    }).filter((_, i) => !(committed && i === 3));
    const receipts = committed
      ? [...source.receipts, receipt.key + "@" + receipt.at]
      : source.receipts;
    return ownerView(
      { ...source, rows, receipts },
      live,
      rules,
      reading(),
      { ...reading(), stale: stage === "offline" },
      { view: item === receipt.key ? "library" : "transfers", item },
    );
  };
  equal(drill.counts, [1, 1, 1]);
  equal(project("initial").detail?.work.reason, "alternate-eligible");
  const mid = project("switch");
  ok(mid.detail);
  equal(mid.detail.work.phase, "switching");
  equal(mid.detail.row.hash, pending.oldHash);
  equal(mid.detail.transfer?.id, pending.newHash);
  equal(mid.detail.row.releaseSwitch?.attemptId, pending.attemptId);
  equal(mid.detail.row.releaseSwitch?.bytes, 450000);
  equal(mid.items.filter((r) => r.key === "e-103").length, 1);
  equal(mid.items.find((r) => r.key === "e-102")?.progress, 7);
  equal([mid.summary.transfers, mid.summary.moving, mid.summary.waiting, mid.summary.verifying], [
    4,
    1,
    1,
    1,
  ]);
  const after = project("complete");
  equal(after.detail?.row.hash, "f".repeat(40));
  equal(after.detail?.row.releaseSwitch?.attemptId, pending.attemptId);
  equal(after.detail?.row.releaseSwitch?.phase, "committed");
  equal([after.summary.transfers, after.summary.verifying, after.summary.held], [3, 0, 26]);
  const gap = project("offline");
  ok(gap.live.stale);
  equal(gap.summary.waiting, 0);
  const restored = project("complete", receipt.key);
  equal(restored.live.stale, false);
  equal(restored.detail?.receiptCount, 1);
  equal(restored.detail?.receipts[0].at, receipt.at);
});

Deno.test("an incident follows its affected identities while a protection failure holds the transfer", () => {
  const { source, downloads } = synthetic();
  const rows = source.rows.map((r) =>
    "hash" in r ? { ...r, health: { ...r.health, networkReady: false } } : r
  );
  const incident = {
    source: "TVmaze",
    kind: "rate-limit",
    affected: ["e-101", "e-103"],
    observedAt: "2026-12-11T17:00:00Z",
    nextProbeAt: "2026-12-11T18:00:00Z",
  };
  const projected = ownerView(
    { ...source, rows, incidents: [incident] },
    downloads,
    rules,
    reading(),
    reading(),
    { view: "transfers", item: "e-101" },
  );
  equal(projected.detail?.work.reason, "network");
  equal(projected.incidents, []);
  const repairs = (affected: string[]) =>
    ownerView(
      { ...source, rows, incidents: [{ ...incident, affected }] },
      downloads,
      rules,
      reading(),
      reading(),
      { view: "repairs" },
    ).incidents;
  const current = repairs(incident.affected);
  equal(current.length, 1);
  equal(current[0].affectedCount, 2);
  match(current[0].subject, /^incident:[a-f0-9]{64}$/);
  equal(repairs(["e-103", "e-101"])[0].subject, current[0].subject);
  ok(repairs(["e-102", "e-103"])[0].subject !== current[0].subject);
});
