import { strict as assert } from "node:assert";
import { joinCatalog } from "../../src/owner/projection.ts";
import { prepareOwnerView } from "../../src/owner/view.ts";
import { stage } from "../../src/owner/window.ts";

const at = "2026-12-19T00:14:00.000Z";
const digest = "a".repeat(64);
const film = {
  tmdbId: 3,
  title: "Radio Salt",
  year: 1986,
  status: "transferred",
  transferredAt: at,
  remotePath: "Movies/Radio Salt",
  bytes: 63,
  sha256: digest,
  infoHash: "b".repeat(40),
  previousDeliveries: [{ at: "2026-11-10T08:00:00.000Z" }],
};
const proof = {
  key: "m-3",
  at,
  sha: digest,
  aggregate: digest,
  fileKey: "3",
  manifestKey: "3",
  total: 63,
  bytes: 63,
  destination: film.remotePath,
  name: "delivery-m-3-2-" + digest,
};
const receipt = (fields = {}) => ({ facet: "deliveryReceipt", data: { ...proof, ...fields } });
function label(records: object[], changes = {}) {
  const projection = joinCatalog([{ ...film, ...changes }, ...records]);
  const { library } = prepareOwnerView(projection, null);
  assert.equal(library.length, 1);
  return stage(library[0].row)?.[0];
}

Deno.test("only one matching receipt for this attempt can verify a catalog delivery", () => {
  assert.equal(label([receipt()]), "Verified 00:14");
  assert.equal(label([]), "Check evidence");
  assert.equal(label([receipt(), receipt()]), "Check evidence");
  for (
    const patch of [
      { key: "m-4" },
      { fileKey: "4" },
      { manifestKey: "4" },
      { destination: "Movies/Other" },
      { bytes: 62 },
      { total: 62 },
      { total: 62, bytes: 62 },
      { sha: "b".repeat(64) },
      { aggregate: "b".repeat(64) },
      { at: "2026-11-10T08:00:00.000Z" },
      { name: "delivery-m-3-1-" + digest },
    ]
  ) assert.equal(label([receipt(patch)]), "Check evidence", JSON.stringify(patch));
  const pending = {
    status: "transfer-ready",
    transferredAt: null,
    sha256: null,
    remotePath: null,
    bytes: null,
  };
  assert.equal(label([receipt()], pending), "Published · checking");
  assert.equal(label([receipt({ name: "delivery-m-3-1-" + digest })], pending), "Ready to copy");
});

Deno.test("possession and wrong-release evidence override a matching receipt", () => {
  for (
    const [state, want] of [["absent", "Missing"], ["changed", "Check evidence"], [
      "offline",
      "Storage offline",
    ]]
  ) {
    const data = { subject: "m-3", state, verifiedAt: at, checkedAt: at };
    assert.equal(label([receipt(), { facet: "copyReading", data }]), want);
  }
  assert.equal(label([receipt()], { wrongDeliveryHash: film.infoHash }), "Reported");
});
