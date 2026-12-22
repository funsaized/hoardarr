import { z } from "npm:zod@4.5.1";
import { statfs } from "node:fs/promises";
import { canonicalDirectory, mountIdentity } from "./storage.ts";

const bytes = z.int().nonnegative();
export const Manifest = z.object({
  reservation: bytes.positive(),
  files: z.array(bytes).min(1).max(4096),
}).strict();

// No supported provider can currently prove quota enforcement on every writer.
export function payloadHold(input: unknown, automatic: boolean) {
  const parsed = Manifest.safeParse(input);
  if (!parsed.success) return "Hold · missing byte evidence";
  let left = parsed.data.reservation;
  for (const file of parsed.data.files) {
    if (file > left) return "Hold · metadata exceeds reservation";
    left -= file;
  }
  return automatic ? "Suggestions only · storage quota unproven" : null;
}

export const Volume = z.object({
  device: z.string().min(1),
  free: bytes,
  floor: bytes,
  committed: bytes,
});
export type Volume = z.infer<typeof Volume>;

export async function volume(path: string, floor: number): Promise<Volume> {
  await canonicalDirectory(path);
  const stat = await Deno.lstat(path);
  const fs = await statfs(path, { bigint: true });
  return Volume.parse({
    device: String(z.int().parse(stat.dev)),
    free: Number(fs.bavail * fs.bsize),
    floor,
    committed: 0,
  });
}

// Each observation reports the outstanding unwritten commitments for its whole device.
// Free space already reflects retained partials. Never add projected cleanup.
export function capacity(
  staging: Volume,
  destination: Volume,
  stage: number,
  copy: number,
  scratch: number,
) {
  const devices = new Map<string, Volume & { need: number }>();
  for (const [v, n] of [[staging, stage], [destination, copy], [destination, scratch]] as const) {
    const view = Volume.parse(v);
    const d = devices.get(view.device) ?? { ...view, need: 0 };
    d.free = Math.min(d.free, view.free);
    d.floor = Math.max(d.floor, view.floor);
    d.committed = Math.max(d.committed, view.committed);
    d.need = bytes.parse(d.need + bytes.parse(n));
    devices.set(view.device, d);
  }
  return [...devices.values()].map((d) => ({
    ...d,
    shortfall: Math.max(0, bytes.parse(d.need + d.committed + d.floor) - d.free),
  }));
}

// A capacity decision is a snapshot, never a promise about other writers.
// Only the short, one-file fixture can finish a write between checks. A long
// running provider needs its own pause and restart support before admission.
export const Guard = z.strictObject({
  floor: bytes.default(20 * 2 ** 30),
  buffer: bytes.default(10_000_000_000),
  parallel: z.int().min(1).max(2).default(2),
});
export type Guard = z.infer<typeof Guard>;
// A 9p share can report its host's statfs type. Require the local mount
// identity as well, using the same bounded probe as native storage.
export function localMemoryMount(type: number, mount: string) {
  return type === 0x01021994 && mount === "tmpfs";
}

export async function guardedCapacity(
  staging: string,
  library: string,
  guard: Guard,
  commitments: { stage: number; copy: number; scratch: number; phase: string }[],
  next: number,
) {
  try {
    const floor = bytes.parse(guard.floor + guard.buffer);
    const [stage, dest] = await Promise.all([volume(staging, floor), volume(library, floor)]);
    for (const path of [staging, library]) {
      const [fs, mount] = await Promise.all([statfs(path), mountIdentity(path)]);
      // Only the tested local tmpfs fixture. Shared, unknown and remote mounts hold.
      if (!localMemoryMount(fs.type, mount.fsType)) {
        return "Suggestions only · storage reading unverified";
      }
    }
    const live = commitments.filter((v) => v.phase !== "complete");
    const sum = (key: "stage" | "copy" | "scratch") =>
      live.reduce((n, c) => bytes.parse(n + c[key]), 0);
    if (
      capacity(
        stage,
        dest,
        bytes.parse(sum("stage") + next),
        bytes.parse(sum("copy") + next),
        bytes.parse(sum("scratch") + (next ? 1048576 : 0)),
      ).some((v) => v.shortfall)
    ) {
      return "Hold · free space below reserve and safety buffer";
    }
    return null;
  } catch {
    return "Suggestions only · storage unavailable";
  }
}
