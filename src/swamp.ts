import { mark, span, tracing } from "./owner_trace.ts";
import { AsyncLocalStorage } from "node:async_hooks";

function childProcess(args: string[], repo: string | undefined, piped: boolean) {
  return new Deno.Command(Deno.env.get("HOARDARR_SWAMP") ?? "swamp", {
    args,
    cwd: repo,
    env: {
      ...(repo ? { SWAMP_REPO_DIR: repo } : {}),
      ...(tracing ? { SWAMP_DATA_TIMINGS: "1" } : {}),
    },
    stdin: piped ? "piped" : "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
}

type Spare = { repo: string; child?: Deno.ChildProcess };
const standby = new AsyncLocalStorage<Spare>();

/** The native wrapper enables this only for the socket handling one board
 * frame. A blank pipe holds no behavior or inputs. The normal, authorized
 * writer can claim it exactly once. A disconnected client sends nothing. */
export async function withPreparedSwamp<T>(
  repo: string,
  read: () => Promise<unknown>,
  handle: (frame: unknown) => Promise<T>,
) {
  const slot: Spare = { repo };
  // A connection that already has a frame (including background policy
  // checks) can take the ordinary path without starting an unused process.
  const open = Deno.env.get("HOARDARR_SWAMP_STANDBY") === "1"
    ? setTimeout(() => {
      try {
        slot.child = childProcess(["--await-local-request"], repo, true);
        mark("standby", { children: 1 });
      } catch { /* no command has been supplied */ }
    }, 25)
    : undefined;
  try {
    const frame = await read();
    clearTimeout(open);
    if (frame !== undefined) return await standby.run(slot, () => handle(frame));
  } finally {
    clearTimeout(open);
    if (slot.child) {
      // Unused by the writer, including a rejected or empty frame. A partial
      // write is never replayed on another process.
      const child = slot.child;
      await child.stdin.close().catch(() => {});
      await child.output().catch(() => {});
    }
  }
}

function prepared(args: string[], repo?: string, input?: string) {
  const slot = standby.getStore();
  if (
    !slot?.child || repo !== slot.repo || input === undefined || args.length !== 6 ||
    args[0] !== "behavior" || args[1] !== "run" || args[2] !== "requests" ||
    args[4] !== "--stdin" || args[5] !== "--json"
  ) return;
  const code = args[3] === "putMessage" ? 1 : args[3] === "acknowledgeArrivals" ? 2 : 0;
  if (!code) return;
  const child = slot.child;
  slot.child = undefined;
  return { code, child };
}

/** CLI boundary for installation and operator commands, never called from behavior methods. */
export async function swamp(
  args: string[],
  repo?: string,
  input?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const done = span("launch");
  const warm = prepared(args, repo, input);
  const child = warm?.child ?? childProcess(args, repo, input !== undefined);
  if (input !== undefined) {
    const writer = child.stdin.getWriter();
    try {
      const body = warm ? String.fromCharCode(warm.code) + input : input;
      await writer.write(new TextEncoder().encode(body));
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      await child.output().catch(() => {});
      throw error;
    }
  }
  const output = await child.output();
  done?.({ children: warm ? 0 : 1, bytes: output.stdout.length, status: output.code });
  const stderr = new TextDecoder().decode(output.stderr);
  if (tracing) {
    for (const match of stderr.matchAll(/^\{"dataCommit":(\d{13}),"created":(\d{13})\}$/gm)) {
      mark("commit", { committed: Number(match[1]), created: Number(match[2]) });
    }
  }
  return {
    code: output.code,
    stdout: new TextDecoder().decode(output.stdout),
    stderr,
  };
}
export async function command(args: string[], repo?: string, input?: string): Promise<string> {
  const result = await swamp(args, repo, input);
  if (result.code !== 0) {
    throw new Error(`swamp ${args.slice(0, 3).join(" ")}: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}
export async function jsonCommand<T = Record<string, unknown>>(
  args: string[],
  repo?: string,
  input?: string,
): Promise<T> {
  return JSON.parse(await command([...args, "--json"], repo, input));
}

/** Read every matching row, including when a library has outgrown one CLI response. */
export async function queryData<T>(repo: string, predicate: string, select: string): Promise<T[]> {
  return await queryPages<T>(predicate, select, 256, (args) => jsonCommand(args, repo));
}

type Page<T> = { results: T[]; limited: boolean; nextCursor?: string };

// The board service has a fixed executable and a smaller permission set than the CLI.
export async function queryPages<T>(
  predicate: string,
  select: string,
  size: number,
  read: (args: string[]) => Promise<Page<T>>,
): Promise<T[]> {
  const rows: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const args = [
      "data",
      "query",
      predicate,
      "--select",
      select,
      "--sort",
      "createdAt:asc",
      "--limit",
      String(size),
    ];
    if (cursor) args.push("--cursor", cursor);
    const done = span("page");
    const page = await read(args);
    done?.({ rows: page.results.length });
    rows.push(...page.results);
    cursor = page.nextCursor;
    if ((page.limited && !cursor) || (cursor && seen.has(cursor))) {
      throw Error("Incomplete Swamp data page");
    }
    if (cursor) seen.add(cursor);
  } while (cursor);
  return rows;
}
