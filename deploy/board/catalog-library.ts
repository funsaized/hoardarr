/** Projections available only to the authorized board. Never answer an adapter or
 * a command from this index. Validate and minimize at the same boundary as v1. */
import { z } from "npm:zod@4.5.1";
import { ArrivalReading, filePage, FileRecord } from "../../extensions/models/_lib/arrivals.ts";
import { Brief } from "../../extensions/models/_lib/briefs.ts";
import {
  BoardMessage,
  idInput,
  messagePage,
  pageInput,
  publicMessage,
} from "../../src/board_reading.ts";
import { briefData, BriefQuery, briefReading, ListBriefs } from "../../src/brief_reading.ts";
import { problem } from "../../src/library_contract.ts";
import type { Inventory } from "./catalog-model.ts";

export const indexedReads = new Set([
  "arrivals.get",
  "messages.list",
  "messages.get",
  "briefs.list",
  "briefs.get",
  "files.get",
]);
type BriefRow = { spec: string; data: unknown };
export function boardLibrary(entries: Inventory) {
  const messages = new Map<string, BoardMessage>();
  const receipts = new Map<string, ReturnType<typeof JSON.parse>[]>();
  const briefs: z.infer<typeof Brief>[] = [];
  const shared: BriefRow[] = [];
  const editions = new Map<string, BriefRow[]>();
  let arrivals: unknown = { through: null, seen: [] };
  function add(brief: string, row: BriefRow) {
    const list = editions.get(brief) ?? [];
    list.push(row);
    editions.set(brief, list);
  }
  for (const [[, model, , , spec, name], row, aux] of entries.values()) {
    if (!row) continue;
    const data = row.data;
    switch (spec) {
      case "message":
        messages.set(name, BoardMessage.parse(data));
        break;
      case "arrivalReading":
        if (name === "arrivals-owner") arrivals = data;
        break;
      case "deliveryReceipt": {
        const list = receipts.get(data.key) ?? [];
        list.push(aux);
        receipts.set(data.key, list);
        break;
      }
      case "movie": {
        const movie = { ...row, ...aux };
        for (const id of ["imdbId", "tmdbId", "catalogId", "localId"]) {
          if (movie[id] == null) delete movie[id];
        }
        shared.push({ spec, data: movie });
        break;
      }
      case "request":
        if (model === "archives") shared.push({ spec: "removal", data });
        else if (data.intent.media.mediaKind === "movie") {
          shared.push({ spec, data: { id: data.id, media: data.intent.media } });
        }
        break;
      case "artwork":
        if (row.imageRecord.subject.startsWith("m-")) shared.push({ spec, data: row.imageRecord });
        break;
      case "copyReading":
        shared.push({ spec, data });
        break;
      case "brief": {
        const brief = Brief.parse(data);
        briefs.push(brief);
        if (name === "brief-" + brief.id) add(brief.id, { spec, data });
        break;
      }
      case "briefRun":
        add(aux.brief.id, { spec, data: aux });
        break;
      case "briefDecision":
        add(data.brief, { spec, data });
        break;
    }
  }
  const inbox = [...messages.values()].filter((m) => !m.input.key.startsWith("slot/"))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  briefs.sort((a, b) => b.changedAt.localeCompare(a.changedAt) || a.id.localeCompare(b.id));
  // Do not copy the entire movie holding index per edition or per pick.
  let last: ReturnType<typeof briefData> | undefined;
  return (op: string, input: unknown, offline: boolean) => {
    const review = op.startsWith("messages.")
      ? "ask"
      : op.startsWith("briefs.")
      ? "discover"
      : "operations";
    try {
      switch (op) {
        case "arrivals.get":
          z.strictObject({}).parse(input);
          return ArrivalReading.parse(arrivals);
        case "files.get": {
          const args = FileRecord.parse(input);
          const list = receipts.get(args.subject) ?? [];
          return filePage(
            args.verifiedAt ? list.filter((r) => r.verifiedAt === args.verifiedAt) : list,
            args,
          );
        }
        case "messages.get": {
          const m = messages.get(idInput.parse(input).id);
          return m ? publicMessage(m) : problem("unavailable", review);
        }
        case "messages.list": {
          const { offset, limit } = pageInput.parse(input);
          return messagePage(inbox.slice(offset, offset + limit).map(publicMessage), limit);
        }
        case "briefs.list": {
          const { offset, limit } = ListBriefs.parse(input);
          return briefs.slice(offset, offset + limit);
        }
        case "briefs.get": {
          const args = BriefQuery.parse(input);
          if (last?.brief.id !== args.id) {
            last = briefData([...shared, ...editions.get(args.id) ?? []]);
          }
          return briefReading({ ...last, offline }, args);
        }
        default:
          return problem("unauthorized", "operations");
      }
    } catch (error) {
      if (error instanceof z.ZodError) return problem("invalid", review);
      if (
        review === "discover" && error instanceof Error && error.message.startsWith("Unknown brief")
      ) return problem("conflict", review);
      return problem("unavailable", review);
    }
  };
}
