import { statsReadings } from "./stats-readings.mjs";
import { evidence, nameOf } from "./owner-pages.mjs";

const when = (value) => value == null ? "unknown" : new Date(value).toISOString();
const uuid = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
const id = new RegExp("^" + uuid + "$");
const subject =
  /^(?:[me]-[1-9]\d{0,15}|(?:series|show|s)-[a-zA-Z0-9-]{1,120}|tracked-[a-f0-9]{32}-status|review-tracked-[a-f0-9]{32}-episodes)$/;
const views = [
  "today",
  "library",
  "requests",
  "transfers",
  "deliveries",
  "decisions",
  "repairs",
  "automation",
  "stats",
  "reference",
  "discover",
  "ask",
  "operations",
  "feed",
];
const ranges = ["1h", "24h", "7d"];
const goodTime = (t) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(t) && when(t) === t;
const isThread = (value) => /^msg-[a-f0-9]{64}$/.test(value);
const isRequest = (value) => /^r-[a-f0-9]{64}$/.test(value);
export function parseHandle(text, origin = "http://127.0.0.1:9184") {
  const fail = () => {
    throw Error("Unknown or ambiguous handle");
  };
  if (!text || text.length > 2048 || /[\p{Cc}\p{Cf}\\#]/u.test(text)) fail();
  if (text.startsWith("http://") || text.startsWith("https://")) {
    const url = new URL(text);
    if (
      !origin || url.origin !== origin || !text.startsWith(origin + "/?") || url.username ||
      url.password || url.pathname !== "/"
    ) fail();
    const keys = [...url.searchParams.keys()];
    if (new Set(keys).size !== keys.length) fail();
    if (
      /%(?![a-f0-9]{2})/i.test(url.search) ||
      [...url.searchParams.values()].some((v) => /[\p{Cc}\p{Cf}\uFFFD]/u.test(v))
    ) fail();
    const { view = "today", ...args } = Object.fromEntries(url.searchParams);
    const alias = (value, names) => Object.hasOwn(names, value) ? names[value] : value;
    let page = alias(view, {
      home: "today",
      attention: "decisions",
      catalog: "library",
      briefs: "discover",
    });
    if (page === "activity") {
      page = args.section ?? "deliveries";
      if (
        ![
          "transfers",
          "deliveries",
          "requests",
          "repairs",
          "operations",
          "feed",
          "stats",
          "reference",
        ].includes(page)
      ) fail();
      delete args.section;
    }
    if (!views.includes(page)) fail();
    const only = (...allowed) => Object.keys(args).every((k) => allowed.includes(k));
    if (only("message") && args.message && ["today", "ask"].includes(page)) {
      return parseHandle("thread:" + args.message);
    }
    if (only("brief") && args.brief && ["today", "discover"].includes(page)) {
      return parseHandle("brief:" + args.brief);
    }
    if (only("run") && args.run && ["today", "operations", "feed"].includes(page)) {
      return parseHandle("run:" + args.run);
    }
    if (only("range") && args.range && page === "stats") return parseHandle("stats:" + args.range);
    if (only()) return { type: "page", value: page };
    const items = ["item", "ep", "subject", "feature"].filter((k) => Object.hasOwn(args, k));
    if (items.length > 1) fail();
    const item = args[items[0]];
    if (items.length && !item) fail();
    if (item && isRequest(item) && only(items[0])) return parseHandle(item);
    if (item && !subject.test(item)) fail();
    if (args.subject && ["ask", "today"].includes(page) && only("subject")) {
      return { type: "ask", value: item };
    }
    if (
      !["library", "transfers", "deliveries", "decisions", "requests", "repairs", "today", "ask"]
        .includes(page)
    ) fail();
    const fields = ["page", "q"];
    if (page === "library") fields.push("kind", "sort", "filter");
    if (page === "transfers") fields.push("stage");
    if (item) {
      fields.push(items[0], "season", "detailPage", "candidatePage", "intentPage", "receipt");
    }
    if (!only(...fields)) fail();
    const options = {};
    for (const key of ["page", "detailPage", "intentPage", "candidatePage", "season"]) {
      if (!Object.hasOwn(args, key)) continue;
      if (
        !/^(?:0|[1-9]\d{0,4})$/.test(args[key]) ||
        key !== "season" && (+args[key] === 0 || +args[key] > 50000)
      ) fail();
      options[key] = +args[key];
    }
    if (args.q !== undefined) {
      if (args.q.length > 300) fail();
      options.q = args.q;
    }
    const choice = (key, names, values) => {
      if (!Object.hasOwn(args, key)) return;
      const value = alias(args[key], names);
      if (!values.includes(value)) fail();
      options[key] = value;
    };
    choice("kind", { shows: "series", movies: "movie", episodes: "episode" }, [
      "movie",
      "series",
      "episode",
      "all",
    ]);
    choice("sort", { delivered: "delivery" }, ["title", "title-desc", "release", "delivery"]);
    choice("filter", { removed: "archived", available: "shelf", active: "wanted" }, [
      "wanted",
      "followed",
      "saved",
      "archived",
      "checks",
      "all",
      "shelf",
    ]);
    choice("stage", {}, ["all", "downloading", "queued", "finishing", "seeding"]);
    if (item) {
      if (args.receipt !== undefined) return parseHandle("receipt:" + item + "@" + args.receipt);
      return { type: "subject", value: item, ...Object.keys(options).length ? { options } : {} };
    }
    if (page !== "today" && page !== "ask") return { type: "list", value: page, options };
    fail();
  }
  if (isThread(text)) return { type: "thread", value: text };
  if (isRequest(text)) return { type: "request", value: text };
  if (subject.test(text)) return { type: "subject", value: text };
  const [type, ...rest] = text.split(":"), value = rest.join(":");
  if (
    ["run", "brief", "operation"].includes(type) && id.test(value) ||
    type === "stats" && ranges.includes(value) || type === "subject" && subject.test(value) ||
    type === "thread" && isThread(value) || type === "request" && isRequest(value)
  ) return { type, value };
  if (type === "receipt") {
    const [key, at, ...more] = value.split("@");
    if (!more.length && /^[me]-[1-9]\d{0,15}$/.test(key) && (at === "latest" || goodTime(at))) {
      return { type, value: key, at };
    }
  }
  fail();
}
export function createJournal(c) {
  const {
    m,
    panel,
    brief: b,
    read,
    review,
    form,
    facts,
    status,
    files,
    details,
    thread,
    briefPage,
    requestStatus,
  } = c;
  const more = (
    offset,
    total,
    fn,
    n = 30,
  ) => [
    offset > 0 && b("Previous page", () => fn(offset - n)),
    offset + n < total && b("Next page", () => fn(offset + n)),
  ];
  function open(text) {
    let handle;
    try {
      // Only an explicit, exact legacy origin grants a local selector. This
      // parser does not resolve names, follow URLs or start an HTTP service.
      const origin = text.startsWith("https://")
        ? Deno.env.get("HOARDARR_LEGACY_ORIGIN")
        : undefined;
      handle = parseHandle(text, origin);
    } catch {
      return c.explain("Cannot open", [
        "Use a local handle with one known selector.",
        "No external browser or network request was opened.",
      ]);
    }
    const { type, value, at } = handle;
    if (type === "thread") return thread(value);
    if (type === "subject") return details(value, handle.options);
    if (type === "ask") return c.draft({ subject: value });
    if (type === "list") return c.list({ view: value, ...handle.options });
    if (type === "brief") return briefPage(value);
    if (type === "request") return requestStatus(value);
    if (type === "run") return run(value);
    if (type === "operation") return status(value);
    if (type === "receipt") return files(value, at === "latest" ? undefined : at);
    if (type === "stats") return stats(value);
    if (value === "today") return c.move(0);
    return c.desk(({ library: "shelf", discover: "briefs", ask: "history" })[value] || value);
  }
  function operations(offset = 0, subject) {
    read("Operations", "operations.list", { offset, subject }, (data) => {
      const commands = [
        ["Preview plan", "preview", "Calculate saved work. Writes workflow history and reports."],
        [
          "Refresh discovery",
          "discover",
          "Read configured metadata sources, update the catalog and record a plan.",
        ],
        [
          "Run media",
          "run",
          "This can start transfers, publish verified files and clean staging. Work continues after detach.",
        ],
      ];
      panel("Operations", [
        "Command journal · " + data.total + " operations",
        subject ? "Subject  " + subject : "",
        "Open an entry to check the same key. Detaching leaves accepted work in place.",
      ], [
        ...(subject ? [] : commands).map(([label, op, note]) =>
          b(
            label,
            () =>
              review(label, "operations." + op, {}, [
                note,
                "Follow the run and delivery separately in the journal.",
              ]),
            note,
          )
        ),
        b(
          "Look up a command",
          () =>
            form(
              "Command status",
              ["Use the original key."],
              "Key",
              (key) => open("operation:" + key),
            ),
        ),
        b("Run history and reports", () => run()),
        ...data.rows.map((row) =>
          b(
            [row.op || row.mode, row.state || row.status, when(row.started)].join("  "),
            () =>
              row.key ? status(row.key) : facts("Previous operation", row, [
                row.runId && b("Open run", () => run(row.runId)),
              ]),
            row.key || row.id,
          )
        ),
        ...more(offset, data.total, (n) => operations(n, subject)),
      ]);
    });
  }
  function run(value, offset = 0) {
    read("Run history", "runs.history", { id: value, offset }, (data) => {
      const actions = data.rows.map((r) =>
        value
          ? b([r.job, r.name, r.status].join(" · "), () => facts("Workflow step", r), r.startedAt)
          : b([r.workflowName, r.status, r.startedAt].join("  "), () => run(r.runId), r.runId)
      );
      if (value) {
        actions.push(
          b("Report references", () =>
            panel("Reports", [
              value,
              ...data.reports.length
                ? evidence(data.reports)
                : ["No retained report reference for this run."],
            ])),
          b("Run feed", () => feed({ id: value })),
        );
      }
      panel(
        value ? "Run steps" : "Run history",
        value
          ? [data.workflow + " · " + data.status, value, data.total + " steps"]
          : [data.total + " retained workflows"],
        [...actions, ...more(offset, data.total, (n) => run(value, n))],
      );
    });
  }
  // Only the visible Stats range polls. Cursor details and receipt lists
  // capture one reading so a new delivery cannot change the selected file.
  let visible;
  const readings = statsReadings(async (range, _signal, page) => {
    const data = await c.request("library.stats", { range, page });
    if (
      !data || !Array.isArray(data.active) || !Array.isArray(data.recent) ||
      !Array.isArray(data.buckets) || !Number.isFinite(data.end)
    ) throw Error("Incomplete statistics");
    return data;
  }, () => {
    if (!visible || m.stack.at(-1) !== visible || visible.help) return;
    displayStats(visible);
    c.repaint();
  });
  function syncStats(reset = false) {
    const top = m.stack.at(-1);
    const target = top?.statistics && !top.help && !m.exit ? top : undefined;
    if (reset) {
      readings.reset();
      visible = undefined;
    }
    if (target === visible) return;
    visible = target;
    if (!target) return readings.select(null);
    readings.select(target.statistics.range, target.statistics.page);
    displayStats(target);
  }
  function stats(range = "24h", page = 1, cursor = 0) {
    const sheet = panel("Stats", ["Reading…"], [], { statistics: { range, page } });
    sheet.refresh = () => {
      readings.retry();
      stats(range, page, sheet.i);
    };
    sheet.i = cursor;
    syncStats();
  }
  function displayStats(sheet) {
    const data = readings.shown;
    const target = sheet.statistics.range;
    const requested = target + (sheet.statistics.page > 1 ? " page " + sheet.statistics.page : "");
    const status = readings.failed
      ? requested + " unavailable · R to retry"
      : readings.loading
      ? "Refreshing " + requested + "…"
      : "";
    if (!data) {
      sheet.lines = [status || "Reading…"];
      sheet.items = ranges.map((t, i) => b(t + " range", () => stats(t, 1, i)));
      sheet.i = Math.min(sheet.i, sheet.items.length - 1);
      return;
    }
    const range = data.range;
    const queue = readings.latest ?? data;
    const {
      totalCopies,
      verifiedBytes,
      localCopies,
      localBytes,
      activeMs,
      sampledMs,
      partialHistory,
      bytes,
      coveragePct,
      recent,
      buckets,
      deliveryPage,
    } = data;
    const unit = (v, u) => v == null ? "gap" : v.toLocaleString("en-US") + " " + u;
    const time = (v) => v == null ? "gap" : Math.round(v / 1000) + " s";
    const band = buckets.map((x) => x.bytes == null ? "·" : x.bytes ? "▰" : "_").join("");
    const { active, activeCount } = queue;
    const lines = [
      ...(status ? [status] : []),
      range + "   " + when(data.start) + " – " + when(data.end),
      status || data.catalogStale || data.liveStale || queue.liveStale
        ? "Last known reading · check service health"
        : "Current reading",
      unit(bytes, "B") + " received   " + time(activeMs) + " active    " +
      (status || queue.liveStale ? "Live count unknown" : activeCount + " active at last sample"),
      "Observed " + time(sampledMs) + "   " +
      (partialHistory ? "partial history" : "full interval"),
      band,
      "· gap    _ sampled zero    ▰ bytes observed",
      (data.transfers ?? "unknown") + " verified deliveries   " + unit(verifiedBytes, "B") +
      (data.transfers > 30
        ? "   page " + deliveryPage + " of " + Math.ceil(data.transfers / 30)
        : ""),
      (localCopies ?? "unknown") + " of " + (totalCopies ?? "unknown") + " titles local   " +
      unit(localBytes, "B") + "   " +
      (coveragePct == null ? "coverage unknown" : coveragePct + "% coverage"),
      "Meter since " + when(data.observedSince) +
      ". Changes in session or counter resets leave gaps.",
    ];
    const items = [
      ...ranges.map((t, i) =>
        b((t === range ? "✓  " : "   ") + t + " range", () => stats(t, 1, i))
      ),
      b(
        "Cursor readings",
        () =>
          panel(
            "Readings",
            [range, "Times in UTC. A gap has no reliable byte sample."],
            buckets.map((r) =>
              b(
                when(r.start) + "  " + unit(r.bytes, "B") + "  " + time(r.activeMs),
                () => facts("Interval", { ...r, start: when(r.start), end: when(r.end) }),
              )
            ),
          ),
      ),
      b("Transfer samples", () =>
        facts("Transfer samples", {
          observed: when(queue.end),
          stale: !!status || queue.liveStale,
          active,
        })),
      b("All counters", () => {
        const { recent, buckets, active, ...fields } = data;
        facts("Counters", fields);
      }),
      b(
        "Verified deliveries",
        () =>
          panel("Verified deliveries", [
            range + "   " + when(data.start) + " – " + when(data.end),
            data.transfers > 30
              ? "Page " + deliveryPage + " of " + Math.ceil(data.transfers / 30)
              : "All deliveries",
            recent.length
              ? "Open a title for receipt evidence."
              : "No deliveries in this interval.",
          ], [
            ...recent.map((r) =>
              b(nameOf(r) + "   " + unit(r.bytes, "B"), () => files(r.key, when(r.at)), when(r.at))
            ),
            ...more((deliveryPage - 1) * 30, data.transfers, (n) => stats(range, n / 30 + 1)),
          ]),
      ),
    ];
    sheet.lines = lines;
    sheet.items = items;
    sheet.i = Math.min(sheet.i, items.length - 1);
  }
  function feed(input = {}, filter = "", snapshot) {
    const show = (data, paused = false) => {
      const sources = [...new Set(data.entries.map((row) => row.source))];
      const rows = data.entries.filter((row) => !filter || row.source === filter);
      const entry = (row) =>
        facts("Event", row, [
          row.run && row.kind === "workflow" && b("Steps and reports", () => run(row.run)),
          row.run && id.test(row.run) && b("Related events", () =>
            feed({ id: row.run, kind: row.kind === "method" ? "method" : "workflow" })),
          subject.test(row.subject || row.key) && b("Open subject", () =>
            details(row.subject || row.key)),
        ]);
      const page = panel("Service feed", [
        paused
          ? "Paused here · work continues"
          : data.connected
          ? "Connected · R refresh"
          : "History only · live connection unavailable",
        (filter || "All sources") + " · " + rows.length + " events    " +
        (data.stale ? "stale " : "") + when(data.observed),
      ], [
        b(
          paused ? "Resume feed" : "Pause here",
          () => paused ? feed(input, filter) : feed(input, filter, data),
        ),
        b("All sources", () => feed(input, "", snapshot)),
        ...sources.map((s) => b("Only " + s, () => feed(input, s, snapshot))),
        ...rows.map((row) =>
          b(row.at + "  " + row.label, () => entry(row), row.source + " · " + row.detail)
        ),
      ]);
      if (!paused) {
        page.live = async () => {
          const next = await c.request("service.feed", input);
          if (m.stack.at(-1) !== page || page.help) return;
          const previous = page.items[page.i]?.text;
          m.stack.pop();
          const newPage = show(next);
          const i = newPage.items.findIndex((r) => r.text === previous);
          newPage.i = i >= 0 ? i : Math.min(page.i, newPage.items.length - 1);
          c.repaint();
        };
        page.refresh = () => feed(input, filter);
      }
      return page;
    };
    if (snapshot) return show(snapshot, true);
    read("Service feed", "service.feed", input, (data) => show(data));
  }
  function health() {
    read("Connection", "service.health", {}, (r) => {
      const vpn = r.protection;
      panel("Connection and protection", [
        "VPN  " + vpn.state + (vpn.reason ? " · " + vpn.reason : ""),
        "Observed  " + (vpn.observedAt || "no fresh status"),
        "Catalog  " + r.catalog + " · " + r.reader + " · " + (r.catalogAt || "unavailable"),
        "Transfer reading  " + r.sample + "   Last read  " + when(r.lastSample),
        "Last transfer change  " + when(r.changed),
        "Meter  " + (r.meterAvailable ? "available" : "check saved history") + "   Feed  " + r.feed,
        r.recovery || "No recovery counts in this reading.",
        "Command host  " + (r.commands ? "enabled · admission rechecked on write" : "read only"),
        "A reachable downloader does not verify VPN protection or byte growth.",
      ], [
        b("Check again", health),
        b("Run history", () => run()),
        b("Service feed", () => feed()),
      ]);
    });
  }
  function authority(offset = 0) {
    read("Existing authority", "authority.get", { offset }, (r) => {
      const { regional, policy, reservations, costs } = r;
      const label = (rule) =>
        [
          rule.brief?.paused ? "Paused" : rule.brief ? "Unpaused" : "No current brief",
          rule.brief?.settings.acquisition || rule.grant?.status,
          rule.brief?.settings.text || rule.grant?.settings.text,
        ].join(" · ");
      panel("Existing authority", [
        r.unpaused + " unpaused automatic briefs · " + r.paused + " paused · " + r.grants +
        " grant records",
        "Regional  " + regional.region + " · " +
        (regional.enabled ? "enabled · " + regional.limit + " per week" : "off"),
        "Schedule  " + (r.schedule ? "enabled" : "disabled") + "   Inbox  " + r.inbox +
        "   Identity agent  " + (r.identity ? "enabled" : "off"),
        "Outstanding reservations  " + reservations.outstanding + "   Unresolved charges  " +
        reservations.unresolved,
        "Curator budget  " + policy.modelMicros + " micros · " + costs.heldMicros + " held · " +
        costs.settledMicros + " settled this week",
        "Prior automation can still act. This terminal grants no new automatic allowance.",
        "Check each issuer, revision and pause below. Run history shows what actually ran.",
        "Observed  " + r.at,
      ], [
        b(
          "Limits and outstanding charges",
          () => facts("Limits", { week: r.week, regional, policy, reservations, costs }),
        ),
        b("This week", () => c.desk("owner.week")),
        b("Automation and health", automation),
        ...r.rows.map((rule) =>
          b(label(rule), () =>
            facts("Authority record", rule, [
              rule.brief && b("Open current brief", () => briefPage(rule.id)),
            ]), rule.id)
        ),
        ...more(offset, r.total, authority, 12),
      ]);
    });
  }
  function automation() {
    read("Automation", "automation.get", {}, (r) => {
      panel("Automation and health", [
        r.profile + " · " + (r.enabled ? r.cron : "Schedule disabled") + " · " + r.agent,
        "Ask  " + (r.inference || "Readiness unknown"),
        "Storage  " + r.storage + "   Admission  " + r.admission,
        "Downloader  " + (r.downloader || "unknown") + "   Owner  " + (r.owner || "none observed"),
        "Last check  " + (r.checkedAt || "unknown") + (r.stale ? " · stale" : ""),
        "Live work and last attempts are separate readings.",
        "Configuration, credentials, commissioning and recovery require an operator.",
      ], [
        b("Connection, VPN and last change", health),
        b(
          "Attempts and last success",
          () =>
            read("History", "automation.history", {}, (data) =>
              panel(
                "Service history",
                [data.checkedAt],
                data.components.map((item) =>
                  b(
                    (item.name || item.component || item.workflow || "Service") + "   " +
                      (item.tracking === "tracked"
                        ? "running · heartbeat confirmed"
                        : item.tracking
                        ? "running · " + item.tracking
                        : item.status || item.lastSuccess || "unknown"),
                    () => facts("Service", item, [item.run && b("Open run", () => run(item.run))]),
                  )
                ),
              )),
        ),
        b("Schedule, limits and weekly counters", () => facts("Rules", r)),
        b("Review existing authority", () => authority()),
        b("Source incidents and repair", () => c.desk("owner.repairs")),
        b("Recent service events", () => feed()),
        b("Run history", () => run()),
        b("Settings", () => settings()),
      ]);
    });
  }
  function settings() {
    read("Settings", "capabilities", {}, (r) => {
      const choose = (key, value) => {
        m[key] = value;
        c.flush();
        settings();
      };
      panel("Settings", [
        "Session  " + m.sessionName + " · " + r.reader + " reader · " + r.profile,
        r.effects.length ? "Owner commands enabled" : "Read only",
        r.ownerAsk
          ? "Enter in Ask sends one message to the agent."
          : "Agent replies require a connected adapter.",
        "Motion  " + m.mode + "   Contrast  " + m.theme + "   " + (m.ascii ? "ASCII" : "Unicode"),
        "These display choices apply to this named session.",
      ], [
        ...["Still", "Always", "Skip"].map((t) => b("Opening · " + t, () => choose("mode", t))),
        ...["inherit", "dark", "light"].map((t) => b("Contrast · " + t, () => choose("theme", t))),
        b(m.ascii ? "Use Unicode" : "Use ASCII", () => choose("ascii", !m.ascii)),
        b(m.plain ? "Visual layout" : "Plain layout", () => choose("plain", !m.plain)),
        b("Access and installation", () => facts("Access", r)),
        b("Automation and health", () => automation()),
        b("Forget session", c.forget),
      ]);
    });
  }
  function history() {
    form(
      "Imported history",
      ["Search the active import index. Only an operator can open a raw record."],
      "Title or evidence",
      (text) => {
        if (!text) throw Error();
        read("Imported history", "history.find", { text }, (data) =>
          panel(
            "Imported history",
            [data.generation || "No active import", data.rows.length + " matching records"],
            data.rows.map((row) => b(row.title + " · " + row.group, () => facts("Reference", row))),
          ));
      },
    );
  }
  function reference() {
    read(
      "Reference",
      "reference.get",
      {},
      (d) =>
        panel("Reference", [
          "CLI forms and their effects. Use an operator shell for administrative changes.",
        ], [
          b("Imported history", history),
          b("Inputs, results and replay", () =>
            panel(
              "Contracts",
              ["Versioned commands"],
              d.operations.map((op) => b(op.command, () => facts(op.command, op), op.summary)),
            )),
          b("Workflows", () => facts("Workflows", d.workflowDescriptions)),
          b("Workflow steps", () => facts("Steps", d.stepDescriptions)),
          ...d.commandGroups.map(([group, lines]) =>
            b(group, () => panel(group, lines.flatMap(([cmd, note]) => [cmd, note, ""])))
          ),
        ]),
    );
  }
  function desk(key) {
    if (key === "stats") return stats();
    if (key === "operations") return operations();
    if (key === "runs") return run();
    if (key === "automation") return automation();
    if (key === "authority") return authority();
    if (key === "settings") return settings();
    if (key === "feed") return feed();
    if (key === "reference") return reference();
    return c.explain("Unavailable", ["This action has no current selection."]);
  }
  return { run, feed, desk, open, operations, syncStats };
}
