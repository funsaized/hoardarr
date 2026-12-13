/** The native Swamp derivative serves authorized, sorted data queries over private pipes.
 * Only the catalog worker creates this child. It never receives a command from the browser. */
import { mark, span } from "./owner_trace.ts";

const frameLimit = 128 * 1024 * 1024;
export type Select = <T>(predicate: string, select: string, limit?: number) => Promise<T[]>;

export class QuerySession {
  #child?: Deno.ChildProcess;
  #input?: WritableStreamDefaultWriter<Uint8Array>;
  #output?: ReadableStreamDefaultReader<Uint8Array>;
  #started = 0;
  #running = false;
  #binding?: string;
  #opening?: Promise<void>;

  bind(expected: string | undefined) {
    if (this.#binding !== expected) this.close();
    this.#binding = expected;
  }
  constructor(private readonly repo?: string, private readonly timeout = 60000) {}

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
      this.repo ? (Deno.env.get("HOARDARR_SWAMP") ?? "swamp") : "/usr/local/bin/swamp",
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
    if (opening.session !== 1 || (this.#binding && this.#binding !== opening.binding)) {
      throw Error("Invalid Swamp session or datastore");
    }
    launched?.({ children: 1 });
  }

  async hint(): Promise<string | null> {
    const { hint } = await this.#send({ hint: true });
    if (hint !== null && !(typeof hint === "string" && /^[0-9a-f]{64}$/.test(hint))) {
      throw Error("Invalid Swamp write hint");
    }
    return hint;
  }

  async inventory<T>(models: Record<string, string[]>): Promise<T[]> {
    return await this.#complete({ models }, 150001);
  }
  async query<T>(predicate: string, select: string, limit = 150001): Promise<T[]> {
    return await this.#complete({ predicate, select }, limit);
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
      if (this.#child && performance.now() - this.#started >= 25 * 60 * 1000) this.close();
      if (this.#opening) await this.#opening;
      else if (!this.#child) await this.#open();
      const input = new TextEncoder().encode(JSON.stringify(frame) + "\n");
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

  close() {
    this.#opening = undefined;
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
