import { strict as assert } from "node:assert";
import { ConfigSchema, defaultConfig } from "../src/config.ts";
import { assertFixtureSettled, fixtureReservations } from "../src/install.ts";

const repo = "/tmp/demo";
const demo = defaultConfig(repo + "/payload", "demo");
const now = new Date().toISOString();
const uuid = () => crypto.randomUUID();

Deno.test("only the built-in demo storage pair uses fixture reservation writers", () => {
  assert(fixtureReservations(demo, repo));
  assert(!fixtureReservations({ ...demo, profile: "compose-vpn-local" }, repo));
  for (const role of ["downloader", "destination", "search", "network"]) {
    const other = { ...demo, providers: { ...demo.providers, [role]: "custom" } };
    assert(!fixtureReservations(other, repo), role);
    assert.throws(
      () => ConfigSchema.parse({ ...other, curator: { automatic: true } }),
      /Automatic curator requires isolated fixture providers/,
    );
  }
  for (const root of ["library", "staging"]) {
    const other = { ...demo, paths: { ...demo.paths, [root]: "/tmp/external" } };
    assert(!fixtureReservations(other, repo), root);
  }
});

Deno.test("a custom destination accepts settled demo history but cannot strand reservations", () => {
  const charge = {
    week: "2026-12-14",
    attempt: uuid(),
    target: "m-8",
    source: "brief",
    estimate: 10,
    reserved: 12,
    rule: uuid(),
    uncertain: false,
  };
  const space = {
    target: "m-8",
    hash: "f".repeat(40),
    acquisition: "copy",
    owner: uuid(),
    stage: 0,
    copy: 10,
    scratch: 32,
    phase: "complete",
  };
  const ledger = (bill: unknown, item = space) => ({
    spec: "reservation",
    data: {
      space: [item],
      account: { charges: [bill], decisions: [] },
    },
  });
  const settled = { ...charge, actual: 9 };
  assertFixtureSettled([]);
  assertFixtureSettled([ledger(settled)]);
  for (const phase of ["adding", "active", "publishing"]) {
    assert.throws(
      () => assertFixtureSettled([ledger(settled, { ...space, phase })]),
      /pending reservations/,
    );
  }
  for (
    const pending of [charge, { ...charge, requestId: "queued" }, { ...settled, uncertain: true }]
  ) {
    assert.throws(() => assertFixtureSettled([ledger(pending)]), /pending reservations/);
  }
  assert.throws(() => assertFixtureSettled([ledger(settled), ledger(settled)]), /Ambiguous/);
  assert.throws(() => assertFixtureSettled([{ spec: "reservation", data: {} }]));
});

Deno.test("changing demo providers keeps an unresolved release choice or switch on hold", () => {
  const rev = "a".repeat(64);
  const choice = (mode: string) => ({
    spec: "releaseChoice",
    data: {
      target: "m-1",
      acquisition: rev,
      actor: "terminal-owner",
      installation: uuid(),
      generation: uuid(),
      key: uuid(),
      policy: rev,
      evidence: rev,
      edition: uuid(),
      expires: now,
      mode,
      attempts: 0,
    },
  });
  for (const mode of ["choose", "switch", "hold"]) {
    assert.throws(() => assertFixtureSettled([choice(mode)]), /saved release choice/);
  }
  const journal = (phase: string) => ({
    spec: "releaseSwitch",
    data: {
      key: "m-1",
      attemptId: uuid(),
      oldHash: "a".repeat(40),
      oldName: "partial",
      candidate: {
        infoHash: "b".repeat(40),
        name: "replacement",
        sizeBytes: 100,
        rank: 2,
        selectedAt: now,
      },
      session: uuid(),
      bytes: 10,
      owner: uuid(),
      createdAt: now,
      partial: null,
      phase,
      updatedAt: now,
    },
  });
  for (const phase of ["planned", "detaching", "detached", "retained", "adding"]) {
    assert.throws(() => assertFixtureSettled([journal(phase)]), /release switch/);
  }
  assertFixtureSettled([choice("automatic"), journal("committed"), journal("cancelled")]);
});
