import { compareRecords, LibraryExport, validateExport } from "../models/_lib/library_inventory.ts";
import { compareInventories, InventorySchema } from "../models/_lib/migration.ts";
import { MappingSchema } from "../models/_lib/migration_actions.ts";

/** Compare library evidence across a migration without authorizing changes. */
export const report = {
  name: "@funsaized/hoardarr/migration-comparison",
  scope: "method",
  description:
    "Compare preserved identities, catalog fields and delivery evidence without locators",
  execute: (context: { methodArgs?: Record<string, unknown> }) => {
    const args = context.methodArgs ?? {};
    if (
      LibraryExport.safeParse(args.before).success && LibraryExport.safeParse(args.after).success
    ) {
      const before = validateExport(args.before), after = validateExport(args.after);
      const diff = compareRecords(before.records, after.records);
      const result = {
        ...diff,
        passed: diff.passed && before.installation === after.installation,
        records: before.records.length,
      };
      return {
        json: result,
        markdown: `Library comparison ${
          result.passed ? "passed" : "failed"
        }. Compared ${result.records} source records.`,
      };
    }
    const before = InventorySchema.safeParse(args.before),
      after = InventorySchema.safeParse(args.after);
    if (!before.success || !after.success) {
      return {
        json: { passed: false, reason: "No validated inventory pair supplied" },
        markdown: "No validated inventory pair supplied; migration is unverified.",
      };
    }
    const mappings = MappingSchema.safeParse(args.mappings);
    const result = compareInventories(
      before.data,
      after.data,
      mappings.success ? mappings.data : [],
    );
    return {
      json: result,
      markdown: `Migration comparison: ${
        result.passed ? "passed" : "failed"
      }. ${result.catalogCount} catalog records; ${result.differences.length} differences. This report does not authorize cutover.`,
    };
  },
};
