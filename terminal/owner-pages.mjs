import { createWeek } from "./owner-week.mjs";
import { title } from "./model.mjs";
import { createJournal } from "./owner-journal.mjs";
import { createCollection } from "./owner-collection.mjs";
import { createBriefs } from "./owner-briefs.mjs";

export const ownerActions = [
  ["add", "Add a title", "N", "Find a film, episode or season by title and year"],
  ["arrivals", "Arrivals", "U", "Acknowledge the shown receipt IDs"],
  ["shelf", "Library shelves", "Y", "Current, all, wanted, archived, checks and seasons"],
  ["requests", "Requests", "R", "Follow accepted work and frozen membership"],
  ["plan", "Saved decisions", "P", "Review conversations, parts and choices"],
  ["legacy", "Review existing authority", "L", "Review admission, schedule, automation and limits"],
  ["friday", "Friday permissions", "G", "Open a Friday rule and review the next occurrence"],
  ["taste", "Taste and votes", "T", "Preferences, evidence and votes"],
  ["briefs", "Briefs and editions", "B", "Preview a rule and review suggestions"],
  ["lineup", "Different lineup", "D", "Rerank published suggestions. Keep a Monday draft."],
  ["week", "This week", "W", "Weekly allowances, arrival counts and removal review"],
  ["decisions", "Decisions", "J", "Identity, episode links and saved proposals"],
  ["transfers", "Transfers and seeds", "X", "Active, waiting, finishing and recent"],
  ["deliveries", "Deliveries", "V", "Verified receipts, checks and removal status"],
  ["repairs", "Repairs", "", "Inspect incidents, cooldowns and failed searches"],
  ["operations", "Operations", "O", "Plan, refresh discovery, run media or check a command"],
  ["runs", "Run history", "", "Inspect workflow steps and reports"],
  ["automation", "Automation and health", "H", "Storage, services, schedule, admission and limits"],
  ["feed", "Service feed", "", "Pause, filter and open a run or title"],
  ["stats", "Stats", "Z", "Hour, day and week readings and verified deliveries"],
  ["reference", "Reference", "", "Command effects, workflow steps and imported history"],
  ["settings", "Settings", "", "Motion, contrast, session and safety settings"],
  ["open", "Open a handle", "", "Follow a local subject, thread, run, chart or receipt"],
  ["forget", "Forget session", "", "Discard local position and draft on exit"],
].map(([id, label, key, description]) => ({
  id: "owner." + id,
  label,
  key,
  syn: description,
  description,
}));
const readable = (key) => key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]/g, " ");
export const nameOf = (row) =>
  [
    row.title || row.name || row.label || row.key,
    row.year ? "(" + row.year + ")" : null,
    row.episodeTitle || row.subtitle,
  ].filter(Boolean).join("  ");
export function evidence(value, level = 0) {
  if (value == null) return [];
  if (typeof value !== "object") return [String(value)];
  return Object.entries(value).flatMap(([key, v]) => {
    if (v == null || Array.isArray(v) && !v.length) return [];
    const field = "  ".repeat(Math.min(level, 4)) +
      (Array.isArray(value) ? Number(key) + 1 + "." : readable(key));
    if (typeof v === "object") return [field, ...evidence(v, level + 1)];
    return [field + "   " + (v === true ? "yes" : v === false ? "no" : v)];
  });
}
export function parseTitle(text) {
  const query = text.replace(/^(get|request|download|find)\s+/i, "").trim();
  const match = /^(.+?)(?:\s+\((\d{4})\))?(?:\s+[sS](\d{1,4})[eE](\d{1,4}))?$/.exec(query);
  if (!match || match[1].length > 500 || match[4] && +match[4] < 1) throw Error();
  return {
    query: match[1],
    ...(match[2] ? { year: +match[2] } : {}),
    ...(match[3] ? { selection: { scope: "episode", season: +match[3], episode: +match[4] } } : {}),
  };
}
const integer = (value, minimum = 1) => {
  if (!/^\d{1,5}$/.test(value) || +value < minimum || +value > 10000) throw Error();
  return +value;
};
const labelOf = (selection) =>
  [
    selection.scope,
    selection.season == null ? "" : "season " + selection.season,
    selection.episode ? "episode " + selection.episode : "",
    selection.finalEpisode ? "ending " + selection.finalEpisode : "",
  ].filter(Boolean).join(" · ");

export function createPages(context) {
  const { m, panel, brief: b, read, form, review, explain, selected, forget } = context;
  const facts = (heading, value, extra = []) => panel(heading, evidence(value), extra);
  const shared = {
    ...context,
    list: (params) => library.list(params),
    journal: (subject) => journal.operations(0, subject),
    resolveExisting,
    ask,
    desk,
    facts,
    thread,
    requestStatus,
    details: (...args) => library.details(...args),
    files: (...args) => library.files(...args),
    briefPage: (...args) => briefs.briefPage(...args),
    feed: (...args) => journal.feed(...args),
    run: (...args) => journal.run(...args),
  };
  const library = createCollection(shared);
  const journal = createJournal(shared);
  const briefs = createBriefs(shared);
  const calendar = createWeek({ ...shared, pick: briefs.pick });
  function ask(text = "", sheet = {}) {
    if (sheet.kind === "Ask" && m.ownerAsk && sheet.ids.length <= 1) {
      const message = text.trim();
      if (!message) return;
      if (message.startsWith("/")) {
        return explain("Commands", ["Use Actions for library commands."]);
      }
      const row = selected(sheet.link?.subject || sheet.ids[0]);
      const subject = sheet.link?.subject || (sheet.ids.length ? row?.key : undefined);
      return context.sendChat(sheet, message, subject);
    }
    const attached = sheet.link;
    if (attached) {
      if (!text.trim()) return explain("Empty draft", ["Enter a message or go back."]);
      sheet = attached;
    }
    const row = sheet.id
      ? selected(sheet.id)
      : sheet.ids?.length === 1
      ? selected(sheet.ids[0])
      : undefined;
    const subject = sheet.subject || row?.key;
    const ids = sheet.ids ?? [];
    if (text === "Review Get" && ids.length) {
      if (ids.length === 1) return open(ids[0]);
      return panel("Review marks", [
        "Each title needs its own choice.",
        ids.length + " visible marks. No batch will be sent.",
      ], ids.map((id) => b(title(id), () => open(id))));
    }
    if (!text.trim()) {
      return form(
        "Add a title",
        [
          "Include a year in parentheses or an episode code such as S02E03.",
          "Choose an identity and review its scope before requesting.",
        ],
        "Title, year or episode",
        (value) => {
          if (!value) throw Error();
          ask(value, { ...sheet, lookup: true });
        },
      );
    }
    text = text.trim();
    if (
      !attached &&
      /^(?:give me (?:a )?)?(?:different|another) (?:lineup|twenty|20)[.!]?$/i.test(text)
    ) {
      return calendar.lineup();
    }
    const remove =
      /^(?:please )?(?:remove|archive) (\d{1,3})(?: (?:films|movies|copies))?(?: this week)?[.!]?$/i
        .exec(text);
    if (!attached && remove && Number(remove[1]) > 0 && Number(remove[1]) <= 500) {
      return calendar.weekly(Number(remove[1]));
    }
    if (text.startsWith("/")) {
      return explain("Message held", [
        "Use Briefs or Operations for commands. No message was sent.",
      ]);
    }
    const options = [];
    let parsed;
    try {
      parsed = parseTitle(text);
    } catch { /* A free-form question can be saved without matching a title. */ }
    if (parsed && !attached && !sheet.parent && !sheet.previous) {
      const { selection, ...base } = parsed;
      const resolve = (kind, local = false) =>
        resolveCandidates(
          { ...base, mediaKind: kind, ...local ? { local: true } : {} },
          text,
          selection,
        );
      if (!selection) options.push(b("Find film", () => resolve("movie")));
      options.push(
        b(
          selection ? "Find episode · " + labelOf(selection) : "Find series or episode",
          () => resolve("tv"),
        ),
      );
      if (!selection) {
        options.push(
          b(
            "Confirm a local film and year",
            () =>
              base.year
                ? resolve("movie", true)
                : form("Local film", [base.query], "Release year", (value) => {
                  const year = integer(value, 1800);
                  if (year > 2200) {
                    throw Error();
                  }
                  resolveCandidates({ ...base, year, mediaKind: "movie", local: true }, text);
                }),
          ),
        );
      }
    }
    const link = sheet.parent
      ? { parent: sheet.parent }
      : sheet.previous
      ? { previous: sheet.previous }
      : {};
    const thread = sheet.parent || sheet.previous;
    const target = [
      ...(thread ? ["Reply to  " + thread] : []),
      ...(subject ? ["Subject  " + subject] : []),
    ];
    if (ids.length <= 1) {
      options.push(
        b(
          "Save " + (sheet.parent ? "reply" : "message"),
          () =>
            review(
              "Save message",
              "messages.put",
              { text, ...subject ? { subject } : {}, ...link },
              [
                text,
                ...target.length ? target : ["New thread"],
                "Saved to the private inbox. No model call or acquisition is authorized.",
              ],
            ),
        ),
      );
    }
    if (!attached) options.push(b("Preview a suggestion brief", () => briefs.edit({ text })));
    panel(
      "Ask",
      [
        text,
        ...target,
        ...ids.length > 1 ? ["Several subjects attached. Use Review Get to open each one."] : [],
        "Nothing sent. Choose the next step.",
      ],
      options,
      { submission: text },
    );
  }
  function resolveExisting(r, action, season) {
    const query = r.show || r.title || r.name;
    const scope = action === "get-aired" ? "series" : action === "get-episode" ? "episode" : action;
    const choose = (value) => {
      const selection = {
        scope,
        ...scope === "episode"
          ? { season: r.season, episode: r.episode }
          : scope === "through-finale"
          ? { season: value }
          : {},
      };
      resolveCandidates({ query, mediaKind: "tv" }, query, selection);
    };
    if (scope === "through-finale" && season == null) {
      return form("Through finale", [query], "Season", (v) => choose(integer(v, 0)));
    }
    choose(season);
  }
  function resolveCandidates(input, text, selection, part) {
    const kind = input.mediaKind === "movie" ? "film" : "series";
    review("Resolve " + kind, "titles.resolve", input, [
      input.query + (input.year ? " (" + input.year + ")" : ""),
      input.local
        ? "Record the owner-supplied film and year as a local candidate."
        : "Read metadata and save the matching " + kind + " identities.",
      "No transfer will start.",
    ], { context: { text, selection, part } });
  }
  function candidate(c, answer, frame) {
    const options = [];
    const text = frame.context?.text || frame.input?.query || c.title;
    const submit = (selection, category = "tv") => {
      const choice = {
        resolutionId: answer.resolutionId,
        ...c.localId ? { localId: c.localId } : { tmdbId: c.tmdbId },
        selection,
        ...c.mediaKind === "tv" ? { category } : {},
      };
      const part = frame.context?.part;
      const report = [
        nameOf(c),
        c.source + "   " + (c.localId || c.tmdbId),
        c.ownership,
        labelOf(selection),
        ["follow", "through-finale"].includes(selection.scope)
          ? "Includes future additions until stopped or the chosen ending."
          : "Accept this scope under the installed storage and acquisition limits.",
        "The schedule may search, transfer, verify and clean staging after exit.",
      ];
      if (part) return decide(part, { kind: "title", proposal: choice }, report);
      review("Get " + (c.mediaKind === "movie" ? "film" : "episodes"), "titles.request", {
        ...choice,
        text,
      }, report);
    };
    if (c.mediaKind === "movie") options.push(b("Get this film", () => submit({ scope: "movie" })));
    else {
      const selected = frame.context?.selection;
      if (selected) options.push(b("Get " + labelOf(selected), () => submit(selected)));
      const season = (scope, category) =>
        form(nameOf(c), ["Select the season. Use 0 for specials."], "Season", (value) => {
          const s = integer(value, 0);
          if (scope === "episode") {
            return form(
              "Choose episode",
              ["Season " + s],
              "Episode",
              (n) => submit({ scope, season: s, episode: integer(n) }, category),
            );
          }
          submit({ scope, season: s }, category);
        });
      options.push(
        b("One episode", () => season("episode")),
        b("One anime episode", () => season("episode", "anime")),
        b("One season", () => season("season")),
        b("Through finale", () => season("through-finale")),
      );
      for (
        const [scope, label] of [["series", "All aired episodes"], ["latest", "Latest episode"], [
          "remaining",
          "Remaining aired episodes",
        ], ["follow", "Follow future episodes"]]
      ) options.push(b(label, () => submit({ scope })));
    }
    panel("Compare identity", [
      nameOf(c),
      c.originalTitle ? "Original  " + c.originalTitle : "Original title unavailable",
      c.source + "   " + (c.localId || c.tmdbId),
      c.ownership,
      "Resolution  " + answer.resolutionId,
    ], options);
  }
  function requestStatus(id, offset = 0) {
    read("Request", "requests.get", { id, offset, limit: 24 }, (data) => {
      const r = data.requests.find((row) => row.id === id);
      if (!r) return explain("Request unavailable", [id]);
      const links = r.items.map((item) =>
        b(
          [item.key, item.title || item.episodeTitle, item.state || item.status].filter(Boolean)
            .join("  "),
          () => item.key ? library.details(item.key) : facts("Member", item),
        )
      );
      if (offset) {
        links.push(b("Previous members", () => requestStatus(id, Math.max(0, offset - 24))));
      }
      if (offset + r.items.length < r.total) {
        links.push(b("Next members", () => requestStatus(id, offset + 24)));
      }
      if (r.following) {
        if (r.selection.scope === "through-finale" && !r.finale && !r.selection.finalEpisode) {
          links.push(b("Set finale", () =>
            form(
              "Set finale",
              [nameOf(r.media), "Existing accepted work stays in place."],
              "Final episode",
              (n) =>
                review("Set finale", "follows.finale", {
                  id,
                  revision: r.revision,
                  episode: integer(n),
                }, [nameOf(r.media), "Last episode  " + n, "Membership  " + r.revision]),
            )));
        }
        links.push(
          b(
            "Stop following",
            () =>
              review("Stop following", "follows.stop", { id, revision: r.revision }, [
                nameOf(r.media),
                labelOf(r.selection),
                "Stops future additions. Accepted members remain in the queue.",
              ]),
          ),
        );
      }
      links.push(b("Membership and attempts", () => facts("Request evidence", r)));
      panel("Requests", [
        nameOf(r.media),
        labelOf(r.selection),
        (r.expanded
          ? r.delivered + " of " + r.total + " delivered"
          : "Awaiting membership expansion") +
        " · " + (r.following ? "following" : "fixed membership"),
        r.finale ? "Final episode  " + r.finale.episode + " · " + r.finale.actor : "",
        id,
        r.error || r.acceptedAt,
      ], links);
    });
  }
  function threads(offset = 0) {
    read(
      "Conversations",
      "messages.list",
      { offset, limit: 20 },
      (data) =>
        panel("Conversations", [
          "Saved turns and independent choices.",
          data.length ? "Open a turn to see its origin and result." : "No saved messages.",
        ], [
          ...data.map((row) =>
            b(row.state + "  " + row.text, () => thread(row.id), row.actor + " · " + row.createdAt)
          ),
          b("Start a conversation", () => ask()),
          offset && b("Previous turns", () => threads(offset - 20)),
          data.length === 20 && b("More turns", () => threads(offset + 20)),
        ]),
    );
  }
  function decide(part, choice, lines) {
    const { id, slot, revision } = part;
    review(choice.kind === "cancel" ? "Decline part" : "Decide part", "messages.decide", {
      id,
      slot,
      revision,
      choice,
    }, [...lines, "Part " + (slot + 1) + "   " + id, "Revision  " + revision]);
  }
  function thread(id, details = false) {
    read("Thread", "messages.get", { id }, (row) => {
      if (m.ownerAsk && row.askAgent && !details) return context.resumeChat(row);
      const links = [];
      for (const [slot, step] of (row.plan || []).entries()) {
        const part = { id, slot, revision: step.revision }, p = step.proposal;
        const label = "Part " + (slot + 1) + " · " + p.kind;
        if (!step.result && !step.command) {
          if (p.kind === "title") {
            links.push(b("Resolve " + label, () => {
              const resolve = (query) =>
                resolveCandidates(
                  { mediaKind: p.mediaKind, query, ...p.year ? { year: p.year } : {} },
                  row.text,
                  p.selection,
                  part,
                );
              if (p.title) resolve(p.title);
              else form(label, [row.text], "Title", resolve);
            }));
          }
          if (p.kind === "brief") {
            links.push(b("Preview " + label, () => briefs.edit(p.settings, null, part)));
          }
          if (p.kind === "manage") {
            links.push(b("Review " + p.action, () => library.details(p.subject)));
          }
          if (p.kind === "brief-control") {
            links.push(b("Open instruction", () => briefs.briefPage(p.id)));
          }
          if (["manage", "brief-control"].includes(p.kind)) {
            links.push(
              b(
                "Mark reviewed",
                () =>
                  decide(part, { kind: "open" }, [
                    "Record that you opened the dedicated controls.",
                  ]),
              ),
            );
          }
          links.push(
            b(
              "Decline " + label,
              () => decide(part, { kind: "cancel" }, ["Decline this part only.", ...evidence(p)]),
            ),
          );
        }
        if (step.requestId) links.push(b("Track " + label, () => requestStatus(step.requestId)));
        if (step.brief) links.push(b("Open saved brief", () => briefs.briefPage(step.brief)));
        links.push(b(label + " · " + (step.result || "Evidence"), () => facts(label, step)));
      }
      if (row.requestId) links.push(b("Track request", () => requestStatus(row.requestId)));
      if (row.retryHold) {
        links.push(
          b(
            "Retry turn",
            () =>
              review("Retry turn", "messages.retry", { id, revision: row.retryHold }, [
                row.text,
                "Return this turn to the existing inbox.",
              ]),
          ),
        );
      }
      if (row.subject && /^[mes]-\d+$/.test(row.subject)) {
        links.push(b("Open subject", () => library.details(row.subject)));
      }
      if (row.parent || row.previous) {
        links.push(b("Previous turn", () => thread(row.parent || row.previous)));
      }
      if (row.answeredBy) links.push(b("Read reply", () => thread(row.answeredBy)));
      if (["terminal-owner", "board"].includes(row.actor)) {
        const follow = row.state === "question" && !row.plan ? { parent: id } : { previous: id };
        links.push(
          b(
            "Reply",
            () => context.draft({ ...follow, subject: row.subject }),
          ),
        );
      }
      links.push(b("Evidence and revisions", () => facts("Evidence", row)));
      if (row.reply?.stats) {
        links.push(b("Open Stats", () => journal.open("stats:" + row.reply.stats.range)));
      }
      links.push(b("Refresh this turn", () => thread(id)));
      const lines = [
        row.actor + " · " + row.state + " · " + row.createdAt,
        row.text,
        row.reply?.text ||
        (row.retryHold
          ? "Reply failed. Retry this turn to try again."
          : row.working
          ? "Turn in progress"
          : row.askAgent
          ? "Waiting for the inbox agent"
          : "No reply recorded. Free text waits for a connected adapter. Use Find for a local review."),
        ...(row.reply?.choices || []),
        row.responder ? "Answered by " + row.responder : "",
        id,
      ];
      const page = panel("Thread", lines, links);
      if (!row.reply && row.state === "saved" && !row.retryHold) {
        page.interval = row.working ? 500 : 3000;
        let lastRead = 0;
        page.live = async () => {
          const { event } = await context.request("messages.progress", { id });
          if (m.stack.at(-1) !== page || page.help) return;
          page.note = "";
          page.lines = event && !event.done
            ? [...lines, "Draft · " + event.phase, event.text]
            : lines;
          if (Date.now() - lastRead >= 5000) {
            lastRead = Date.now();
            const latest = await context.request("messages.get", { id });
            if (m.stack.at(-1) !== page || page.help) return;
            if (latest.reply || latest.retryHold || latest.state !== "saved") {
              m.stack.pop();
              thread(id);
              return;
            }
          }
          context.repaint();
        };
      }
    });
  }
  function outcome(frame, info, lines) {
    const choices = [];
    if (frame.op === "lineups.save" && info.rows) {
      lines.unshift(info.draft ? "Draft only · no run scheduled" : "Saved · no demand created");
      choices.push(
        b("Open saved lineup", () => calendar.saved(info)),
        b("Different lineup", () => calendar.lineup({ previous: frame.key })),
      );
    }
    if (info.comparison) {
      choices.push(b("Compare releases", () => context.hunt(info.target, info.comparison)));
    }
    if (frame.op === "release.pin" && info.mode) {
      lines.unshift(
        "Choice  " + info.mode,
        "Subject  " + info.target,
        info.confirmed || "No release selected",
        "Selection evidence expires  " + info.expires,
      );
      choices.push(b("Check transfer", () => library.details(info.target)));
    }
    if (frame.op === "titles.resolve" && Array.isArray(info.candidates)) {
      lines.unshift(info.candidates.length + " candidates · compare before requesting");
      for (const c of info.candidates) {
        choices.push(b(nameOf(c) + " · " + c.source, () => candidate(c, info, frame), c.ownership));
      }
      if (!info.candidates.length) choices.push(b("Try a different title", () => ask()));
    }
    if (info.requestId || /^r-[a-f0-9]{64}$/.test(info.id)) {
      choices.push(b("Track request", () => requestStatus(info.requestId || info.id)));
    }
    if (info.id?.startsWith("msg-")) {
      choices.push(
        b(frame.input?.askAgent ? "Read agent reply" : "Read conversation", () => thread(info.id)),
      );
    }
    if (info.brief?.id || info.briefId) {
      choices.push(b("View brief", () => briefs.briefPage(info.brief?.id || info.briefId)));
    }
    if (frame.op === "briefs.decide" && info.brief) {
      choices.push(b("View decisions", () => briefs.briefPage(info.brief)));
    }
    if (info.runId) choices.push(b("Run steps and reports", () => journal.run(info.runId)));
    if (info.preview) {
      lines.unshift(
        "Plan · " + info.preview.acquisitions.length + " acquisitions · " +
          info.preview.deliveries.length + " deliveries",
      );
    }
    if (info.status) lines.unshift(info.status);
    if (frame.op.startsWith("copies.")) library.copyOutcome(frame, info, choices, lines);
    choices.push(b("Evidence", () => facts("Result", info)));
    return choices;
  }
  function open(id, hunt, manage = false) {
    const row = selected(id);
    if (!row) return index();
    if (/^r-[a-f0-9]{64}$/.test(row.id)) return requestStatus(row.id);
    if (row.id.startsWith("msg-")) return thread(row.id);
    if (hunt && /^[me]-[1-9]\d*$/.test(row.key || row.id)) return context.hunt(row.key || row.id);
    return library.details(
      row.key || row.id,
      {},
      hunt,
      !manage && !hunt && /^m-/.test(row.key || row.id),
    );
  }
  function desk(action, id, kind) {
    if (action === "history" || action === "plan") return threads();
    if (action === "refine") return briefs.edit({ text: m.route.q || "" });
    if (action === "taste") return briefs.taste(kind, selected(id));
    const key = action.replace(/^owner\./, "");
    if (key === "plan") return threads();
    if (key === "taste") return briefs.taste(kind, selected(id));
    if (key === "legacy") return journal.desk("authority");
    if (key === "friday") return briefs.list(0, true);
    if (key === "add") return ask();
    if (key === "forget") return forget();
    if (key === "lineup") return calendar.lineup();
    if (key === "week") return calendar.weekly();
    if (key === "briefs") return briefs.list();
    if (key === "arrivals") return library.arrivals();
    if (key === "shelf") return library.shelf();
    if (["transfers", "deliveries", "decisions", "requests", "repairs"].includes(key)) {
      return library.list({ view: key });
    }
    if (key === "open") {
      return form(
        "Open",
        [
          "Use a subject, message or request ID, or run, receipt or stats handle.",
          "Legacy links must point to this installation.",
        ],
        "Handle",
        (value) => journal.open(value),
      );
    }
    return journal.desk(key);
  }
  function index() {
    panel(
      "Actions",
      ["Open a section or use its shortcut."],
      ownerActions.map((a) => b((a.key || " ") + "  " + a.label, () => desk(a.id), a.description)),
    );
  }
  return {
    index,
    ask,
    desk,
    facts,
    open,
    files: library.files,
    thread,
    syncStats: journal.syncStats,
    outcome,
    reconcile: briefs.reconcile,
  };
}
