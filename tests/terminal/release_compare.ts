// Each client sequence gets a separate three-reader check before further fixture writes.
import { strict as assert } from "node:assert";
import { catalog } from "../../src/owner/projection.ts";
import { storageFixture } from "./storage_fixture.ts";
import { compareReaders } from "./compare_readers.ts";

if (import.meta.main) {
  const { repo } = await storageFixture();
  const [count, official, reader] = Deno.args;
  const size = Number(count);
  assert([500, 5000].includes(size));
  const census = await compareReaders(repo, size, () => catalog(repo), official, reader);
  console.log(JSON.stringify(census));
}
