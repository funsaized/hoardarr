import { deepStrictEqual, equal, ok, throws } from "node:assert/strict";
import { operationArguments, parseCommand } from "../../src/owner/operations.ts";
import { EffectFrame, effectInput } from "../../src/owner/owner-protocol.ts";

const command = {
  action: "link",
  target: "review-tracked-" + "a".repeat(32) + "-episodes",
  revision: "def",
  candidate: 87,
  match: 1001,
};
Deno.test("only typed command subjects and action arguments reach the operator process", () => {
  const hash = "b".repeat(40), id = "r-" + "e".repeat(64);
  ok(parseCommand("replace", { id, hash }));
  ok(parseCommand("resolve", { action: "recheck", target: "e-1", revision: hash }));
  ok(
    parseCommand("resolve", {
      action: "retry",
      target: "m-2",
      revision: "2026-01-21T10:13:45.021Z",
    }),
  );
  ok(parseCommand("resolve", command));
  for (
    const data of [
      { ...command, match: undefined },
      { ...command, action: "exclude" },
      { ...command, target: "e-1" },
      { ...command, candidate: -2 },
      { action: "retry", target: "e-1", revision: hash },
      { action: "resume", target: "m-1", revision: "1" },
    ]
  ) {
    equal(parseCommand("resolve", data), undefined);
  }
});

Deno.test("all six fixed operations preserve their operator arguments without accepting flags", () => {
  const id = "r-" + "a".repeat(64), hash = "b".repeat(40);
  const review = "tracked-" + "a".repeat(32) + "-status";
  const revision = "2026-01-21T10:13:45.021Z";
  const stamp = {
    v: 2,
    key: crypto.randomUUID(),
    installation: crypto.randomUUID(),
    generation: crypto.randomUUID(),
    revision: crypto.randomUUID(),
  };
  for (
    const [verb, input, expected] of [
      ["preview", {}, ["plan"]],
      ["discover", {}, ["plan", "--refresh"]],
      ["run", {}, ["run"]],
      ["replace", { id, hash }, ["request", "replace", "--id", id, "--hash", hash]],
      ["confirm", { review, id: 500, revision }, [
        "confirm-series",
        "--review",
        review,
        "--id",
        "500",
        "--revision",
        revision,
      ]],
      ["resolve", command, [
        "resolve",
        "link",
        "--target",
        command.target,
        "--revision",
        command.revision,
        "--candidate",
        "87",
        "--match",
        "1001",
      ]],
    ] as const
  ) {
    const frame = (args: unknown) =>
      effectInput(EffectFrame.parse({ ...stamp, op: "operations." + verb, input: args }));
    deepStrictEqual(operationArguments(verb, frame(input)), expected);
    for (
      const extra of [{ dir: "other" }, { actor: "operator" }, { args: ["--json"] }, {
        command: "organize",
      }]
    ) {
      throws(() => frame({ ...input, ...extra }));
      throws(() => operationArguments(verb, { ...input, ...extra }));
    }
  }
  for (const action of ["pause", "resume", "reseed"]) {
    const input = { action, target: "e-1", revision: hash };
    const control = "e".repeat(64);
    const frame = (args: unknown) =>
      EffectFrame.parse({ ...stamp, op: "operations.resolve", input: args });
    throws(() => effectInput(frame(input)));
    deepStrictEqual(operationArguments("resolve", effectInput(frame({ ...input, control }))), [
      "resolve",
      action,
      "--target",
      "e-1",
      "--revision",
      hash,
      "--control",
      control,
    ]);
  }
});
