import type { serve } from "../../src/owner/service.ts";
import { progress, transferId } from "../owner_perf/seed.ts";

export async function runFixture(
  server: Awaited<ReturnType<typeof serve>>,
  runtime: string,
  revision?: (sequence: number) => void,
) {
  const sample = (n: number) =>
    server.observe(progress.map((value, i) => ({
      hash: transferId(i + 1),
      bytes: (i === 0 ? n : value) * 1e7,
      total: 1e9,
      observedAt: new Date().toISOString(),
    })));
  sample(progress[0]);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    Deno.addSignalListener(signal, () => {
      server.close();
      Deno.exit(0);
    });
  }
  console.log("Ready", runtime + "/read.sock");
  let pending = "";
  for await (const chunk of Deno.stdin.readable.pipeThrough(new TextDecoderStream())) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop()!;
    for (const part of lines) {
      if (/^\d{1,2}$/.test(part)) sample(Number(part));
      if (part === "changed") server.catalogChanged();
      if (/^changed [1-9]\d{0,15}$/.test(part)) revision?.(Number(part.slice(8)));
    }
  }
  await server.done;
}
