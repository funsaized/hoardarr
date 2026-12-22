// No installation entry point. An explicitly seeded private folder is mandatory.
import { serve } from "../../src/owner/service.ts";
import { start } from "./fixture.ts";
import { runFixture } from "./serve_fixture.ts";
const [root] = Deno.args;
if (!root || !root.startsWith("/tmp/") || !(await Deno.lstat(root + "/seed")).isFile) {
  throw Error("Seed a disposable fixture first");
}
const reader = Deno.args[1] ?? "session";
if (reader !== "session" && reader !== "paged") throw Error("Unknown reader");
const sourceNotices = Deno.args[2] === "notice" || (reader === "paged" && Deno.args[2] !== "poll");
const runtime = Deno.args[3] ?? root;
if (runtime !== root && !/^\/tmp\/tmp[\w-]+$/.test(runtime)) throw Error("Invalid runtime");
const server = await serve(runtime, { ...start(root), reader, sourceNotices });
await runFixture(server, runtime);
