import { createHash } from "node:crypto";
import { z } from "npm:zod@4.5.1";
import { Subject } from "./release_choice.ts";

export const HuntInput = z.object({
  target: Subject,
  query: z.uuid(),
  title: z.string().min(1).max(300).optional(),
});

// Three offline sources, each asked once. The timeout leaves both healthy answers usable.
export async function fixtureHunt(input: z.infer<typeof HuntInput>, signal: AbortSignal) {
  const { target, query } = input,
    edition = crypto.randomUUID(),
    observedAt = new Date().toISOString();
  const movie = target.startsWith("m-");
  const prefix = input.title?.replace(/[^\p{L}\p{N}]+/gu, ".") ||
    (movie ? "Radio.Salt.1986" : "North.Quay.S01E05");
  const release = (
    source: string,
    group: string,
    gb: number,
    seeders: number,
    leechers?: number,
    video = "1080p.WEB-DL",
  ) => {
    const name = prefix + "." + video + ".DDP5.1.H264.RADIO.EDITION-" + group + ".mkv";
    return {
      name,
      source,
      infoHash: createHash("sha1").update(name).digest("hex"),
      sizeBytes: Math.round(gb * 1024 ** 3),
      seeders,
      leechers,
    };
  };
  const north = release("Pier", "NORTH", 2.4, 42, 7);
  const south = release("Pier", "SOUTH", 1.8, 21, 3);
  const coast = AbortSignal.any([signal, AbortSignal.timeout(100)]);
  const [pier, beam, late] = await Promise.all([
    Promise.resolve([north, south]),
    Promise.resolve([
      release("Beam", "CLOUD", 2, 2, undefined, "1080p.WEBRip"),
      release("Beam", "NORTH", 16.2, 6, 1, "2160p.WEB-DL"),
      { ...north, source: "Beam", seeders: 35 },
    ]),
    new Promise<boolean>((resolve) => {
      if (coast.aborted) resolve(false);
      else coast.addEventListener("abort", () => resolve(false), { once: true });
    }),
  ]);
  signal.throwIfAborted();
  return {
    target,
    query,
    edition,
    observedAt,
    sources: { Pier: true, Beam: true, Coast: late },
    results: [...pier, ...beam],
  };
}
