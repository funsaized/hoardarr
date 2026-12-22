/** An observation only. The writer rechecks the applicable grant and limits at admission. */
import { z } from "npm:zod@4.5.1";
import { Brief } from "../../extensions/models/_lib/briefs.ts";
import { CuratorPolicy } from "../../extensions/models/_lib/curator.ts";
import { Ledger, outstanding } from "../../extensions/models/_lib/media_reservation.ts";
import { weekStart } from "../../extensions/models/_lib/release_feed.ts";
import type { Config } from "../config.ts";
import { queryData } from "../swamp.ts";

const Query = z.strictObject({ offset: z.int().min(0).max(1_000_000).default(0) });
const Entry = z.discriminatedUnion("spec", [
  z.object({ spec: z.literal("brief"), name: z.string(), data: Brief }),
  z.object({ spec: z.literal("reservation"), name: z.literal("media-reservations"), data: Ledger }),
]);

export function authority(config: Config, input: unknown, records: unknown[], at: Date) {
  const { offset } = Query.parse(input);
  const briefs = new Map<string, z.infer<typeof Brief>>();
  let ledger: z.infer<typeof Ledger> | undefined;
  for (const raw of records) {
    const row = Entry.parse(raw);
    if (row.spec === "reservation") {
      if (ledger) throw Error("Duplicate reservation ledger");
      ledger = row.data;
    } else {
      if (row.name !== "brief-" + row.data.id || briefs.has(row.data.id)) {
        throw Error("Ambiguous rule");
      }
      briefs.set(row.data.id, row.data);
    }
  }
  const week = weekStart(at);
  const grants = ledger?.desk?.rules ?? [];
  const grantFor = new Map(grants.map((g) => [g.rule, g]));
  if (grantFor.size !== grants.length) throw Error("Ambiguous grants");
  const rules = Array.from(new Set([...briefs.keys(), ...grantFor.keys()])).sort().map((id) => {
    const brief = briefs.get(id);
    const grant = grantFor.get(id);
    return { id, brief, grant };
  });
  const configured = [...briefs.values()].filter((r) => r.settings.acquisition === "automatic");
  const costs = ledger?.desk?.costs ?? [];
  const policy = CuratorPolicy.parse(config.curator ?? {});
  const charges = ledger?.account.charges ?? [];
  const held = outstanding(ledger ?? { space: [], account: { charges: [], decisions: [] } });
  const sum = (items: number[]) => z.int().nonnegative().parse(items.reduce((a, b) => a + b, 0));
  return {
    offset,
    total: rules.length,
    rows: rules.slice(offset, offset + 12),
    at: at.toISOString(),
    week,
    unpaused: configured.filter((r) => !r.paused).length,
    paused: configured.filter((r) => r.paused).length,
    grants: grants.length,
    policy,
    regional: {
      enabled: config.interests.movies,
      region: config.interests.region,
      limit: config.interests.limit,
    },
    schedule: config.schedule.enabled,
    inbox: config.guest ? config.guest.inboxAgent ?? "pi" : "external",
    identity: !!config.guest && config.guest.identityAgent !== false,
    reservations: {
      recorded: !!ledger,
      outstanding: held.length,
      stageBytes: sum(held.map((h) => h.stage)),
      copyBytes: sum(held.map((h) => h.copy)),
      scratchBytes: sum(held.map((h) => h.scratch)),
      unresolved: charges.filter((c) => c.uncertain).length,
      recordedThisWeek: charges.filter((c) => c.week === week).length,
    },
    costs: {
      heldMicros: sum(costs.filter((c) => c.actual === undefined).map((c) => c.maximum)),
      settledMicros: sum(costs.filter((c) => c.week === week).map((c) => c.actual ?? 0)),
      unresolved: costs.filter((c) => c.unknown).length,
    },
  };
}

export async function readAuthority(repo: string, config: Config, input: unknown) {
  Query.parse(input);
  const records = await queryData(
    repo,
    'modelName == "requests" && specName in ["brief","reservation"]',
    '{"name":name,"spec":specName,"data":content}',
  );
  return authority(config, input, records, new Date());
}
