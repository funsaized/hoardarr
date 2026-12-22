/** Explicit local v2 demo fallback for the standard Swamp CLI.
 * Never downgrade a failed, bound query session to an unbound process. */
import { queryPages } from "../swamp.ts";
import { span } from "../owner_trace.ts";
import { metadata, type Source } from "./catalog-model.ts";

export function pagedSource(
  repo: string,
  executable?: string,
  timeoutMs = 60000,
): Source & { close(): void } {
  let active: AbortController | undefined;
  return {
    paged: true,
    hint: () => Promise.resolve(null),
    async query<T>(predicate: string, select: string, limit = 150001) {
      if (active) throw Error("Concurrent catalog read");
      const controller = active = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      // Descriptors have no bodies. A larger bounded page avoids restarting
      // the CLI for each 5k metadata rows in both halves of the read fence.
      const size = Math.min(limit, select === metadata ? 16384 : 5000);
      let count = 0, bytes = 0, pages = 0;
      try {
        return await queryPages<T>(predicate, select, size, async (args) => {
          if (++pages > 64) throw Error("Too many catalog pages");
          const done = span("launch");
          const result = await new Deno.Command(
            executable ?? Deno.env.get("HOARDARR_SWAMP") ?? "swamp",
            {
              args: [...args, "--json"],
              cwd: repo,
              env: { SWAMP_REPO_DIR: repo },
              stdin: "null",
              stderr: "null",
              signal: controller.signal,
            },
          ).output();
          done?.({ children: 1, status: result.code, bytes: result.stdout.length });
          bytes += result.stdout.length;
          if (!result.success || bytes > 128 * 1024 * 1024) throw Error("Catalog unavailable");
          const decode = span("decode");
          const page = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.stdout));
          decode?.({ bytes: result.stdout.length });
          if (
            !Array.isArray(page.results) || page.results.length > size ||
            typeof page.limited !== "boolean" ||
            (page.nextCursor != null && (typeof page.nextCursor !== "string" ||
              !page.nextCursor.length || page.nextCursor.length > 8192 || !page.results.length)) ||
            (count += page.results.length) >= limit
          ) throw Error("Incomplete catalog");
          return page;
        });
      } finally {
        clearTimeout(timer);
        active = undefined;
      }
    },
    close() {
      active?.abort();
    },
  };
}
