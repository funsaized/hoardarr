import { strict as assert } from "node:assert";
import { payload, temporary } from "./helpers.ts";
import { verifyArrivals } from "../extensions/models/_lib/arrivals.ts";
import { catalogEngine, type Job } from "../deploy/board/catalog-engine.ts";
import { type Binding, checkpoint } from "../deploy/board/catalog-state.ts";
import { boardTransport } from "../deploy/board/library-socket.ts";
import { swamp, withPreparedSwamp } from "../src/swamp.ts";
import { boardGuard } from "../deploy/board/guard.ts";
import { fixtureRules } from "./owner_fixture.ts";
import { Automation, ownerView } from "../src/owner_view.ts";
import { QuerySession } from "../src/query_session.ts";
import {
  type Descriptor,
  type Entry,
  fields,
  metadata,
  reconcile,
  restoreEntries,
  scope,
  type Source,
} from "../deploy/board/catalog-model.ts";
const epoch = "2026-08-01T00:00:00.000Z";
function record(name: string, number: number, at = epoch): Entry {
  const d: Descriptor = [
    "",
    "requests",
    "requests",
    "model",
    "arrivalMark",
    name,
    crypto.randomUUID(),
    1,
    at,
    77,
  ];
  return [d, { facet: "arrivalMark", data: { id: "m-" + number + "@" + epoch } }, {}];
}
class Fixture implements Source {
  constructor(public rows: Entry[]) {}
  hintValue = "same";
  calls = { full: 0, delta: 0, inventory: 0, close: 0 };
  pause?: Promise<void>;
  change?: () => void;
  blocked = false;
  missing = false;
  closed = false;
  async inventory<T>() {
    this.calls.inventory++;
    const rows = this.rows.map(([d]) => d);
    if (this.blocked) throw Error("Unavailable");
    if (this.pause) await this.pause;
    this.change?.();
    return structuredClone(rows) as T[];
  }
  query<T>(predicate: string, select: string) {
    if (select === metadata) {
      return Promise.resolve(
        structuredClone(this.rows.filter(([d]) => predicate.includes(d[6])).map(([d]) => d)) as T[],
      );
    }
    assert.equal(select, fields);
    if (predicate === scope) this.calls.full++;
    else this.calls.delta++;
    const result = this.missing
      ? []
      : this.rows.filter(([d]) => predicate === scope || predicate.includes(d[6]));
    return Promise.resolve(structuredClone(result) as T[]);
  }
  hint() {
    return Promise.resolve(this.hintValue);
  }
  close() {
    this.calls.close++;
    this.closed = true;
  }
}
const identity = (): Binding => ({
  installation: "demo",
  generation: "one",
  uid: Deno.uid()!,
  datastore: "test",
});
const rule = Automation.parse(fixtureRules);
const view = (available = true): Job => ({
  kind: "owner",
  input: {},
  downloads: [],
  commands: [],
  available,
  rules: rule,
  live: {
    revision: "first",
    stale: false,
    refreshing: false,
    observed: Date.now(),
    changed: Date.now(),
    source: "live",
  },
});
function engine(
  source: Fixture,
  binding: () => Promise<Binding> = () => Promise.resolve(identity()),
  path?: string,
) {
  const notices: string[] = [];
  const model = catalogEngine({ source, binding, path, publish: (kind) => notices.push(kind) });
  async function read(available = true) {
    const result = await model.request(view(available));
    return result as {
      catalog: { revision: string; stale: boolean; refreshing: boolean; observed: number };
    };
  }
  return { ...model, notices, read };
}
Deno.test("inventory compares all latest identities including ties, old dates, version reuse, rename, exclusion and collection", async () => {
  const db = new Fixture([record("alpha", 1), record("beta", 2)]);
  let { value } = await reconcile(db);
  const full = await reconcile(db, value);
  assert.equal(full.value, value);
  assert.equal(db.calls.full, 1);
  assert.equal(db.calls.delta, 0);
  for (
    const mutate of [
      () => db.rows.push(record("late", 3, "2020-01-01T00:00:00.000Z")),
      () => db.rows[1] = record("beta", 4),
      () => db.rows[0][0][5] = "renamed",
      () => db.rows.splice(1, 1),
      () => db.rows[1] = [record("late", 5)[0], { excluded: true }, {}] as Entry,
      () => db.rows.length = 0,
    ]
  ) {
    mutate();
    const previous = value;
    const result = await reconcile(db, previous);
    const independent = await reconcile(new Fixture(db.rows));
    assert.notEqual(result.value, previous);
    assert.deepEqual(result.value.source, independent.value.source);
    value = result.value;
  }
  assert.equal(value.entries.size, 0);
  assert.equal(db.calls.full, 1);
});
Deno.test("a reused version path cannot pair a replacement body with an earlier ID after a lost hint", async () => {
  const original = record("arrival", 1);
  const replacement = record("arrival", 2);
  class Replaced extends Fixture {
    override query<T>(predicate: string, select: string) {
      if (select === fields && predicate !== scope && this.rows[0] === original) {
        // Metadata was selected just before the old key was deleted and
        // recreated. Its version, byte count and timestamp are identical.
        this.rows = [replacement];
        return Promise.resolve(structuredClone([[original[0], replacement[1], {}]]) as T[]);
      }
      return super.query<T>(predicate, select);
    }
  }
  const db = new Replaced([]);
  const empty = await reconcile(db);
  db.rows = [original];
  const next = await reconcile(db, empty.value);
  const independent = await reconcile(new Fixture([replacement]));
  assert.deepEqual(next.value.entries, independent.value.entries);
  assert.deepEqual(next.value.source, independent.value.source);
});
Deno.test("a write between metadata and bodies, incomplete pages and invalid scope cannot publish a mixed generation", async () => {
  const db = new Fixture([record("first", 1)]);
  const old = await reconcile(db);
  db.rows.push(record("batch", 2));
  db.change = () => {
    db.rows = [record("batch", 3), record("late", 4)];
    db.hintValue = "another writer";
    db.change = undefined;
  };
  const next = await reconcile(db, old.value);
  assert.deepEqual(next.value.source, (await reconcile(new Fixture(db.rows))).value.source);
  assert.equal(old.value.entries.size, 1);
  db.missing = true;
  db.rows.push(record("missing", 5));
  const start = db.calls.inventory;
  await assert.rejects(reconcile(db, next.value), /stable/);
  assert.equal(db.calls.inventory - start, 5);
  db.missing = false;
  db.rows.push(db.rows[0]);
  await assert.rejects(reconcile(db, next.value), /Duplicate/);
  const broken = record("other", 5);
  broken[0][1] = "not-authorized";
  await assert.rejects(reconcile(new Fixture([broken])), /scope/);
  assert.throws(() => restoreEntries([[[1], {}, {}]]));
  assert.throws(() => restoreEntries([record("a", 1), record("a", 1)]));
});
Deno.test("a delayed reconciliation coalesces a burst, serves valid independent readers and fences strict reads after write", async () => {
  const db = new Fixture([record("a", 1)]), server = engine(db);
  const first = await server.read();
  const release = Promise.withResolvers<void>();
  db.pause = release.promise;
  const started = db.calls.inventory;
  const refreshing = server.refresh();
  while (db.calls.inventory === started) await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual((await server.read()).catalog, first.catalog);
  db.rows = [record("b", 2)];
  await Promise.all(
    Array.from({ length: 100 }, () => server.request({ kind: "invalidate", reason: "write" })),
  );
  let early = false;
  const strict = server.read(false).then((v) => {
    early = true;
    return v;
  });
  await new Promise((r) => setTimeout(r, 10));
  assert(!early);
  db.rows.push(record("concurrent", 3));
  release.resolve();
  await refreshing;
  const second = await strict;
  assert(!second.catalog.stale);
  assert.notEqual(second.catalog.revision, first.catalog.revision);
  assert.equal(db.calls.full, 1);
  assert.equal(db.calls.inventory, started + 2);
  assert.equal(server.notices.length, 2);
  server.close();
});
Deno.test("a background hint allows a marked preview, never through a write fence or for latest", async () => {
  const db = new Fixture([record("before", 1)]);
  const board = engine(db);
  const resume = Promise.withResolvers<void>();
  try {
    const first = await board.read(false);
    db.rows.push(record("outside", 2));
    db.hintValue = "outside";
    db.pause = resume.promise;
    const tick = board.tick();
    while (db.calls.inventory < 2) await new Promise((resolve) => setTimeout(resolve, 1));
    const strict = board.read(false);
    const job = view();
    assert(job.kind === "owner");
    const latest = board.request({ ...job, input: { receipt: "latest" } });
    const preview = board.read();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const prior = await Promise.race([preview, undefined]);
    assert.deepEqual(prior?.catalog, {
      ...first.catalog,
      stale: true,
      refreshing: true,
    });
    await board.request({ kind: "invalidate", reason: "write" });
    db.rows.push(record("committed", 3));
    const fenced = board.read();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(await Promise.race([strict, latest, fenced, "waiting"]), "waiting");
    resume.resolve();
    await tick;
    const current = await strict;
    assert.notEqual(current.catalog.revision, first.catalog.revision);
    assert(!current.catalog.stale && !current.catalog.refreshing);
    assert.deepEqual((await fenced).catalog, current.catalog);
    assert.deepEqual((await latest as typeof current).catalog, current.catalog);
    assert.equal(db.calls.inventory, 3);
  } finally {
    resume.resolve();
    board.close();
  }
});
Deno.test("a retry after a changed hint also covers every command committed before that retry", async () => {
  const db = new Fixture([record("before", 1)]);
  const board = engine(db);
  const first = await board.read(false);
  const before = db.calls.inventory;
  db.change = () => {
    db.change = undefined;
    db.rows.push(record("committed", 2));
    db.hintValue = "changed";
    void board.request({ kind: "invalidate", reason: "write" });
  };
  await board.refresh();
  const current = await board.read(false);
  assert.notEqual(first.catalog.revision, current.catalog.revision);
  assert.equal(current.catalog.stale, false);
  assert.equal(db.calls.full, 1);
  assert.equal(db.calls.delta, 1);
  assert.equal(db.calls.inventory, before + 2);
  board.close();
});
Deno.test("a stalled inventory cannot confirm a reading older than the validity window", async () => {
  const old = Date.now;
  let now = old();
  const db = new Fixture([record("early", 1)]);
  const board = engine(db);
  Date.now = () => now;
  try {
    db.change = () => {
      db.change = undefined;
      now += 30000;
      // The write hint was lost while the original read was stalled.
      db.rows.push(record("late", 2));
    };
    const value = await board.read(false);
    assert.equal(value.catalog.observed, now);
    assert.equal(db.calls.inventory, 2);
    assert.equal(db.calls.delta, 1);
    assert.equal(db.calls.full, 1);
    assert.equal(board.notices.length, 1);
    assert(!value.catalog.stale && !value.catalog.refreshing);
  } finally {
    board.close();
    Date.now = old;
  }
});
Deno.test("a matching hint received after expiry cannot satisfy a waiting strict read", async () => {
  const clock = Date.now;
  let now = clock();
  const db = new Fixture([record("initial", 1)]);
  const board = engine(db);
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<string>();
  Date.now = () => now;
  try {
    const first = await board.read(false);
    db.hint = () => {
      entered.resolve();
      return resume.promise;
    };
    const tick = board.tick();
    await entered.promise;
    db.rows.push(record("independent", 2));
    now += 20010;
    const previous = await board.read(true);
    assert(previous.catalog.refreshing || previous.catalog.stale);
    const strict = board.read(false);
    resume.resolve(db.hintValue);
    const [actual] = await Promise.all([strict, tick]);
    assert.equal(actual.catalog.observed, now);
    assert.notEqual(actual.catalog.revision, first.catalog.revision);
    assert(!actual.catalog.stale && !actual.catalog.refreshing);
    assert.equal(db.calls.full, 1);
    assert.equal(db.calls.inventory, 2);
    assert.equal(db.calls.delta, 1);
  } finally {
    resume.resolve(db.hintValue);
    board.close();
    Date.now = clock;
  }
});
Deno.test("save coalescing never postpones a fence or a due inventory, even under a burst", async () => {
  const old = Date.now;
  let now = old();
  const db = new Fixture([record("initial", 1)]);
  const board = engine(db);
  Date.now = () => now;
  try {
    const initial = await board.read(false);
    await board.request({ kind: "saving" });
    db.rows.push(record("save", 2));
    db.hintValue = "resource";
    await board.tick();
    assert.equal(db.calls.inventory, 1);
    db.hintValue = "report";
    await board.request({ kind: "invalidate", reason: "write" });
    const current = await board.read(false);
    assert.notEqual(initial.catalog.revision, current.catalog.revision);
    assert.equal(db.calls.inventory, 2);
    db.rows.push(record("outside", 3));
    db.hintValue = "another";
    await Promise.all(Array.from({ length: 100 }, () => board.request({ kind: "saving" })));
    now += 13500;
    await board.tick();
    assert.equal(db.calls.inventory, 3);
    assert.notEqual((await board.read()).catalog.revision, current.catalog.revision);
    await board.request({ kind: "saving" });
    now += 20500;
    assert.equal((await board.read(false)).catalog.observed, now);
    assert.equal(db.calls.inventory, 4);
    assert.equal(db.calls.full, 1);
  } finally {
    board.close();
    Date.now = old;
  }
});
Deno.test("missed hint eventually reconciles, storage failure backs off, replacement discards old generation", async () => {
  const old = Date.now;
  let time = old(), generation = "one", storage = true;
  const db = new Fixture([record("a", 1)]);
  const server = engine(
    db,
    () => storage ? Promise.resolve({ ...identity(), generation }) : Promise.reject(Error("Gone")),
  );
  Date.now = () => time;
  try {
    const first = await server.read();
    db.rows.push(record("b", 2));
    await server.tick();
    assert.equal((await server.read()).catalog.revision, first.catalog.revision);
    time += 13500;
    await server.tick();
    assert.notEqual((await server.read()).catalog.revision, first.catalog.revision);
    db.blocked = true;
    await server.refresh();
    assert((await server.read()).catalog.stale);
    const probes = db.calls.inventory;
    await Promise.all(Array.from({ length: 30 }, () => server.tick()));
    assert.equal(db.calls.inventory, probes);
    time += 1001;
    storage = false;
    await server.tick();
    await assert.rejects(server.read(), /No complete/);
    time += 3000;
    storage = true;
    generation = "two";
    db.blocked = false;
    db.rows = [];
    await server.tick();
    const restored = await server.read();
    assert(!restored.catalog.stale);
    assert.equal(db.calls.full, 2);
    assert(db.calls.close >= 2);
  } finally {
    Date.now = old;
    server.close();
  }
});
Deno.test("a restart frame uses current progress before restoring the inventory, never to satisfy a strict read", async () => {
  await temporary(async (root) => {
    const path = root + "/state", binding = identity();
    const d = record("catalog-movie-1", 1)[0];
    d[1] = "movie-catalog";
    d[4] = "movie";
    const movie = { title: "Example", tmdbId: 1, status: "wanted", previousDeliveries: [] };
    const db = new Fixture([[d, movie, {}]]);
    const { value, observed } = await reconcile(db);
    const revision = crypto.randomUUID();
    const store = checkpoint(path, binding);
    await store.write({ value, observed, changed: observed, revision });
    const live = [{
      id: "b".repeat(40),
      title: "Local",
      progress: 82,
      bytes: 82,
      total: 100,
      state: "downloading",
      seed: false,
    }];
    const job = view();
    assert(job.kind === "owner");
    const early = { ...job, rules: null, downloads: live };
    const pause = Promise.withResolvers<void>();
    db.pause = pause.promise;
    const replaced = structuredClone(db.rows[0]);
    replaced[0][6] = crypto.randomUUID();
    replaced[1].title = "Updated";
    db.rows[0] = replaced;
    const before = db.calls.inventory;
    const server = engine(db, () => Promise.resolve(binding), path);
    try {
      const detail = { ...early, input: { item: "m-1" } };
      const strict = server.request({ ...detail, available: false });
      const prior = await server.request(early);
      assert.equal(db.calls.inventory, before);
      const expected = ownerView(
        value.source,
        live,
        null,
        { revision, changed: observed, observed, refreshing: true, stale: true },
        job.live,
        {},
      );
      assert.deepEqual(prior, expected);
      assert.equal(expected.items[0].progress, 82);
      await server.request({ kind: "invalidate", reason: "write" });
      const next = server.request(detail);
      const waiting = await Promise.race([
        strict,
        next,
        new Promise((resolve) => setTimeout(() => resolve("waiting"), 10)),
      ]);
      assert.equal(waiting, "waiting");
      pause.resolve();
      for (const result of await Promise.all([strict, next])) {
        const current = result as typeof expected;
        assert(!current.catalog.stale && !current.catalog.refreshing);
        assert.notEqual(current.catalog.revision, revision);
        assert.equal(current.detail?.row.title, "Updated");
      }
    } finally {
      pause.resolve();
      server.close();
    }
    // The digest covers even the section that is only decoded later.
    const bytes = await Deno.readFile(path);
    bytes[bytes.length - 10] ^= 1;
    await Deno.writeFile(path, bytes);
    let frames = 0;
    assert.equal(
      await store.read(() => {
        frames++;
        return Promise.resolve();
      }),
      undefined,
    );
    assert.equal(frames, 0);
  });
});
Deno.test("a burst updates strict reads immediately and leaves one complete restart copy", async () => {
  await temporary(async (root) => {
    const path = root + "/copy", binding = identity(), store = checkpoint(path, binding);
    const db = new Fixture([record("first", 1)]);
    const board = engine(db, () => Promise.resolve(binding), path);
    async function waitForCopy(revision: string) {
      const deadline = performance.now() + 6000;
      while (performance.now() < deadline) {
        const copy = await store.read();
        if (copy?.revision === revision) return copy.value.entries.size;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw Error("Restart copy did not converge");
    }
    try {
      const first = await board.read(false);
      assert.equal(await waitForCopy(first.catalog.revision), 1);
      let prior = first.catalog.revision;
      for (let i = 2; i <= 4; i++) {
        db.rows.push(record("item-" + i, i));
        await board.request({ kind: "invalidate", reason: "write" });
        const { catalog } = await board.read(false);
        assert(!catalog.stale && !catalog.refreshing);
        assert.notEqual(catalog.revision, prior);
        prior = catalog.revision;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal((await store.read())?.revision, first.catalog.revision);
      assert.equal(await waitForCopy(prior), 4);
    } finally {
      board.close();
    }
  });
});
Deno.test("a private restart copy is historical until confirmation and bound to generation, owner, mount and contents", async () => {
  await temporary(async (root) => {
    const path = root + "/copy", binding = identity(), store = checkpoint(path, binding);
    const src = new Fixture([record("a", 1)]);
    const { value, observed } = await reconcile(src);
    const state = { value, observed, changed: observed, revision: crypto.randomUUID() };
    await store.write(state);
    assert.deepEqual((await store.read())?.value.source, state.value.source);
    for (
      const change of [{ uid: binding.uid + 1 }, { installation: "another" }, {
        datastore: "other",
      }, { generation: "two" }]
    ) {
      assert.equal(await checkpoint(path, { ...binding, ...change }).read(), undefined);
    }
    const release = Promise.withResolvers<void>();
    src.pause = release.promise;
    const server = engine(src, () => Promise.resolve(binding), path);
    const prior = await server.read();
    assert(prior.catalog.stale && prior.catalog.refreshing);
    const strict = server.read(false);
    src.rows.push(record("new", 2));
    await server.request({ kind: "invalidate", reason: "write" });
    let returned = false;
    const following = server.read().then((reading) => {
      returned = true;
      return reading;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const returnedBeforeVerification = returned;
    release.resolve();
    assert(!(await strict).catalog.stale);
    assert(!returnedBeforeVerification);
    assert.notEqual((await following).catalog.revision, prior.catalog.revision);
    server.close();
    await Deno.chmod(path, 0o644);
    assert.equal(await store.read(), undefined);
    await Deno.chmod(path, 0o600);
    await Deno.link(path, path + "-link");
    assert.equal(await store.read(), undefined);
    await Deno.remove(path + "-link");
    await Deno.symlink(path, path + "-sym");
    assert.equal(await checkpoint(path + "-sym", binding).read(), undefined);
    const bytes = await Deno.readFile(path);
    bytes[100] ^= 1;
    await Deno.writeFile(path, bytes);
    assert.equal(await store.read(), undefined);
    await Deno.writeTextFile(path, "broken");
    assert.equal(await store.read(), undefined);
    await Deno.remove(path);
    assert.equal(await store.read(), undefined);
    const empty = await reconcile(new Fixture([]));
    await store.write({ ...state, value: empty.value });
    assert.equal(await store.read(), undefined);
  });
});
Deno.test("an arrival must still identify exactly one matching manifest when the writer checks it", () =>
  temporary(async (root) => {
    const manifest = await payload(root);
    const receipt = {
      contractVersion: 1,
      key: manifest.key,
      provider: "fixture",
      destination: "fictional",
      verifiedAt: epoch,
      totalBytes: manifest.totalBytes,
      manifestSha256: manifest.aggregateSha256,
    };
    const opened = { subject: "m-1", verifiedAt: epoch, manifest: manifest.aggregateSha256 };
    const delivery = { item: opened.subject, manifest, receipt };
    const different = { ...delivery, item: "m-10" };
    const verify = (rows: unknown[], open = opened) =>
      verifyArrivals({
        queryData: (predicate, select) => {
          assert(predicate.includes('name.startsWith("delivery-m-1-")'));
          assert.equal(select, "attributes");
          return Promise.resolve(rows);
        },
        readModelData: () => Promise.resolve([]),
      }, [open]);
    await verify([different, delivery]);
    await assert.rejects(verify([different]), /Unknown verified delivery/);
    await assert.rejects(verify([delivery, delivery]), /ambiguous receipt/);
    await assert.rejects(verify([delivery], { ...opened, verifiedAt: "2026-08-01T00:00:00.001Z" }));
    await assert.rejects(verify([delivery], { ...opened, manifest: "0".repeat(64) }));
    const [entry] = manifest.entries;
    for (
      const change of [
        { totalBytes: manifest.totalBytes + 1 },
        { key: "2" },
        { entries: [{ ...entry, relativePath: "replacement.mkv" }] },
        { entries: [{ ...entry, sha256: "0".repeat(64) }] },
        { entries: [{ ...entry, relativePath: "../movie.mkv" }] },
      ]
    ) {
      await assert.rejects(verify([{ ...delivery, manifest: { ...manifest, ...change } }]));
    }
    // An imported delivery can have a legacy resource name. A miss in the
    // narrow query must still resolve and validate its payload independently.
    await verifyArrivals({
      queryData: () => Promise.resolve([]),
      readModelData: (model, spec) => {
        assert.deepEqual([model, spec], ["pipeline", "deliveryReceipt"]);
        return Promise.resolve([{ attributes: delivery }]);
      },
    }, [opened]);
  }));

Deno.test("a closed or blocked guard never opens admission or asserts that a missing mount is present", async () => {
  let gone = false, changes = 0, renewal = 0;
  const guard = boardGuard(
    () => changes++,
    () => renewal++,
    () =>
      gone
        ? Promise.reject(Error("missing"))
        : Promise.resolve({ owner: null, admission: "open", storage: rule.storage }),
  );
  assert.equal(guard.apply(rule).admission, "unknown");
  await guard.observe({ rules: rule });
  assert.equal(guard.apply(rule).admission, "open");
  gone = true;
  await guard.observe({ rules: rule });
  assert.equal(guard.apply(rule).storage, "unconfirmed");
  gone = false;
  await guard.observe({ rules: rule });
  assert.equal(renewal, 1);
  assert.equal(changes, 3);
});
Deno.test("back-to-back saves keep two private connections and never postpone a due policy check", async () => {
  await temporary(async (root) => {
    let time = 100;
    const path = root + "/board.sock";
    using listener = Deno.listen({ transport: "unix", path });
    const channel = boardTransport(path, () => time);
    await channel.prepare();
    using first = await listener.accept();
    time += 3000;
    await channel.prepare();
    using second = await listener.accept();
    assert.equal(channel.policyLead(), 12000);
    const reply = async (socket: Deno.UnixConn) => {
      const bytes = new Uint8Array(1024);
      const n = await socket.read(bytes);
      assert(n && await socket.read(bytes.subarray(n)) === null);
      await socket.write(new TextEncoder().encode('{"ok":true}'));
      await socket.closeWrite();
      return JSON.parse(new TextDecoder().decode(bytes.subarray(0, n)));
    };
    for (const socket of [first, second]) {
      const input = { op: "messages.put", id: time };
      const saved = channel.send(input);
      assert.equal(channel.policyLead(), 8000);
      assert.deepEqual(await reply(socket), input);
      assert.deepEqual(await saved, { ok: true });
      time += 1500;
    }
    time += 4000;
    assert.equal(channel.policyLead(), 12000);
    channel.close();
  });
});
Deno.test("a finished foreground command can replenish its peer before the next policy check", async () => {
  await temporary(async (root) => {
    let time = 0;
    const path = root + "/board.sock";
    using listener = Deno.listen({ transport: "unix", path });
    const channel = boardTransport(path, () => time);
    try {
      await channel.prepare();
      using first = await listener.accept();
      time += 3000;
      await channel.prepare();
      using peer = await listener.accept();
      time += 3000;
      const saved = channel.send({ op: "messages.put" });
      const bytes = new Uint8Array(1024);
      const n = await first.read(bytes);
      assert(n && await first.read(bytes.subarray(n)) === null);
      await first.write(new TextEncoder().encode('{"ok":true}'));
      await first.closeWrite();
      assert.deepEqual(await saved, { ok: true });
      time += 1500;
      await channel.prepare();
      assert.equal(channel.policyLead(), 8000);
      channel.close();
      assert.equal(await peer.read(bytes), null);
      const next = listener.accept().catch(() => null);
      await new Promise((resolve) => setTimeout(resolve, 10));
      using replacement = await Promise.race([next, null]);
      assert(replacement);
      assert.equal(await replacement.read(bytes), null);
    } finally {
      channel.close();
    }
  });
});
Deno.test("an idle board replaces one old writer without issuing a command or dropping its peer", async () => {
  await temporary(async (root) => {
    let time = 0;
    const path = root + "/board.sock";
    using listener = Deno.listen({ transport: "unix", path });
    const channel = boardTransport(path, () => time);
    try {
      await channel.prepare();
      using first = await listener.accept();
      time = 3000;
      await channel.prepare();
      using second = await listener.accept();
      const buffer = new Uint8Array(1024);
      const retired = first.read(buffer);
      time += 60000;
      await channel.prepare();
      // The old process must receive EOF without even a partial input.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        assert.equal(
          await Promise.race([
            retired,
            new Promise<string>((done) => {
              timer = setTimeout(() => done("not retired"), 500);
            }),
          ]),
          null,
        );
      } finally {
        clearTimeout(timer);
      }
      using replacement = await listener.accept();
      time += 59000;
      await channel.prepare();
      for (const socket of [second, replacement]) {
        const frame = { op: "messages.put", id: time++ };
        const saved = channel.send(frame);
        const n = await socket.read(buffer);
        assert(n && await socket.read(buffer.subarray(n)) === null);
        assert.deepEqual(JSON.parse(new TextDecoder().decode(buffer.subarray(0, n))), frame);
        await socket.write(new TextEncoder().encode('{"ok":true}'));
        await socket.closeWrite();
        assert.deepEqual(await saved, { ok: true });
      }
    } finally {
      channel.close();
    }
  });
});

Deno.test("a policy refresh cannot consume the prepared writer while every viewer is away", async () => {
  await temporary(async (root) => {
    const path = root + "/board.sock";
    using listener = Deno.listen({ transport: "unix", path });
    const channel = boardTransport(path);
    await channel.prepare();
    using reserved = await listener.accept();
    const policy = channel.send({ installationPolicy: 1 }, true);
    using background = await listener.accept();
    const writer = channel.send({ op: "messages.put" });
    const answer = async (socket: Deno.UnixConn) => {
      const bytes = new Uint8Array(1024);
      const n = await socket.read(bytes);
      assert(n && await socket.read(bytes.subarray(n)) === null);
      const frame = JSON.parse(new TextDecoder().decode(bytes.subarray(0, n)));
      await socket.write(new TextEncoder().encode('{"ok":true}'));
      await socket.closeWrite();
      return frame;
    };
    const [first, second] = await Promise.all([answer(reserved), answer(background)]);
    await Promise.all([policy, writer]);
    channel.close();
    assert.deepEqual(first, { op: "messages.put" });
    assert.deepEqual(second, { installationPolicy: 1 });
  });
});
Deno.test("private socket standby sends zero bytes before an actual command, never replays lost responses", async () => {
  await temporary(async (root) => {
    const path = root + "/board.sock";
    using listen = Deno.listen({ transport: "unix", path });
    const channel = boardTransport(path);
    await channel.prepare();
    const first = await listen.accept();
    channel.close();
    assert.equal(await first.read(new Uint8Array(1)), null);
    first.close();
    await channel.prepare();
    const next = await listen.accept();
    const result = channel.send({ test: 1 });
    const buffer = new Uint8Array(100);
    const size = await next.read(buffer);
    assert(size && (await next.read(buffer.subarray(size))) === null);
    const frame = new TextDecoder().decode(buffer.subarray(0, size));
    assert.deepEqual(JSON.parse(frame), { test: 1 });
    await next.write(new TextEncoder().encode('{"ok":true}'));
    next.close();
    assert.deepEqual(await result, { ok: true });
    await channel.prepare();
    const last = await listen.accept();
    const lost = assert.rejects(channel.send({ test: 2 }));
    assert(await last.read(buffer));
    assert.equal(await last.read(buffer), null);
    last.close();
    await lost;
    channel.close();
  });
});

Deno.test("a preloaded query session still checks the datastore before accepting its first query", async () => {
  await temporary(async (root) => {
    const exe = root + "/session-stdio", key = "HOARDARR_SWAMP";
    const original = Deno.env.get(key);
    await Deno.writeTextFile(
      exe,
      `#!/bin/sh
printf 'start\\n' >> launches
printf '{"session":1,"binding":"local"}\\n'
while read -r query; do
  printf 'query\\n' >> queries
  printf '{"results":[1],"limited":false}\\n'
done
`,
      { mode: 0o700 },
    );
    const client = new QuerySession(root);
    try {
      Deno.env.set(key, exe);
      client.bind("different");
      client.preload();
      await assert.rejects(client.query("true", "version"), /datastore/);
      await assert.rejects(Deno.stat(root + "/queries"), Deno.errors.NotFound);
      client.bind("local");
      client.preload();
      client.preload();
      assert.deepEqual(await client.query("true", "version"), [1]);
      assert.equal(await Deno.readTextFile(root + "/launches"), "start\nstart\n");
      assert.equal(await Deno.readTextFile(root + "/queries"), "query\n");
    } finally {
      client.close();
      if (original === undefined) Deno.env.delete(key);
      else Deno.env.set(key, original);
    }
  });
});

Deno.test("only an authorized, complete request can consume the one-use native child", async () => {
  await temporary(async (root) => {
    const bin = root + "/test-stdio";
    const keys = ["HOARDARR_SWAMP", "HOARDARR_SWAMP_STANDBY"];
    const prior = keys.map((k) => Deno.env.get(k));
    await Deno.writeTextFile(bin, "#!/bin/sh\nprintf '%s\\n' \"$1\" >> calls\ncat >> bytes\n", {
      mode: 0o700,
    });
    const calls = () => Deno.readTextFile(root + "/calls");
    const bytes = () => Deno.readTextFile(root + "/bytes");
    const delay = () => new Promise<void>((done) => setTimeout(done, 65));
    const consume = async (frame: unknown, operation: string) => {
      const r = await swamp(
        ["behavior", "run", "requests", operation, "--stdin", "--json"],
        root,
        JSON.stringify(frame),
      );
      assert.equal(r.code, 0);
    };
    try {
      Deno.env.set(keys[0], bin);
      Deno.env.set(keys[1], "1");
      await withPreparedSwamp(root, delay, () => Promise.reject(Error("No frame")));
      assert.equal(await bytes(), "");
      await assert.rejects(withPreparedSwamp(root, async () => {
        await delay();
        return "invalid";
      }, () => Promise.reject(Error("Rejected"))));
      assert.equal(await bytes(), "");
      for (const method of ["putMessage", "acknowledgeArrivals", "other"]) {
        await withPreparedSwamp(root, async () => {
          await delay();
          return "ok";
        }, (frame) => consume(frame, method));
      }
      assert.equal(await bytes(), '\x01"ok"\x02"ok""ok"');
      assert.equal(
        (await calls()).trim().split("\n").filter((r) => r === "--await-local-request").length,
        5,
      );
      assert.equal((await calls()).trim().split("\n").filter((r) => r === "behavior").length, 1);
    } finally {
      for (const [i, k] of keys.entries()) {
        const value = prior[i];
        if (value !== undefined) Deno.env.set(k, value);
        else Deno.env.delete(k);
      }
    }
  });
});
