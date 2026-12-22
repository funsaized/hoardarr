import { model as research } from "../extensions/models/brief_research.ts";
import { model as requests } from "../extensions/models/requests.ts";
import { model as fixture } from "../extensions/models/fixture_provider.ts";
import { model as movies } from "../extensions/models/movie_catalog.ts";
import { model as episodes } from "../extensions/models/episode_catalog.ts";
import { model as pipeline } from "../extensions/models/pipeline.ts";
import { model as archives } from "../extensions/models/archives.ts";
import { model as coordinator } from "../extensions/models/coordinator.ts";
import { requestId, RequestSchema } from "../extensions/models/_lib/requests.ts";
type Row = Record<string, unknown>;
type Engine = {
  type: string;
  globalArguments: { parse(value: unknown): unknown };
  resources: Record<string, { schema: { parse(value: unknown): unknown } }>;
  methods: Record<
    string,
    {
      arguments: { parse(value: unknown): unknown };
      execute(args: unknown, ctx: unknown): Promise<{ dataHandles: { name: string }[] }>;
    }
  >;
};
export function harness(
  root: string,
  libraryRoot?: string,
  options: Record<string, Row> = {},
  saved?: () => Promise<void>,
) {
  const engines = {
    requests,
    fixture,
    "brief-research": research,
    archives,
    "request-metadata": fixture,
    "movie-catalog": movies,
    "episode-catalog": episodes,
    pipeline,
    coordinator,
  } as unknown as Record<string, Engine>;
  const stores = new Map<string, Map<string, { spec: string; attributes: Row }>>();
  const store = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };
  let interruptIngest = false, failAfter = "", remaining = 1;
  const run = async (name: string, method: string, args: unknown = {}) => {
    const engine = engines[name], operation = engine.methods[method];
    const context = {
      repoDir: root,
      modelId: name,
      modelType: engine.type,
      signal: new AbortController().signal,
      globalArgs: engine.globalArguments.parse(
        options[name] ??
          (name === "pipeline"
            ? { requestModel: "requests", movieEnabled: false, libraryRoot }
            : name === "archives"
            ? { libraryRoot }
            : name === "requests" && libraryRoot
            ? { libraryRoot }
            : name === "request-metadata"
            ? { stagingRoot: root }
            : name === "episode-catalog"
            ? { shows: [] }
            : {}),
      ),
      logger: { info() {}, warning() {} },
      readResource: (key: string) =>
        Promise.resolve(structuredClone(store(name).get(key)?.attributes ?? null)),
      readModelData: (definition: string, spec?: string) =>
        Promise.resolve(
          [...store(definition)].filter(([, r]) => !spec || r.spec === spec).map(([name, r]) => ({
            name,
            attributes: structuredClone(r.attributes),
          })),
        ),
      writeResource: async (spec: string, key: string, value: Row) => {
        const parsed = engine.resources[spec].schema.parse(value) as Row;
        store(name).set(key, { spec, attributes: structuredClone(parsed) });
        await saved?.();
        if (name === "requests" && failAfter === spec && --remaining === 0) {
          failAfter = "";
          throw Error("Simulated process exit after writing " + spec);
        }
        return { name: key };
      },
      dataRepository: {
        findAllForModel: () =>
          Promise.resolve(
            [...store(name)].map(([name, r]) => ({ name, tags: { specName: r.spec } })),
          ),
        getContent: (_type: string, _id: string, key: string) =>
          Promise.resolve(
            new TextEncoder().encode(JSON.stringify(store(name).get(key)?.attributes)),
          ),
      },
      runModel: async (
        { definition, method, arguments: args }: {
          definition: string;
          method: string;
          arguments?: unknown;
        },
      ) => {
        try {
          const result = await run(definition, method, args);
          if (method === "ingest" && definition === "episode-catalog" && interruptIngest) {
            interruptIngest = false;
            throw new Error("Simulated process loss after catalog writes");
          }
          return {
            ok: true,
            resources: result.dataHandles.map(({ name }) => ({
              name,
              attributes: structuredClone(store(definition).get(name)!.attributes),
            })),
          };
        } catch (error) {
          return { ok: false, error: { message: String(error) } };
        }
      },
    };
    // The pinned Swamp runtime validates merged global and method arguments.
    return await operation.execute(
      operation.arguments.parse({ ...(context.globalArgs as Row), ...(args as Row) }),
      context,
    );
  };
  const owner = crypto.randomUUID();
  const request = (key: string) =>
    RequestSchema.parse(store("requests").get(`request-${requestId(key)}`)!.attributes);
  async function submit(key: string, scope = "movie", extra: Row = {}) {
    const resolutionId = crypto.randomUUID();
    await run("requests", "resolve", {
      resolutionId,
      query: scope === "movie" ? "Hoardarr Requested" : "Hoardarr Fixture Series",
      mediaKind: scope === "movie" ? "movie" : "tv",
    });
    const args = {
      resolutionId,
      tmdbId: scope === "movie" ? 3 : 1,
      selection: { scope, ...extra },
      idempotencyKey: key,
      text: `Get ${key}`,
    };
    await run("requests", "submit", args);
    return args;
  }
  async function expand(id?: string) {
    await run("requests", "plan", { owner, requestId: id });
    const pending = store("requests").get("pending-current")!.attributes.requests as unknown[];
    if (pending.length) await run("request-metadata", "requestTargets", { requests: pending });
    await run("requests", "ingest", { owner, requestId: id });
  }
  return {
    run,
    store,
    stores,
    submit,
    request,
    expand,
    owner,
    interruptAfter: (spec: string, nth = 1) => {
      failAfter = spec;
      remaining = nth;
    },
    interrupt: () => {
      interruptIngest = true;
    },
  };
}
