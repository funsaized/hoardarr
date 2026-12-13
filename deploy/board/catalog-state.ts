/** A disposable restart accelerator. The only durable authority remains Swamp. */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { syncDirectory } from "../../extensions/models/_lib/durable.ts";
import { assemble, projectionId, restoreEntries, type Snapshot } from "./catalog-model.ts";
import { span } from "../../src/owner_trace.ts";
import { catalogIndex } from "../../src/owner_view.ts";

import type { Binding } from "./catalog-binding.ts";
export { type Binding, identity } from "./catalog-binding.ts";
const limit = 96 * 1024 * 1024;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const schema = 3;
export type Checkpoint = { value: Snapshot; observed: number; changed: number; revision: string };
export type Historical = Omit<Checkpoint, "value"> & { source: object };
export function checkpoint(path: string, binding: Binding) {
  const temporary = path + ".new";
  const key = JSON.stringify({ schema, projectionId, binding });
  const safe = (stat: Deno.FileInfo) =>
    stat.isFile && !stat.isSymlink && stat.size > 66 && stat.size <= limit &&
    stat.uid === binding.uid && stat.mode !== null && (stat.mode & 0o777) === 0o600 &&
    stat.nlink === 1;
  async function read(
    history?: (prior: Historical) => Promise<void>,
  ): Promise<Checkpoint | undefined> {
    const done = span("restore");
    try {
      const info = await Deno.lstat(path);
      if (!safe(info)) return;
      using file = await Deno.open(path, { read: true });
      const actual = await file.stat();
      if (
        !safe(actual) || info.dev !== actual.dev || actual.ino !== info.ino ||
        info.size !== actual.size
      ) return;
      const bytes = new Uint8Array(info.size);
      for (let n = 0; n < bytes.length;) {
        const length = await file.read(bytes.subarray(n));
        if (!length) throw Error("Truncated cache");
        n += length;
      }
      const decoder = new TextDecoder("utf8", { fatal: true });
      const data = bytes.subarray(65);
      if (bytes[64] !== 10 || hash(data) !== decoder.decode(bytes.subarray(0, 64))) return;
      // Verify the whole file before using either section. The first line
      // can carry an already joined, minimized catalog for a historical
      // frame. It is never an input to reconciliation or a strict read.
      const boundary = data.indexOf(10);
      if (boundary < 1) return;
      const saved = JSON.parse(decoder.decode(data.subarray(0, boundary)));
      if (
        saved.key !== key || !Number.isSafeInteger(saved.count) ||
        saved.count <= 0 || saved.count > 150000 ||
        !Number.isSafeInteger(saved.observed) || !Number.isSafeInteger(saved.changed) ||
        saved.observed > Date.now() || saved.changed > saved.observed || saved.changed <= 0 ||
        typeof saved.revision !== "string" ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(saved.revision)
      ) return;
      const { observed, changed, revision } = saved;
      if (history && saved.source && catalogIndex(saved.source).rows.length) {
        await history({ observed, changed, revision, source: saved.source });
      }
      const rows = JSON.parse(decoder.decode(data.subarray(boundary + 1)));
      if (!Array.isArray(rows) || rows.length !== saved.count) return;
      const entries = restoreEntries(rows);
      // Only a confirmed source read may establish that the library is empty.
      if (!entries.size) return;
      const value = assemble(entries);
      done?.({ rows: entries.size, bytes: bytes.length });
      return { value, observed, changed, revision };
    } catch {
      return;
    }
  }
  async function write({ value, observed, changed, revision }: Checkpoint) {
    const done = span("save");
    const rows = Array.from(value.entries.values());
    const encoder = new TextEncoder();
    const body = encoder.encode(JSON.stringify(rows));
    const meta = { key, count: rows.length, observed, changed, revision };
    const line = (source?: object) => encoder.encode(JSON.stringify({ ...meta, source }) + "\n");
    let header = line(catalogIndex(value.source));
    // Never displace a usable checkpoint to fit the optional historical frame.
    if (header.length + body.length + 65 > limit) header = line();
    if (header.length + body.length + 65 > limit) throw Error("Reading too large for checkpoint");
    const digest = createHash("sha256").update(header).update(body).digest("hex");
    await Deno.remove(temporary).catch((error) => {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    });
    {
      using file = await Deno.open(temporary, { createNew: true, write: true, mode: 0o600 });
      for (const bytes of [encoder.encode(digest + "\n"), header, body]) {
        for (let n = 0; n < bytes.length;) n += await file.write(bytes.subarray(n));
      }
      if (!safe(await file.stat())) throw Error("Insecure checkpoint");
      await file.sync();
    }
    await Deno.rename(temporary, path);
    await syncDirectory(join(path, ".."));
    done?.({ rows: rows.length, bytes: header.length + body.length });
  }
  return { read, write };
}
