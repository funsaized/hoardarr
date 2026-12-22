import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { parse } from "npm:yaml@2.8.1";
import { model as archives } from "../extensions/models/archives.ts";
import { model as artwork } from "../extensions/models/artwork.ts";
import { model as research } from "../extensions/models/brief_research.ts";
import { model as installedEpisodes } from "../extensions/models/episode_catalog.ts";
import { model as fixture } from "../extensions/models/fixture_provider.ts";
import { model as installedFiles } from "../extensions/models/media_files.ts";
import { model as installedMovies } from "../extensions/models/movie_catalog.ts";
import { model as installedNetwork } from "../extensions/models/network_session.ts";
import { model as pipeline } from "../extensions/models/pipeline.ts";
import { model as provider } from "../extensions/models/provider.ts";
import { model as episodes } from "../extensions/models/public_episode_catalog.ts";
import { model as files } from "../extensions/models/public_media_files.ts";
import { model as movies } from "../extensions/models/public_movie_catalog.ts";
import { model as network } from "../extensions/models/public_network_session.ts";
import { model as requests } from "../extensions/models/requests.ts";
import { builtins } from "../src/providers.ts";

Deno.test("public and installed models share the complete upgrade chain", () => {
  for (
    const [published, installed] of [
      [episodes, installedEpisodes],
      [files, installedFiles],
      [movies, installedMovies],
      [network, installedNetwork],
    ] as const
  ) {
    equal(published.version, installed.version, published.type);
    deepStrictEqual(published.upgrades, installed.upgrades, published.type);
    equal(published.upgrades.at(-1)?.toVersion, published.version, published.type);
    const versions = published.upgrades.map((step) => step.toVersion);
    const order = new Intl.Collator("en", { numeric: true });
    for (let i = 1; i < versions.length; i++) {
      ok(order.compare(versions[i - 1], versions[i]) < 0, published.type);
    }
  }
});

Deno.test("terminal release upgrades preserve arguments and match the installed bindings", async () => {
  const manifest = parse(await Deno.readTextFile(new URL("../manifest.yaml", import.meta.url)));
  const bindings = builtins.filter((entry) => entry.type === fixture.type);
  deepStrictEqual(bindings.map((entry) => entry.version), [fixture.version]);
  for (
    const model of [
      archives,
      artwork,
      research,
      fixture,
      pipeline,
      provider,
      episodes,
      movies,
      requests,
    ]
  ) {
    equal(model.version, manifest.version, model.type);
    const step = model.upgrades.at(-1)!;
    equal(step.toVersion, model.version, model.type);
    const previous = Object.freeze({ installation: "existing", enabled: false, limit: 0 });
    const next = step.upgradeAttributes(previous);
    deepStrictEqual(next, previous, model.type);
  }
});
