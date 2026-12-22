import assert from "node:assert/strict";
import { Demand } from "../../extensions/models/_lib/media_reservation.ts";
import { Subject } from "../../extensions/models/_lib/collection.ts";
import { Composition } from "../../extensions/models/_lib/inbox.ts";
import { PreferenceChange } from "../../extensions/models/_lib/owner_taste.ts";
import { Query } from "../../src/owner/protocol.ts";

Deno.test("local catalog identifiers survive composition, release intake and copy review without rounding", () => {
  const validators = [
    Query.shape.collection.unwrap().element,
    Composition.shape.seed.unwrap(),
    Composition.shape.subjects.element,
    PreferenceChange.shape.subject.unwrap(),
    Demand.shape.target,
    Subject,
  ];
  for (const schema of validators) {
    for (
      const key of [
        "m-1",
        "m-4701691078562741",
        "m-" + (2 ** 52 + 2 ** 48 - 1),
        "m-" + Number.MAX_SAFE_INTEGER,
      ]
    ) {
      assert.equal(schema.parse(key), key);
    }
    for (
      const key of ["m-01", "m-0", "m-9007199254740992", "m-9007199254740993", "m-1e15", "m--1"]
    ) {
      assert(!schema.safeParse(key).success, key);
    }
  }
  assert(Demand.shape.target.safeParse("e-4701691078562741").success);
  assert(!Demand.shape.target.safeParse("s-4701691078562741").success);
  assert(Subject.safeParse("s-4701691078562741").success);
  assert(!Composition.shape.seed.safeParse("e-4701691078562741").success);
});
