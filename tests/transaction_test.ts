import { applyTransaction } from "../src/transaction.ts";
import { RollbackError } from "../src/transaction.ts";
import { recoverApplyTransaction } from "../src/transaction.ts";
import { hydratePublicExtensions } from "../src/install.ts";
import { deepStrictEqual, equal } from "node:assert/strict";
import { assert, rejects, temporary } from "./helpers.ts";

Deno.test("native upgrades enroll new image extensions in the existing datastore lock", () =>
  temporary(async (root) => {
    const cache = `${root}/image`, repo = `${root}/checkout`, datastore = `${root}/catalog`;
    const lock = `${datastore}/config/upstream_extensions.json`;
    const browser = "@mgreten/agent-browser-batch";
    const old = {
      "@funsaized/torlink": { version: "existing" },
      "@local/custom": { version: "1" },
    };
    const newPackage = { version: "2026.11.03.1", checksum: "pinned" };
    await Deno.mkdir(`${cache}/pulled-extensions/${browser}`, { recursive: true });
    await Deno.mkdir(`${datastore}/config`, { recursive: true });
    await Deno.writeTextFile(lock, JSON.stringify(old));
    await Deno.writeTextFile(
      `${cache}/upstream_extensions.json`,
      JSON.stringify({
        "@funsaized/torlink": { version: "image" },
        [browser]: newPackage,
      }),
    );
    await Deno.writeTextFile(
      `${cache}/pulled-extensions/${browser}/manifest.yaml`,
      "image extension",
    );
    await hydratePublicExtensions(cache, repo, datastore);
    const updated = await Deno.readTextFile(lock);
    deepStrictEqual(JSON.parse(updated), { ...old, [browser]: newPackage });
    equal(
      await Deno.readTextFile(`${repo}/.swamp/config/pulled-extensions/${browser}/manifest.yaml`),
      "image extension",
    );
    await hydratePublicExtensions(cache, repo, datastore);
    equal(await Deno.readTextFile(lock), updated);
  }));
Deno.test("failed configuration application restores definitions and state without touching other user files", () =>
  temporary(async (root) => {
    await Deno.mkdir(`${root}/models`, { recursive: true });
    await Deno.mkdir(`${root}/.swamp`, { recursive: true });
    await Deno.writeTextFile(`${root}/models/existing.yaml`, "original definition");
    await Deno.writeTextFile(`${root}/.swamp/catalog-fixture`, "terminal state");
    await Deno.writeTextFile(`${root}/private-user-file`, "untouched");
    await rejects(() =>
      applyTransaction(root, async () => {
        await Deno.writeTextFile(`${root}/models/existing.yaml`, "broken update");
        await Deno.writeTextFile(`${root}/models/new.yaml`, "new definition");
        await Deno.writeTextFile(`${root}/.swamp/catalog-fixture`, "changed");
        throw new Error("Validation failed");
      })
    );
    assert(await Deno.readTextFile(`${root}/models/existing.yaml`) === "original definition");
    assert(await Deno.readTextFile(`${root}/.swamp/catalog-fixture`) === "terminal state");
    assert(await Deno.readTextFile(`${root}/private-user-file`) === "untouched");
    await rejects(() => Deno.stat(`${root}/models/new.yaml`));
    await applyTransaction(root, async () => {
      await Deno.writeTextFile(`${root}/models/new.yaml`, "valid");
    });
    assert(await Deno.readTextFile(`${root}/models/new.yaml`) === "valid");
  }));

Deno.test("native configuration rollback preserves external managed state and keeps its durable journal", () =>
  temporary(async (root) => {
    const repo = `${root}/checkout`, external = `${root}/durable`, journals = `${root}/maintenance`;
    await Deno.mkdir(`${repo}/workflows`, { recursive: true });
    await Deno.mkdir(external);
    await Deno.writeTextFile(`${repo}/workflows/media.yaml`, "original UUID");
    await Deno.writeTextFile(`${external}/opaque-state`, "latest authoritative receipt");
    await rejects(() =>
      applyTransaction(repo, async () => {
        await Deno.writeTextFile(`${repo}/workflows/media.yaml`, "invalid generation");
        await Deno.writeTextFile(`${external}/opaque-state`, "incomplete configuration update");
        throw new Error("synthetic apply failure");
      }, { externalManaged: [external], journalRoot: journals, owner: crypto.randomUUID() })
    );
    assert(await Deno.readTextFile(`${repo}/workflows/media.yaml`) === "original UUID");
    assert(await Deno.readTextFile(`${external}/opaque-state`) === "latest authoritative receipt");
    const directories = [];
    for await (const d of Deno.readDir(journals)) directories.push(d.name);
    assert(directories.length === 1);
    const journal = JSON.parse(
      await Deno.readTextFile(`${journals}/${directories[0]}/journal.json`),
    );
    assert(
      journal.phase === "rolled-back" && journal.archiveHashes["before.tar"] &&
        journal.archiveHashes["external-0.tar"],
    );
  }));

Deno.test("external work during a failed update prevents stale catalog rollback", () =>
  temporary(async (root) => {
    const repo = `${root}/checkout`, effects = `${root}/effects`;
    await Deno.mkdir(`${repo}/models`, { recursive: true });
    await Deno.mkdir(effects);
    await Deno.writeTextFile(`${repo}/models/catalog`, "before external work");
    let held = false;
    try {
      await applyTransaction(repo, async () => {
        await Deno.writeTextFile(`${repo}/models/catalog`, "newest receipt");
        await Deno.writeTextFile(
          `${effects}/intent.json`,
          JSON.stringify({ outcome: "external-work-may-have-occurred" }),
        );
        throw new Error("update failed after synthetic external effect");
      }, { journalRoot: `${root}/maintenance`, effectsRoot: effects, owner: crypto.randomUUID() });
    } catch (error) {
      held = error instanceof RollbackError;
    }
    assert(held, "unresolved ownership must be retained");
    assert(
      await Deno.readTextFile(`${repo}/models/catalog`) === "newest receipt",
      "a stale catalog must never replace newest evidence",
    );
  }));

Deno.test("an actual process exit during apply recovers from the durable checkpoint after writer termination", () =>
  temporary(async (root) => {
    const repo = `${root}/checkout`,
      external = `${root}/datastore`,
      maintenance = `${root}/maintenance`,
      owner = crypto.randomUUID();
    await Deno.mkdir(`${repo}/models`, { recursive: true });
    await Deno.mkdir(external);
    await Deno.writeTextFile(`${repo}/models/identity`, "preserved UUID");
    await Deno.writeTextFile(`${external}/state`, "preserved receipt");
    await Deno.chmod(repo + "/models/identity", 0o640);
    await Deno.chmod(external + "/state", 0o644);
    const module = new URL("../src/transaction.ts", import.meta.url).href;
    const script = `import {applyTransaction} from ${
      JSON.stringify(module)
    };\nconst [repo,external,journalRoot,owner]=Deno.args;\nawait applyTransaction(repo,async()=>{await Deno.writeTextFile(repo+'/models/identity','interrupted');await Deno.writeTextFile(external+'/state','interrupted');Deno.exit(88);},{externalManaged:[external],journalRoot,owner});\n`;
    await Deno.writeTextFile(`${root}/crash.ts`, script);
    const child = await new Deno.Command(Deno.execPath(), {
      args: ["run", "--allow-all", `${root}/crash.ts`, repo, external, maintenance, owner],
      stdout: "null",
      stderr: "piped",
    }).output();
    assert(child.code === 88, "writer really terminated inside the mutation");
    const entries = [];
    for await (const e of Deno.readDir(maintenance)) entries.push(e.name);
    const journal = `${maintenance}/${entries[0]}`;
    assert(JSON.parse(await Deno.readTextFile(journal + "/journal.json")).phase === "applying");
    const before = Deno.umask(0o077);
    try {
      await recoverApplyTransaction(repo, journal, {
        owner,
        externalManaged: [external],
        verifyNoWriters: async () => {
          assert(child.code === 88);
        },
      });
    } finally {
      Deno.umask(before);
    }
    equal((await Deno.stat(repo + "/models/identity")).mode! & 0o777, 0o640);
    equal((await Deno.stat(external + "/state")).mode! & 0o777, 0o644);
    assert(await Deno.readTextFile(`${repo}/models/identity`) === "preserved UUID");
    assert(await Deno.readTextFile(`${external}/state`) === "preserved receipt");
    await rejects(() =>
      recoverApplyTransaction(repo, journal, {
        owner,
        externalManaged: [external],
        verifyNoWriters: async () => {},
      })
    );
  }));

Deno.test("failed update restores notices and the exact set of license files", () =>
  temporary(async (root) => {
    await Deno.mkdir(root + "/licenses");
    await Deno.writeTextFile(root + "/licenses/reader", "previous");
    await Deno.writeTextFile(root + "/THIRD_PARTY_NOTICES.md", "previous");
    await rejects(() =>
      applyTransaction(root, async () => {
        await Deno.writeTextFile(root + "/THIRD_PARTY_NOTICES.md", "next");
        await Deno.writeTextFile(root + "/licenses/reader", "next");
        await Deno.writeTextFile(root + "/licenses/new", "extra");
        throw new Error("interrupt after license change");
      })
    );
    equal(await Deno.readTextFile(root + "/licenses/reader"), "previous");
    equal(await Deno.readTextFile(root + "/THIRD_PARTY_NOTICES.md"), "previous");
    await rejects(() => Deno.stat(root + "/licenses/new"));
  }));

Deno.test("interrupted version 1 journal leaves paths outside its archive scope alone", () =>
  temporary(async (root) => {
    const repo = root + "/checkout", directory = root + "/interrupted", owner = crypto.randomUUID();
    await Deno.mkdir(repo + "/licenses", { recursive: true });
    await Deno.mkdir(directory);
    await Deno.writeTextFile(repo + "/licenses/reader", "original");
    await Deno.writeTextFile(repo + "/THIRD_PARTY_NOTICES.md", "original");
    await Deno.writeTextFile(repo + "/README.md", "saved");
    const archive = directory + "/before.tar";
    const result = await new Deno.Command("tar", {
      args: ["-cf", archive, "-C", repo, "README.md"],
    }).output();
    assert(result.success);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await Deno.readFile(archive)))
      .toHex();
    await Deno.writeTextFile(
      directory + "/journal.json",
      JSON.stringify({
        schemaVersion: 1,
        repo,
        owner,
        phase: "applying",
        existing: ["README.md"],
        external: [],
        effectsRoot: null,
        effectsDigest: null,
        archiveHashes: { "before.tar": hash },
        updatedAt: new Date().toISOString(),
      }),
    );
    await Deno.writeTextFile(repo + "/README.md", "partial");
    await recoverApplyTransaction(repo, directory, {
      owner,
      externalManaged: [],
      verifyNoWriters: async () => {},
    });
    equal(await Deno.readTextFile(repo + "/README.md"), "saved");
    equal(await Deno.readTextFile(repo + "/licenses/reader"), "original");
    equal(await Deno.readTextFile(repo + "/THIRD_PARTY_NOTICES.md"), "original");
  }));

Deno.test("a private operator umask preserves owned mode bits on automatic rollback", () =>
  temporary(async (root) => {
    const repo = root + "/repo", store = root + "/store";
    await Deno.mkdir(repo);
    await Deno.mkdir(store);
    const files = [repo + "/README.md", store + "/receipt"];
    const modes = [0o640, 0o644];
    for (const [i, path] of files.entries()) {
      await Deno.writeTextFile(path, "before");
      await Deno.chmod(path, modes[i]);
    }
    const before = Deno.umask(0o077);
    try {
      await rejects(() =>
        applyTransaction(repo, async () => {
          for (const path of files) await Deno.writeTextFile(path, "changed");
          throw new Error("rollback");
        }, { externalManaged: [store] })
      );
    } finally {
      Deno.umask(before);
    }
    for (const [i, path] of files.entries()) {
      equal(await Deno.readTextFile(path), "before");
      equal((await Deno.stat(path)).mode! & 0o777, modes[i]);
    }
  }));
