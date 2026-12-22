import { localRuntime } from "../../src/library_migration.ts";
import { assert, rejects, temporary } from "../helpers.ts";

Deno.test("mapping binds installed code before and after a compatible image swap", () =>
  temporary(async (root) => {
    for (const dir of ["bin", "src", "cli", "deploy", "extensions/models", "extensions/reports"]) {
      await Deno.mkdir(root + "/" + dir, { recursive: true });
    }
    for (const name of ["deno.lock", "deno.json", "manifest.yaml", "src/old.ts"]) {
      await Deno.writeTextFile(root + "/" + name, "old");
    }
    const before = await localRuntime(root);
    await Deno.writeTextFile(root + "/private", "ignored");
    assert(await localRuntime(root) === before);
    await Deno.mkdir(root + "/terminal");
    await Deno.writeTextFile(root + "/terminal/hoardarr", "new");
    const current = await localRuntime(root);
    assert(current !== before);
    await Deno.writeTextFile(root + "/src/old.ts", "changed");
    assert(await localRuntime(root) !== current);
    await Deno.symlink(root + "/private", root + "/src/current.ts");
    await rejects(() => localRuntime(root));
  }));
