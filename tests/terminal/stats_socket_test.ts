import { deepStrictEqual, equal, rejects } from "node:assert/strict";
import { statsAnswer, terminalStats } from "../../src/library_stats.ts";
import { libraryStats, TransferMeter } from "../../src/owner/stats.ts";
import { Reply } from "../../extensions/models/_lib/inbox.ts";
import { libraryCall } from "../../src/library_api.ts";
import { temporary } from "../helpers.ts";
import { nativeConfig } from "../native_config.ts";

Deno.test("a worker can request one bounded Stats summary and store the range with its reply", () =>
  temporary(async (dir) => {
    await Deno.chmod(dir, 0o700);
    const path = dir + "/command.sock";
    using listener = Deno.listen({ transport: "unix", path });
    await Deno.chmod(path, 0o600);
    const { buckets: _b, active: _a, recent: _r, ...value } = libraryStats(
      "1h",
      new TransferMeter(),
      [],
      [],
      false,
      false,
      Date.UTC(2026, 11, 1, 12),
    );
    async function poll(text: string) {
      const receive = async () => {
        using client = await listener.accept();
        const packet = new Uint8Array(512);
        let n = 0;
        while (!n || packet[n - 1] !== 10) {
          const read = await client.read(packet.subarray(n));
          if (!read || n + read >= packet.length) throw Error("Unexpected Stats request");
          n += read;
        }
        deepStrictEqual(JSON.parse(new TextDecoder().decode(packet.subarray(0, n))), {
          v: 2,
          op: "library.stats",
          input: { range: "1h", summary: true },
        });
        const encoded = new TextEncoder().encode(text);
        for (let sent = 0; sent < encoded.length;) {
          sent += await client.write(encoded.subarray(sent, sent + 71));
        }
      };
      const [result] = await Promise.all([terminalStats("1h", dir), receive()]);
      return result;
    }
    const summary = await poll(JSON.stringify(value) + "\n");
    deepStrictEqual(summary, value);
    equal(
      statsAnswer(summary, "transfers"),
      "The catalog recorded 0 verified deliveries in the past hour.",
    );
    equal(
      statsAnswer(summary, "activeMs"),
      "Active-time observations are unavailable for the past hour.",
    );
    const reply = {
      kind: "answer",
      text: statsAnswer(summary, "coverage"),
      stats: { range: "1h", metric: "coverage" },
    };
    deepStrictEqual(Reply.parse(reply), reply);
    for (const role of ["board", "terminal-owner"] as const) {
      const capabilities = await libraryCall(dir, nativeConfig(dir), {
        version: 1,
        op: "capabilities",
      }, role) as { operations: string[] };
      equal(capabilities.operations.includes("library.stats"), true);
    }
    for (
      const changes of [{ range: "7d" }, { end: value.start }, { active: [{}] }, { localBytes: -1 }]
    ) {
      await rejects(poll(JSON.stringify({ ...value, ...changes }) + "\n"));
    }
    await rejects(poll(JSON.stringify(value)), /Incomplete stats/);
    await Deno.chmod(path, 0o660);
    await rejects(terminalStats("1h", dir), /Untrusted stats socket/);
    await Deno.chmod(dir, 0o750);
    await rejects(terminalStats("1h", dir), /Untrusted stats directory/);
  }));
