import { ManageChoice, manageSelected, type SelectedSubject } from "../src/selected_management.ts";
import { libraryCall } from "../src/library_api.ts";
import { MessageId, Reply } from "../extensions/models/_lib/inbox.ts";
import { nativeConfig } from "./native_config.ts";
import { z } from "npm:zod@4.5.1";
const owner = { id: MessageId.parse("msg-" + "c".repeat(64)), actor: "board" };
const episode: SelectedSubject = {
  key: "e-31",
  name: "Home Signal",
  seriesKey: "s-4",
  seriesName: "Signal House",
  season: 1,
  follows: [],
};
const unread = () => {
  throw Error("Unexpected operation");
};
const assert = (v: unknown) => {
  if (!v) throw Error("Unexpected management result");
};
Deno.test("chat manages only the selected subject and uses its observed display name", async () => {
  const rename = ManageChoice.parse({ kind: "manage", action: "rename", name: "New Label" });
  for (const m of ["adapter.external", "pi"]) {
    assert(
      (await manageSelected({ ...owner, actor: m }, episode, rename, unread)).kind === "answer",
    );
  }
  assert((await manageSelected(owner, undefined, rename, unread)).kind === "question");
  assert(!ManageChoice.safeParse({ ...rename, subject: "m-5" }).success);
  const renamed = await manageSelected(owner, episode, rename, (frame, principal) => {
    assert(
      principal === "board" && frame.op === "library.rename" && frame.input.subject === "e-31" &&
        frame.input.previous === "Home Signal",
    );
    return Promise.resolve({ subject: frame.input.subject, name: frame.input.name });
  });
  assert(renamed.kind === "answer" && renamed.text.includes("New Label"));
  await manageSelected(owner, episode, { ...rename, scope: "series" }, (frame) => {
    assert(frame.input.subject === "s-4" && frame.input.previous === "Signal House");
    return Promise.resolve({ subject: "s-4", name: "New Label" });
  });
});
Deno.test("repeat acquisition freezes the same subject and deterministic UUID, with explicit season narrowing", async () => {
  const seen: string[] = [];
  const choice = ManageChoice.parse({
    kind: "manage",
    action: "get-copy",
    scope: "season",
    season: 2,
  });
  for (let i = 0; i < 2; i++) {
    const result = await manageSelected(owner, episode, choice, (frame, principal) => {
      assert(
        principal === "board" && frame.op === "copies.request" && frame.input.subject === "s-4" &&
          frame.input.season === 2,
      );
      seen.push(z.uuid().parse(frame.input.key));
      return Promise.resolve({ id: "r-" + "e".repeat(64), count: 3 });
    });
    assert(result.kind === "answer" && result.text.includes("3 missing copies"));
  }
  assert(seen[0] === seen[1]);
});
Deno.test("chat removal requires a verified preview; adapters cannot attach a forged confirmation", async () => {
  const choice = ManageChoice.parse({ kind: "manage", action: "remove-copy" });
  const id = crypto.randomUUID();
  const incomplete = await manageSelected(
    owner,
    episode,
    choice,
    () => Promise.resolve({ id, files: 3, bytes: 99, needsReview: true }),
  );
  assert(incomplete.kind === "answer" && !incomplete.removal);
  const reply = Reply.parse(
    await manageSelected(owner, episode, choice, (frame) => {
      assert(frame.op === "copies.preview" && frame.input.subject === "e-31");
      return Promise.resolve({ id, files: 3, bytes: 99, needsReview: false });
    }),
  );
  assert(
    reply.kind === "answer" && reply.removal?.id === id && "subject" in reply.removal &&
      reply.removal.subject === "e-31",
  );
  try {
    await libraryCall("/tmp", nativeConfig("/tmp"), {
      version: 1,
      op: "work.reply",
      input: { id: owner.id, token: crypto.randomUUID(), reply },
    }, "adapter.external");
  } catch (error) {
    assert(error instanceof Error && error.message.includes("verified file evidence"));
    return;
  }
  throw Error("Unexpected adapter confirmation");
});
Deno.test("chat stops only an unambiguous observed follow and verifies the resulting rule state", async () => {
  const rule = { id: "r-" + "e".repeat(64), revision: new Date().toISOString() };
  const choice = ManageChoice.parse({ kind: "manage", action: "stop-follow" });
  assert(
    (await manageSelected(owner, { ...episode, follows: [rule, rule] }, choice, unread)).kind ===
      "question",
  );
  const reply = await manageSelected(owner, { ...episode, follows: [rule] }, choice, (frame) => {
    assert(
      frame.op === "follows.stop" && frame.input.id === rule.id &&
        frame.input.revision === rule.revision,
    );
    return Promise.resolve({ requests: [{ id: rule.id, following: false }] });
  });
  assert(reply.kind === "answer" && reply.text.includes("Stopped following Signal House"));
});
