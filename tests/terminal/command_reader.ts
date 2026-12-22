import { serve } from "../../src/owner/service.ts";
import { fixtureBinding } from "../../extensions/models/_lib/terminal_command.ts";
import { storageFixture } from "./storage_fixture.ts";
const { repo, root } = await storageFixture();
const binding = { ...await fixtureBinding(repo), uid: Deno.uid()! };
const server = await serve(root, {
  repo,
  path: root + "/checkpoint",
  reader: "session",
  sessionExecutable: Deno.args[0],
  binding,
});
console.log("Ready");
await server.done;
