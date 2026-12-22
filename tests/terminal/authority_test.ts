import { strict as assert } from "node:assert";
import { authority } from "../../src/owner/authority.ts";
import { ConfigSchema, defaultConfig } from "../../src/config.ts";
import { nativeConfig } from "../native_config.ts";
import { guestAssets } from "../../src/native.ts";
import { temporary } from "../helpers.ts";

const now = new Date("2026-12-21T05:30:00Z");
const week = "2026-12-21";

Deno.test("fresh production profiles keep intake optional and upgrades retain the previous choice", async () => {
  const compose = defaultConfig("/tmp/empty", "compose-vpn-local");
  assert(!compose.interests.movies && !compose.schedule.enabled && !compose.curator?.automatic);
  assert(defaultConfig("/tmp/empty", "demo").interests.movies);
  assert(ConfigSchema.parse({ ...compose, interests: { region: "US" } }).interests.movies);
  await temporary(async (dir) => {
    const previous = nativeConfig(dir);
    const initial = authority(previous, {}, [], now);
    assert.equal(initial.inbox, "pi");
    assert(initial.identity && initial.regional.enabled);
    const fresh = ConfigSchema.parse({
      ...previous,
      interests: compose.interests,
      guest: { ...previous.guest, inboxAgent: "external", identityAgent: false },
    });
    await guestAssets(fresh, fresh.guest!.repoRoot, dir);
    const swamp = await Deno.readTextFile(dir + "/hoardarr-swamp.service");
    assert(!/hoardarr-(identity|inbox)-agent/.test(swamp));
    assert(swamp.includes("hoardarr-inbox.timer") && swamp.includes("hoardarr-library.socket"));
    const current = authority(fresh, {}, [], now);
    assert.equal(current.inbox, "external");
    assert(!current.identity && !current.regional.enabled && !current.policy.automatic);
    assert.equal(current.policy.modelMicros, 0);
  });
});

Deno.test("authority pages keep the issuer, stopped rules and unresolved holds across the weekly boundary", () => {
  const config = defaultConfig("/tmp/empty", "demo");
  const rules = Array.from({ length: 13 }, (_, i) => {
    const id = crypto.randomUUID();
    return {
      spec: "brief",
      name: "brief-" + id,
      data: {
        id,
        owner: "installation",
        revision: i + 1,
        actor: i % 2 ? "board" : "operator",
        changedAt: now.toISOString(),
        paused: i === 0,
        settings: { text: "Rule " + i, acquisition: i > 1 ? "suggestions" : "automatic" },
      },
    };
  });
  const ledger = {
    spec: "reservation",
    name: "media-reservations",
    data: {
      account: {
        charges: [{
          week: "2026-12-14",
          attempt: crypto.randomUUID(),
          target: "m-8",
          source: "brief",
          estimate: 2500,
          reserved: 3000,
          requestId: "pending",
          uncertain: true,
        }],
        decisions: [],
      },
      space: [],
      desk: {
        costs: [{ week: "2026-12-14", maximum: 45, key: crypto.randomUUID(), unknown: true }, {
          week,
          maximum: 45,
          actual: 25,
          key: crypto.randomUUID(),
          unknown: false,
        }],
      },
    },
  };
  const list = [...rules, ledger];
  const a = authority(config, {}, list, now),
    b = authority(config, { offset: 12 }, list.toReversed(), now);
  assert.equal(a.unpaused, 1);
  assert.equal(a.paused, 1);
  assert.equal(a.total, 13);
  assert.equal(a.rows.length, 12);
  assert.deepEqual(
    [...a.rows, ...b.rows].map((r) => [r.id, r.brief!.actor, r.brief!.revision]),
    rules.map((r) => [r.data.id, r.data.actor, r.data.revision]).sort(),
  );
  assert.equal(a.reservations.outstanding, 1);
  assert.equal(a.reservations.copyBytes, 3000);
  assert.equal(a.reservations.unresolved, 1);
  assert.equal(a.reservations.recordedThisWeek, 0);
  assert.deepEqual(a.costs, { heldMicros: 45, settledMicros: 25, unresolved: 1 });
  assert.throws(() => authority(config, {}, [...list, ledger], now));
  assert.throws(() => authority(config, {}, [...list, rules[0]], now));
  assert.throws(() => authority(config, { actor: "operator" }, list, now));
});
