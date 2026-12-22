/** The native Swamp derivative serves authorized, sorted data queries over private pipes.
 * Only the catalog worker creates this child. It never receives a command from the browser. */
import { mark, span } from "./owner_trace.ts";

const frameLimit = 128 * 1024 * 1024;
type Comparison = { scope: string; id: number; rows: unknown[] };
export type Select = <T>(predicate: string, select: string, limit?: number) => Promise<T[]>;

export class QuerySession {
  #child?: Deno.ChildProcess;
  #input?: WritableStreamDefaultWriter<Uint8Array>;
  #output?: ReadableStreamDefaultReader<Uint8Array>;
  #started = 0;
  #running = false;
  #binding?: string;
  #opening?: Promise<void>;
  #requests = 0;
  #comparable = false;
  #previous?: Comparison;
  // The original session builds large temporary objects on every changed
  // projection. Bound cumulative work between fresh CLI instances. Start
  // after its first inventory so a cold full read doesn't rotate the
  // process. Quiet inventories and ID probes consume no projection budget.
  #targetRows?: number;

  get comparable() {
    return this.#comparable;
  }

  bind(expected: string | undefined) {
    if (this.#binding !== expected) this.close();
    this.#binding = expected;
  }
  constructor(
    private readonly repo?: string,
    private readonly timeout = 60000,
    private readonly executable?: string,
  ) {
    if (executable !== undefined && !executable.startsWith("/")) {
      throw Error("Expected an absolute Swamp reader path");
    }
  }

  /** Overlap authentication with local restoration. The first query
   * still waits for the same datastore handshake and has its own timeout. */
  preload() {
    if (this.#running || this.#child || this.#opening) return;
    const startup = this.#open();
    this.#opening = startup;
    void startup.catch(() => {
      if (this.#opening === startup) this.close();
    });
  }

  async #frame() {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let n = 0, json = "";
    while (true) {
      const result = await this.#output!.read();
      if (result.done) throw Error("Swamp session ended");
      const bytes = result.value;
      n += bytes.length;
      if (n > frameLimit) throw Error("Swamp session response too large");
      const end = bytes.indexOf(10);
      json += decoder.decode(bytes, { stream: end === -1 });
      if (end < 0) continue;
      if (end !== bytes.length - 1) throw Error("Unexpected Swamp session frame");
      const done = span("decode");
      const value = JSON.parse(json);
      done?.({ bytes: n });
      return value;
    }
  }

  async #open() {
    const launched = span("launch");
    const child = new Deno.Command(
      this.executable ??
        (this.repo ? (Deno.env.get("HOARDARR_SWAMP") ?? "swamp") : "/usr/local/bin/swamp"),
      {
        cwd: this.repo,
        args: ["data", "query", "--session", "--json"],
        stdin: "piped",
        stdout: "piped",
        stderr: "null",
      },
    ).spawn();
    this.#child = child;
    this.#started = performance.now();
    this.#input = child.stdin.getWriter();
    this.#output = child.stdout.getReader();
    const opening = await this.#frame();
    if (
      this.#child !== child || opening.session !== 1 ||
      (this.#binding && this.#binding !== opening.binding)
    ) {
      throw Error("Invalid Swamp session or datastore");
    }
    this.#comparable = opening.compareInventory === 1;
    launched?.({ children: 1 });
  }

  async hint(): Promise<string | null> {
    const done = span("hint");
    const { hint } = await this.#send({ hint: true });
    if (hint !== null && !(typeof hint === "string" && /^[0-9a-f]{64}$/.test(hint))) {
      throw Error("Invalid Swamp write hint");
    }
    done?.();
    return hint;
  }

  async inventory<T>(models: Record<string, string[]>): Promise<T[]> {
    // The comparison is an exact equality test over a *new* complete
    // inventory, not a write counter. IDs are local to a single connection.
    const end = span("page"), limit = 150001, scope = JSON.stringify(models);
    let prior: Comparison | undefined;
    const reply = await this.#send(() => {
      prior = this.#previous?.scope === scope ? this.#previous : undefined;
      return { models, limit, compare: prior?.id };
    });
    if (reply.limited === false) {
      if (!this.#comparable) this.#targetRows ??= 0;
      if (
        prior && reply.matched === prior.id && reply.count === prior.rows.length &&
        reply.results === undefined && reply.inventory === undefined
      ) {
        mark("compare", { rows: prior.rows.length });
        end?.({ rows: prior.rows.length });
        return prior.rows as T[];
      }
      const { results, inventory: id } = reply;
      if (
        reply.matched === undefined && Array.isArray(results) && results.length < limit &&
        (!this.#comparable || (Number.isSafeInteger(id) && id > (this.#previous?.id ?? 0)))
      ) {
        if (this.#comparable) {
          for (const row of results) Object.freeze(row);
          this.#previous = { scope, id, rows: results };
          Object.freeze(results);
        }
        end?.({ rows: results.length });
        return results;
      }
    }
    this.close();
    throw Error("Incomplete Swamp inventory");
  }
  async query<T>(predicate: string, select: string, limit = 150001): Promise<T[]> {
    const rows = await this.#complete<T>({ predicate, select }, limit);
    if (this.#targetRows !== undefined) this.#targetRows += rows.length;
    return rows;
  }
  /** Only for explicitly windowed histories. Never treat this as an inventory. */
  async recent<T>(predicate: string, select: string, limit: number): Promise<T[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 120) {
      throw Error("Invalid history window");
    }
    const done = span("history");
    const { results, limited } = await this.#send({ predicate, select, limit, descending: true });
    if (
      !Array.isArray(results) || results.length > limit || limited !== (results.length === limit)
    ) throw Error("Invalid history response");
    done?.({ rows: results.length });
    return results;
  }
  async #complete<T>(fields: object, limit: number): Promise<T[]> {
    const end = span("page");
    const { results, limited } = await this.#send({ ...fields, limit });
    if (limited !== false || !Array.isArray(results) || results.length >= limit) {
      throw Error("Incomplete Swamp query");
    }
    end?.({ rows: results.length });
    return results;
  }

  async #send(frame: object) {
    if (this.#running) throw Error("Concurrent Swamp session query");
    this.#running = true;
    const timer = setTimeout(() => this.close(), this.timeout);
    try {
      if (
        this.#child &&
        (this.#requests >= 18000 || performance.now() - this.#started >= 25 * 60 * 1000)
      ) this.close();
      if (this.#opening) await this.#opening;
      else if (!this.#child) await this.#open();
      this.#requests++;
      const input = new TextEncoder().encode(
        JSON.stringify(typeof frame === "function" ? frame() : frame) + "\n",
      );
      if (input.length > 512 * 1024) throw Error("Swamp session request too large");
      await this.#input!.write(input);
      return await this.#frame();
    } catch (error) {
      mark("failure");
      this.close();
      throw error;
    } finally {
      clearTimeout(timer);
      this.#running = false;
    }
  }

  /** Finish the full reading first. Retire a busy legacy process between
   * reconciliations, never between a body query and its descriptor check.
   * One 1,024-body batch plus revalidation consumes 2,048 rows. */
  recycle() {
    if (this.#running || (this.#targetRows ?? 0) < 4096) return;
    this.close();
    this.preload();
  }

  close() {
    this.#opening = undefined;
    this.#comparable = false;
    this.#requests = 0;
    this.#targetRows = undefined;
    this.#previous = undefined;
    const child = this.#child;
    if (!child) return;
    this.#child = undefined;
    void this.#input?.close().catch(() => {});
    void this.#output?.cancel().catch(() => {});
    this.#input = undefined;
    this.#output = undefined;
    try {
      child.kill("SIGKILL");
    } catch { /* already exited */ }
    void child.status.catch(() => {});
  }
}
