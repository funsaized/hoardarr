import { join } from "node:path";
import { deepStrictEqual, rejects } from "node:assert/strict";
import { temporary } from "./helpers.ts";
import { supersededFiles } from "../src/upgrade_files.ts";

Deno.test("preflight holds on a changed legacy file and an empty extra directory", () =>
  temporary(async (repo) => {
    deepStrictEqual(await supersededFiles(repo), []);
    await Deno.mkdir(join(repo, "deploy", "board", "extra"), { recursive: true });
    await rejects(supersededFiles(repo), /Preserve it/);
    await Deno.mkdir(join(repo, "src"));
    const path = join(repo, "src", "board_policy.ts");
    await Deno.writeTextFile(path, "edited");
    await rejects(supersededFiles(repo), /board_policy/);
    deepStrictEqual(await Deno.readTextFile(path), "edited");
  }));

Deno.test("preflight rejects a symlink at every depth before following it", () =>
  temporary(async (repo) => {
    const path = join(repo, "deploy");
    const dest = join(repo, "private");
    await Deno.mkdir(dest);
    await Deno.symlink(dest, path);
    await rejects(supersededFiles(repo), /Preserve it/);
    await Deno.remove(path);
    await Deno.mkdir(path);
    await Deno.symlink(dest, join(path, "devvm"));
    await rejects(supersededFiles(repo), /Preserve it/);
    await Deno.remove(join(path, "devvm"));
    await Deno.mkdir(join(path, "board"));
    await Deno.symlink(dest, join(path, "board", "stock"));
    await rejects(supersededFiles(repo), /Preserve it/);
    deepStrictEqual(await Deno.readLink(join(path, "board", "stock")), dest);
  }));

Deno.test("copying a replacement checkout refuses linked destinations and keeps unrelated contents", () =>
  temporary(async (root) => {
    const { copyTree } = await import("../src/install.ts");
    const app = join(root, "app"), repo = join(root, "checkout");
    await Deno.mkdir(join(app, "tools"), { recursive: true });
    await Deno.mkdir(repo);
    const saved = join(root, "saved");
    const name = join(repo, "tools", "one.ts");
    await Deno.writeTextFile(saved, "protected");
    await Deno.writeTextFile(join(app, "tools", "one.ts"), "new");
    await Deno.symlink(root, join(repo, "tools"));
    await rejects(copyTree(app, repo), /Preserve it/);
    await Deno.remove(join(repo, "tools"));
    await Deno.mkdir(join(repo, "tools"));
    await Deno.link(saved, name);
    await rejects(copyTree(app, repo), /Preserve it/);
    await Deno.remove(name);
    await Deno.symlink(saved, name);
    await rejects(copyTree(app, repo), /Preserve it/);
    await Deno.remove(name);
    await Deno.writeTextFile(join(repo, "tools", "extra"), "custom");
    await copyTree(app, repo);
    deepStrictEqual(await Deno.readTextFile(saved), "protected");
    deepStrictEqual(await Deno.readTextFile(name), "new");
    deepStrictEqual(await Deno.readTextFile(join(repo, "tools", "extra")), "custom");
  }));
