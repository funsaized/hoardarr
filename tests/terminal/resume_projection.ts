// Offline presentation fixture only. No sockets or guest identity. The production
// Explain function derives eligibility from the paused, session-bound test sample.
import { strict as assert } from "node:assert";
import { Automation, explain } from "../../src/owner/view.ts";
import { transfers } from "../../src/owner/projection.ts";
import { EffectFrame, effectInput } from "../../src/owner/owner-protocol.ts";
import { operationArguments } from "../../src/owner/operations.ts";
import { fixtureRules } from "../owner_fixture.ts";

const body = JSON.parse(await new Response(Deno.stdin.readable).text());
const hash = "a".repeat(40);
if (body.frame) {
  const frame = EffectFrame.parse(body.frame);
  assert.equal(frame.op, "operations.resolve");
  const args = effectInput(frame);
  assert.deepEqual(operationArguments("resolve", args), [
    "resolve",
    "resume",
    "--target",
    "m-3",
    "--revision",
    hash,
    "--control",
    body.expected,
  ]);
  console.log(JSON.stringify(args));
} else {
  const { detail } = body.snapshot;
  assert(detail.row.hash === hash && detail.row.key === "m-3");
  const [transfer] = transfers(
    [{
      id: hash,
      name: "Paper Machines",
      status: "paused",
      downloadedBytes: 50,
      totalBytes: 100,
      speed: 0,
      peers: 0,
      progress: 50,
    }],
    [],
    [],
    undefined,
    body.session,
  );
  const rules = Automation.parse(fixtureRules);
  const work = explain(detail.row, transfer, rules);
  assert(work.actions.some((a) => a.action === "resume" && !a.disabled));
  console.log(JSON.stringify({
    ...body.snapshot,
    control: transfer.session,
    detail: { ...detail, transfer, work },
  }));
}
