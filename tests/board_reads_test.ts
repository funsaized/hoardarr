import {
  deepStrictEqual as assertEquals,
  rejects as assertRejects,
  strictEqual as assertStrictEquals,
} from "node:assert/strict";
import { artworkCache } from "../deploy/board/artwork-cache.ts";
import { librarySocket } from "../deploy/board/library-socket.ts";

async function asset(value: number) {
  const bytes = Uint8Array.of(0xff, 0xd8, value, 0xff, 0xd9);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
  return { bytes, digest, jpeg: bytes.toBase64() };
}

Deno.test("artwork batches cold lookups, shares duplicates, and verifies persistent bytes", async () => {
  const directory = await Deno.makeTempDir();
  try {
    const first = await asset(1), other = await asset(2), bad = await asset(3);
    const batches: string[][] = [];
    const cache = artworkCache(directory, (digests) => {
      batches.push(digests);
      return Promise.resolve([first, other, { ...bad, jpeg: first.jpeg }]);
    });
    const cold = cache(first.digest);
    assertStrictEquals(cache(first.digest), cold);
    assertEquals(await Promise.all([cold, cache(other.digest), cache(bad.digest)]), [
      first.bytes,
      other.bytes,
      null,
    ]);
    assertEquals(batches, [[first.digest, other.digest, bad.digest]]);
    const offline = artworkCache(directory, () => Promise.reject(Error("Swamp unavailable")));
    assertEquals(await offline(first.digest), first.bytes);
    const slot = parseInt(first.digest.slice(0, 3), 16) % 1024;
    await Deno.writeFile(directory + "/" + slot, bad.bytes);
    await assertRejects(() => offline(first.digest), Error, "Swamp unavailable");
    assertEquals(await cache(first.digest), first.bytes);
    assertEquals(await offline(first.digest), first.bytes);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("artwork limits outstanding lookups and retries after a failed batch", async () => {
  let calls = 0;
  const cache = artworkCache(undefined, () => {
    calls++;
    return calls === 1 ? Promise.reject(Error("Temporary failure")) : Promise.resolve([]);
  });
  const digests = Array.from({ length: 65 }, (_, index) => index.toString(16).padStart(64, "0"));
  const settled = await Promise.allSettled(digests.map(cache));
  assertEquals(calls, 4);
  assertEquals(settled.slice(0, 16).every((result) => result.status === "rejected"), true);
  assertEquals(settled.slice(16, 64).every((result) => result.status === "fulfilled"), true);
  assertEquals(settled[64].status, "rejected");
  assertEquals(await cache(digests[0]), null);
  assertEquals(calls, 5);
});

Deno.test("board library socket shares reads and reserves service slots for commands", async () => {
  const dispatched: string[] = [];
  const complete = new Map<string, (value: string) => void>();
  const socket = librarySocket((frame: string) =>
    new Promise<string>((resolve) => {
      dispatched.push(frame);
      complete.set(frame, resolve);
    })
  );
  const first = socket("first", true);
  assertStrictEquals(socket("first", true), first);
  const second = socket("second", true), queued = socket("queued", true);
  const writes = [socket("save", false), socket("get", false)];
  await assertRejects(() => socket("extra", false), Error, "command limit");
  assertEquals(dispatched, ["first", "second", "save", "get"]);
  complete.get("first")!("fresh");
  assertEquals(await first, "fresh");
  assertEquals(dispatched, ["first", "second", "save", "get", "queued"]);
  for (const frame of ["second", "queued", "save", "get"]) complete.get(frame)!(frame);
  assertEquals(await Promise.all([second, queued, ...writes]), ["second", "queued", "save", "get"]);
});
