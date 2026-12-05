import { jsonCommand, queryData } from "./swamp.ts";
import { join } from "node:path";
import { z } from "npm:zod@4.5.1";
import { activeGeneration } from "../extensions/models/_lib/library_generation.ts";
import { durableJson } from "../extensions/models/_lib/durable.ts";
import type { Config } from "./config.ts";
import type { libraryIndex } from "../extensions/models/_lib/library_inventory.ts";

export const HistorySearch = z.strictObject({ text: z.string().trim().min(1).max(500) });
type Imported = ReturnType<typeof libraryIndex>;
export function searchImported(index: Imported, text: string) {
  const query = text.toLowerCase();
  const matches = new Set<string>();
  const labels = new Map<string, string>();
  for (const item of index.items) {
    labels.set(item.id, item.title);
    if ([item.title, item.id, item.key].some((s) => s.toLowerCase().includes(query))) {
      matches.add(item.id);
    }
  }
  const rows = [];
  for (const entry of index.crosswalk) {
    const [group, locator] = JSON.parse(entry.source) as [string, string];
    if (
      !entry.source.toLowerCase().includes(query) && !entry.refs.some((id) =>
        matches.has(id) || id === text
      ) && entry.digest !== text
    ) continue;
    rows.push({
      group,
      locator,
      record: entry.digest,
      title: entry.refs.map((id) => labels.get(id)).find(Boolean) ?? group,
    });
    if (rows.length === 40) break;
  }
  return rows;
}
export async function historySearch(config: Config, text: string) {
  const g = config.guest;
  const active = g && await activeGeneration(g.projectRoot, g.installationId);
  if (!active || !g) return { generation: null, rows: [] };
  const path = join(g.projectRoot, "instance/library-generations", active.name, "catalog.json");
  if (await Deno.realPath(path) !== path) throw Error("Unexpected history path");
  const index: Imported = JSON.parse(await Deno.readTextFile(path));
  return { generation: active.name, rows: searchImported(index, text) };
}

export const HistoryLocator = z.strictObject({
  group: z.string().min(1).max(80),
  locator: z.string().min(1).max(1000),
});
export async function historyRecord(config: Config, locator: z.infer<typeof HistoryLocator>) {
  const g = config.guest;
  if (!g) throw Error("No imported installation");
  const active = await activeGeneration(g.projectRoot, g.installationId);
  if (!active) throw Error("No selected generation");
  const directory = join(g.projectRoot, "instance/library-generations", active.name);
  const bundle = JSON.parse(await Deno.readTextFile(join(directory, "source.json")));
  const record = bundle.records.find((r: { group: string; key: string }) =>
    r.group === locator.group && r.key === locator.locator
  );
  if (!record) throw Error("Unknown imported record");
  const value = record.value;
  if (locator.group !== "execution" && (locator.group !== "swamp" || "content" in value)) {
    return value;
  }
  // Swamp keeps SQLite indexes beside the marker. The native control checkout lives on ext4.
  const reader = join(g.repoRoot, ".hoardarr-history-" + active.digest);
  await Deno.mkdir(reader, { recursive: true, mode: 0o700 });
  if (await Deno.realPath(reader) !== reader) throw Error("Unexpected history checkout path");
  const marker = JSON.parse(
    await Deno.readTextFile(join(directory, "history-checkout/.swamp.yaml")),
  );
  const localMarker = join(reader, ".swamp.yaml");
  try {
    if (
      await Deno.realPath(localMarker) !== localMarker ||
      JSON.stringify(JSON.parse(await Deno.readTextFile(localMarker))) !== JSON.stringify(marker)
    ) {
      throw Error("Historical reader points to a different datastore");
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
    await durableJson(localMarker, marker);
  }
  if (locator.group === "swamp") {
    const predicate = "modelId == " + JSON.stringify(value.modelId) + " && name == " +
      JSON.stringify(value.name) + " && version == " + Number(value.version);
    const found = await queryData<unknown>(
      reader,
      predicate,
      '{"content":content,"encoding":contentEncoding}',
    );
    if (found.length !== 1) {
      throw Error("Historical payload unavailable in the retained source generation");
    }
    return { record: value, payload: found[0] };
  }
  return await jsonCommand(
    ["workflow", "history", "get", z.uuid().parse(locator.locator)],
    reader,
  );
}
