import { ArtworkAsset } from "../../extensions/models/_lib/artwork.ts";

const digestPattern = /^[a-f0-9]{64}$/;
const maxBytes = 375000;
const batchSize = 16;
const maxPending = 64;

async function verified(digest: string, bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.length > maxBytes || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex() === digest;
}

export function artworkCache(
  directory: string | undefined,
  load: (digests: string[]) => Promise<unknown[]>,
) {
  type Result = Uint8Array<ArrayBuffer> | null;
  const pending = new Map<string, Promise<Result>>();
  const queue = new Map<
    string,
    { resolve: (result: Result) => void; reject: (error: unknown) => void }
  >();
  let running = false;
  // A fixed number of disk slots bounds cache size even as artwork changes over time.
  const slot = (digest: string) => directory + "/" + (parseInt(digest.slice(0, 3), 16) % 1024);

  async function read(digest: string) {
    if (!directory) return null;
    try {
      const path = slot(digest);
      if ((await Deno.stat(path)).size > maxBytes) return null;
      const bytes = await Deno.readFile(path);
      return await verified(digest, bytes) ? bytes : null;
    } catch {
      return null;
    }
  }

  async function store(digest: string, bytes: Uint8Array<ArrayBuffer>) {
    if (!directory) return;
    const path = slot(digest);
    try {
      await Deno.mkdir(directory, { recursive: true, mode: 0o700 });
      await Deno.writeFile(path + ".new", bytes, { mode: 0o600 });
      await Deno.rename(path + ".new", path);
    } catch {
      // A missing or unwritable cache must not prevent a verified image from being served.
    }
  }

  async function drain() {
    while (queue.size) {
      const batch = new Map([...queue].slice(0, batchSize));
      const misses: string[] = [];
      for (const [digest, request] of batch) {
        queue.delete(digest);
        const hit = await read(digest);
        if (hit) request.resolve(hit);
        else misses.push(digest);
      }
      if (!misses.length) continue;
      try {
        const images = new Map<string, Uint8Array<ArrayBuffer>>();
        const wanted = new Set(misses);
        for (const row of await load(misses)) {
          const asset = ArtworkAsset.safeParse(row);
          if (!asset.success || !wanted.has(asset.data.digest)) continue;
          const { digest, jpeg } = asset.data;
          const bytes = Uint8Array.fromBase64(jpeg);
          if (!await verified(digest, bytes)) continue;
          images.set(digest, bytes);
          await store(digest, bytes);
        }
        for (const digest of misses) batch.get(digest)!.resolve(images.get(digest) ?? null);
      } catch (error) {
        for (const digest of misses) batch.get(digest)!.reject(error);
      }
    }
    running = false;
  }

  return (digest: string): Promise<Result> => {
    if (!digestPattern.test(digest)) return Promise.resolve(null);
    const shared = pending.get(digest);
    if (shared) return shared;
    if (pending.size >= maxPending) return Promise.reject(Error("Artwork queue is full"));
    const result = new Promise<Result>((resolve, reject) => {
      queue.set(digest, { resolve, reject });
    }).finally(() => pending.delete(digest));
    pending.set(digest, result);
    if (!running) {
      running = true;
      setTimeout(() => void drain(), 10);
    }
    return result;
  };
}
