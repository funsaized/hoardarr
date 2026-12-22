/** The access reference must match the role and socket allowlists exactly. */
import { strict as assert } from "node:assert";
import { ownerReads } from "../../src/owner/owner-protocol.ts";
import { OwnerVerb } from "../../extensions/models/_lib/owner_journal.ts";
import { permittedOperations } from "../../src/library_contract.ts";
import { operationCatalog } from "../../src/owner/reference.js";

const source = new URL("../../docs/reference/terminal-access.md", import.meta.url);
const root = new URL("../../", import.meta.url);
const code = (cell: string) => Array.from(cell.matchAll(/\x60([^\x60]+)\x60/g), (m) => m[1]);
const table = (section: string) =>
  Deno.readTextFileSync(source).split("## " + section + "\n")[1].split("\n## ")[0]
    .split("\n").filter((line) => line.startsWith("|")).slice(2).map((line) =>
      line.split("|").slice(1, -1).map((s) => s.trim())
    );

Deno.test("owner job rows cover every socket read and effect, including six fixed forms", () => {
  const rows = table("Owner controls");
  assert.equal(rows.length, 13);
  assert.equal(new Set(rows.map((r) => r[0])).size, rows.length);
  const read = new Set(rows.flatMap((row) => code(row[2])));
  const effects = new Set(rows.flatMap((row) => code(row[3])));
  assert.deepEqual(read, new Set(ownerReads));
  assert.deepEqual(effects, new Set(OwnerVerb.options));
  assert.equal([...effects].filter((v) => v.startsWith("operations.")).length, 6);
  for (const row of rows) assert(row.length === 5 && row.every(Boolean), row[0]);
});

Deno.test("the documented v1 permissions match the operator, terminal, Pi and external worker", () => {
  const rows = table("Script and agent access");
  for (
    const [role, rights] of [
      ["terminal-owner", ["Owner"]],
      ["board", ["Owner"]],
      ["pi", ["Worker"]],
      ["adapter.local", ["Worker"]],
      ["operator", ["Worker", "Owner", "Operator"]],
    ] as const
  ) {
    const documented = rows.filter((row) => ["Shared", ...rights].includes(row[0])).flatMap((row) =>
      code(row[1])
    );
    assert.deepEqual(documented.sort(), permittedOperations(role).sort(), role);
  }
});

Deno.test("the shell reference accounts for every CLI verb and retains the versioned operation forms", () => {
  const commands = table("Operator shell").flatMap((row) => code(row[1]));
  const cli = Deno.readTextFileSync(new URL("cli/main.ts", root));
  const verbs = [...cli.matchAll(/action === "([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(new Set(commands.map((cmd) => cmd.split(" ")[0])), new Set(verbs));
  for (const form of operationCatalog.operations) {
    assert(commands.includes(form.command), form.command);
  }
});
