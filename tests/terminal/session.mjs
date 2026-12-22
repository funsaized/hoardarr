#!/usr/bin/env node
// Offline query-session pipe double. The real QuerySession owns framing, deadlines and lifetime.
import { appendFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const paged = args[3] === "--select";
if (!paged && args.join(" ") !== "data query --session --json") throw Error();
const arg = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
function* pageRequest() {
  if (
    args[0] !== "data" ||
    args[1] !== "query" ||
    arg("--sort") !== "createdAt:asc" ||
    args.at(-1) !== "--json"
  ) {
    throw Error();
  }
  yield JSON.stringify({
    predicate: args[2],
    select: args[4],
    limit: Number(arg("--limit")),
    cursor: Number(arg("--cursor") ?? 0),
  });
}
const read = (path) => readFileSync(path, "utf8");
const base = JSON.parse(read("seed"));
let last, rows, hint, previous, inventory = 0;
function log(kind) {
  appendFileSync("reads", kind + "\n");
}
log("launch");
const compare = !paged && JSON.parse(read("overlay")).comparable === true;
if (!paged) console.log(JSON.stringify({ session: 1, compareInventory: compare ? 1 : undefined }));
for await (const line of paged ? pageRequest() : createInterface({ input: process.stdin })) {
  const q = JSON.parse(line);
  const raw = read("overlay");
  if (raw !== last) {
    const {
      lateSalt,
      burst = 0,
      single = 0,
      second = 0,
      decision,
      offline,
      delay = 0,
      loseHint,
      removeMovie,
    } = JSON.parse(raw);
    if (offline) process.exit(1);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    last = raw;
    if (!loseHint || !hint) hint = createHash("sha256").update(raw).digest("hex");
    rows = base.map(([d, b, x], i) => {
      const n = i === 0 && single ? single : i === 1 && second ? second : i < 250 ? burst : 0;
      if (lateSalt && i === 300) {
        const meta = d.slice();
        meta[6] = "41000000-0000-4000-8000-000000000301";
        meta[7]++;
        return [meta, { ...b, title: "A Better Salt" }, x];
      }
      if (!n) return [d, b, x];
      const id = createHash("sha256")
        .update(d[6] + ":" + n + ":" + burst)
        .digest("hex")
        .slice(0, 32);
      const meta = d.slice();
      meta[6] = id.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
      meta[7] += n;
      return [meta, { ...b, title: b.title + " · Cut " + n }, x];
    });
    if (removeMovie) {
      if (
        !Number.isSafeInteger(removeMovie) || removeMovie < 1 || removeMovie > 250 ||
        rows[removeMovie - 1][0][4] !== "movie"
      ) throw Error();
      rows.splice(removeMovie - 1, 1);
    }
    if (decision) rows.push(decision);
    if (JSON.parse(raw).newestFirstMovie) rows.push(rows.shift());
  }
  if (q.hint) {
    log("hint");
    console.log(JSON.stringify({ hint: JSON.parse(raw).untracked ? null : hint }));
    continue;
  }
  if (q.descending && q.select === "id" && q.limit === 1) {
    log("latest");
    const id = JSON.parse(raw).badHead ? false : rows.at(-1)?.[0][6];
    console.log(
      JSON.stringify({ results: id === undefined ? [] : [id], limited: id !== undefined }),
    );
    continue;
  }
  if (paged) {
    const { fault } = JSON.parse(raw);
    if (fault) {
      const broken = {
        incomplete: { results: [], limited: true },
        repeat: { results: [rows[0][0]], limited: true, nextCursor: "1" },
        malformed: { results: [] },
      };
      console.log(JSON.stringify(broken[fault]));
      continue;
    }
  }
  let found = rows;
  if (!q.models && q.predicate.includes("id in [")) {
    const ids = new Set(JSON.parse(q.predicate.split("id in ")[1]));
    found = rows.filter(([d]) => ids.has(d[6]));
  }
  const meta = q.models || q.select.startsWith("[ns,");
  log(found !== rows ? "target " + found.length : meta ? "inventory" : "full");
  const results = meta ? found.map(([d]) => d) : found;
  const begin = q.cursor ?? 0,
    end = begin + (paged ? Math.min(q.limit, JSON.parse(raw).pageSize ?? q.limit) : q.limit);
  const limited = end < results.length;
  const nextCursor = paged && limited ? String(end) : undefined;
  if (compare && q.models) {
    const { broken } = JSON.parse(raw);
    const snapshot = JSON.stringify([q.models, results]);
    if (q.compare === inventory && previous === snapshot && !limited) {
      log("matched");
      console.log(JSON.stringify({
        matched: broken === "id" ? inventory + 1 : inventory,
        limited: broken === "limited",
        count: results.length + (broken === "count" ? 1 : 0),
      }));
      continue;
    }
    previous = limited ? undefined : snapshot;
    console.log(
      JSON.stringify({ inventory: ++inventory, results: results.slice(begin, end), limited }),
    );
    continue;
  }
  console.log(JSON.stringify({ results: results.slice(begin, end), limited, nextCursor }));
}
