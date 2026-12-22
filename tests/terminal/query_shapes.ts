// The diagnostic times individual CLI processes. Use exactly the expressions
// and ordering of the read service. Never emit a record or a repository path.
import { fields, metadata, reconcile, scope } from "../../src/owner/catalog-model.ts";
import { QuerySession } from "../../src/query_session.ts";
import { queryPages } from "../../src/swamp.ts";
import { storageFixture } from "./storage_fixture.ts";

const { repo } = await storageFixture();
if (Deno.args[0] === "--models") {
  // Capture the real inventory request on a separate untimed reading.
  // The performance probe should never maintain its own list of specs.
  const db = new QuerySession(repo);
  let models: Record<string, string[]> | undefined;
  try {
    await reconcile({
      query: db.query.bind(db),
      hint: () => db.hint(),
      inventory(scope) {
        models = scope;
        return db.inventory(scope);
      },
    });
    if (!models) throw Error("Missing inventory request");
    console.log(JSON.stringify(models));
  } finally {
    db.close();
  }
  Deno.exit(0);
}
const shapes: Record<string, string[]> = {};
for (
  const [label, filter, select, limit] of [
    ["empty", "false", "id", 16384],
    ["ids", scope, "id", 16384],
    ["inventory", Deno.args[0] === "--all" ? "true" : scope, metadata, 16384],
    ["first_page_metadata", scope, metadata, 5000],
    ["first_page_bodies", scope, fields, 5000],
  ] as const
) {
  await queryPages(filter, select, limit, (args) => {
    shapes[label] = [...args, "--json"];
    return Promise.resolve({ results: [], limited: false });
  });
}
console.log(JSON.stringify(shapes));
