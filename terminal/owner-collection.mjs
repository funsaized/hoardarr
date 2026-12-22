import { evidence, nameOf } from "./owner-pages.mjs";

const labels = {
  library: "Library",
  decisions: "Decisions",
  requests: "Requests",
  deliveries: "Deliveries",
  transfers: "Transfers",
  repairs: "Repairs",
};
const shelves = {
  shelf: "Current",
  all: "All titles",
  wanted: "Wanted",
  followed: "Followed",
  saved: "Saved",
  archived: "Archived",
  checks: "Check copies",
};
const stages = {
  all: "All stages",
  downloading: "Active",
  queued: "Waiting",
  finishing: "Finishing",
  seeding: "Seeds",
};
const sorts = {
  title: "Title",
  "title-desc": "Title Z–A",
  release: "Release date",
  delivery: "Delivery date",
};
const kinds = { all: "All", movie: "Films", series: "Shows", episode: "Episodes" };
const cap = (text) => text[0].toUpperCase() + text.slice(1).replaceAll("-", " ");
const code = (r) =>
  r.episode == null
    ? ""
    : "S" + String(r.season).padStart(2, "0") + "E" + String(r.episode).padStart(2, "0");
const label = (r) => [code(r), nameOf(r), r.label].filter(Boolean).join(" · ");
export function createCollection(c) {
  const { panel, brief: b, read, review, form, explain, facts, thread, requestStatus } = c;
  function catalog(title, params, show) {
    read(title, "owner.read", params, (d) => {
      if (!d.rules?.stale) return show(d);
      return panel("Settings unavailable", [
        "Last checked  " + d.rules.checkedAt,
        "Storage and permissions are unconfirmed. Changes are on hold.",
      ], [
        b("Check again", () => catalog(title, params, show)),
        b("Service health", () => c.desk("owner.automation")),
      ]);
    });
  }
  const shelf = () =>
    panel("Library shelves", [
      "Current keeps archived copies out of view. All includes earlier work and missing files.",
    ], [
      ...Object.entries(shelves).map(([filter, name]) =>
        b(name, () => list({ view: "library", filter }))
      ),
      b("Look up a holding", () => lookup()),
    ]);
  function lookup(previous = "") {
    form(
      "Look up a holding",
      ["Search the saved catalog by title, provider name or ID."],
      "Name or ID",
      (value) => {
        const text = value.trim();
        if (!text || text.length > 500) throw Error();
        read("Holdings", "library.find", { text }, (rows) => {
          panel("Holdings", [
            text,
            rows.length === 40
              ? "First 40 matches · narrow the search for more"
              : rows.length + (rows.length === 1 ? " match" : " matches"),
          ], [
            ...rows.map((row) =>
              b(nameOf(row), () => details(row.key), row.key + " · " + row.possession)
            ),
            b("Change search", () => lookup(text)),
            b("All titles", () => list({ view: "library", filter: "all" })),
          ]);
        });
      },
      previous,
    );
  }
  function caseEvidence(id) {
    read(
      "Case evidence",
      "cases.get",
      { id },
      (value) =>
        value
          ? facts("Case evidence", value)
          : panel("Case unavailable", [id, "Return to Decisions to check the current evidence."], [
            b("Decisions", () => list({ view: "decisions" })),
          ]),
    );
  }
  const change = (params, field, options) =>
    panel(
      cap(field),
      ["Choose a " + field + "."],
      Object.entries(options).map(([key, text]) =>
        b(text, () => list({ ...params, [field]: key, page: 1 }))
      ),
    );
  function item(r) {
    if (r.request || r.kind === "request") return requestStatus(r.request || r.id);
    if (r.id?.startsWith("msg-")) return thread(r.id);
    if (r.phase === "receipt") return files(r.key, r.at);
    if (r.kind === "incident") return incident(r);
    return details(r.key || r.id);
  }
  function incident(r) {
    facts("Source incident", r, [
      ...(r.affected || []).map((a) => {
        const key = typeof a === "string" ? a : a.key || a.subject;
        return key && b("Open " + (a.title || key), () => details(key));
      }),
      b("Case evidence", () => caseEvidence(r.subject)),
      b(
        "Ask about incident",
        () => c.draft({ subject: r.subject }),
      ),
      b("Service health", () => c.desk("owner.automation")),
    ]);
  }
  function list(params) {
    const { view, filter = "shelf", sort = "title", stage = "all", kind = "all", q = "" } = params;
    catalog(labels[view], params, (d) => {
      const { page, total, items } = d;
      const lines = [total + " results · page " + page + (q ? "   " + q : "")];
      const links = items.map((r) =>
        b(label(r), () => item(r), [r.key || r.id, r.phase, r.at].filter(Boolean).join("  "))
      );
      if (view === "library") {
        lines.push([shelves[filter], kinds[kind], sorts[sort]].join(" · "));
        links.push(
          b("Search titles or aliases", () =>
            form(
              "Search",
              ["Clear the query to return to this shelf."],
              "Title, original name or episode code",
              (q) => list({ ...params, q, page: 1 }),
              q,
            )),
          b("Filter shelf", () => change(params, "filter", shelves)),
          b("Choose kind", () => change(params, "kind", kinds)),
          b("Sort", () => change(params, "sort", sorts)),
        );
      }
      if (view === "transfers") {
        lines.push(stages[stage], "For elapsed samples and both timeline orders, open a title.");
        links.push(
          ...Object.entries(stages).map(([key, text]) => b(text, () => list({ view, stage: key }))),
          b("Recent deliveries", () => list({ view: "deliveries" })),
          b("Health and limits", () => c.desk("owner.automation")),
        );
      }
      if (view === "decisions") {
        links.push(
          ...d.pending.map((p) => b("Message · " + (p.question || p.id), () => thread(p.id))),
          b("Saved proposals", () => c.desk("history")),
        );
      }
      if (view === "repairs") {
        links.push(
          ...d.incidents.map((r) => b("Incident · " + (r.source || r.subject), () => incident(r))),
          b("Source and service history", () => c.desk("owner.automation")),
        );
      }
      if (view === "requests") links.push(b("Add title", () => c.ask()));
      if (view === "deliveries") links.push(b("Unread arrivals", () => arrivals()));
      if (page > 1) links.push(b("Previous page", () => list({ ...params, page: page - 1 })));
      if (page * 30 < total) links.push(b("Next page", () => list({ ...params, page: page + 1 })));
      if (d.catalog.stale || view === "transfers" && d.live.stale) {
        lines.push("Last known reading · R refresh");
      }
      if (d.rules?.storage === "unconfirmed") {
        lines.push("Storage unconfirmed · check health before changes.");
      }
      panel(labels[view], lines, links);
    });
  }
  function acknowledge(receipts) {
    review("Mark seen", "arrivals.ack", { receipts, batch: receipts.length > 1 }, [
      "Acknowledge only these deliveries. Earlier and later receipts keep their status.",
      ...receipts.map((r) => r.subject + "   " + r.verifiedAt),
    ]);
  }
  function arrivals() {
    catalog("Arrivals", { view: "today" }, (d) => {
      const rows = d.arrivals;
      const shown = rows.map((r) => ({ subject: r.key, verifiedAt: r.at }));
      panel("Arrivals", [
        rows.length
          ? rows.length + " shown. Opening a file leaves its unread status in place."
          : "No new verified arrivals.",
        ...rows.map((r) => nameOf(r) + " · " + r.key + "@" + r.at),
      ], [
        ...rows.map((r) => b(nameOf(r) + "  " + r.at, () => files(r.key, r.at))),
        rows.length && b("Acknowledge shown", () => acknowledge(shown)),
        b("All deliveries", () => list({ view: "deliveries" })),
      ]);
    });
  }
  function files(subject, verifiedAt, offset = 0, fileOffset = 0) {
    read("Receipt", "files.get", { subject, verifiedAt, offset, fileOffset }, (rows) => {
      if (!rows.length) {
        return panel("Receipt unavailable", [
          subject,
          verifiedAt,
          "No matching verified receipt. No acknowledgement sent.",
        ], [b("Subject", () => details(subject))]);
      }
      if (!verifiedAt && rows[0].total > 1) {
        const total = rows[0].total;
        return panel("File history", [subject, total + " retained receipts"], [
          ...rows.map((r) =>
            b(
              r.verifiedAt + " · " + r.fileCount + " files",
              () => files(subject, r.verifiedAt),
              r.manifest,
            )
          ),
          offset > 0 && b("Earlier page", () => files(subject, undefined, offset - 10)),
          offset + rows.length < total &&
          b("More receipts", () => files(subject, undefined, offset + rows.length)),
        ]);
      }
      const r = rows[0];
      if (rows.length !== 1 || verifiedAt && verifiedAt !== r.verifiedAt || r.total !== 1) {
        return explain("Ambiguous receipt", [
          "Preserve unread status. Ask the operator to reconcile receipt identities.",
        ]);
      }
      const lines = [
        "receipt:" + subject + "@" + r.verifiedAt,
        r.fileCount + " verified files · recorded evidence",
        "Manifest SHA-256  " + r.manifest,
        r.dir || "External destination",
        ...r.files.flatMap((
          f,
          i,
        ) => [(fileOffset + i + 1) + "  " + f.path, f.bytes + " bytes   SHA-256  " + f.sha256]),
      ];
      const page = (n) => files(subject, r.verifiedAt, 0, n);
      panel("File receipt", lines, [
        fileOffset > 0 && b("Previous files", () => page(Math.max(0, fileOffset - 40))),
        fileOffset + r.files.length < r.fileCount &&
        b("Next files", () => page(fileOffset + r.files.length)),
        b("Open title and current possession", () => details(subject, { receipt: r.verifiedAt })),
        b(
          "Mark this receipt seen",
          () => acknowledge([{ subject, verifiedAt: r.verifiedAt, manifest: r.manifest }]),
        ),
        b("All receipts for " + subject, () => files(subject)),
      ]);
    });
  }
  function timeline(d, order = "newest", page = 1) {
    const subject = d.row.key || d.row.id;
    const show = (timelineOrder, timelinePage) =>
      catalog("Timeline", { item: subject, timelineOrder, timelinePage }, (data) => {
        if (!data.detail || (data.detail.row.key || data.detail.row.id) !== subject) {
          return explain("Timeline unavailable", [subject]);
        }
        timeline(data.detail, timelineOrder, timelinePage);
      });
    const oldest = order === "oldest";
    const first = (page - 1) * 120;
    const count = d.timeline.length ? (first + 1) + "–" + (first + d.timeline.length) : "0";
    panel("Timeline", [
      subject,
      (oldest ? "Oldest" : "Newest") + " first · " + count + " of " + d.timelineCount + " events",
    ], [
      b(
        "Show " + (oldest ? "newest" : "oldest") + " first",
        () => show(oldest ? "newest" : "oldest", 1),
      ),
      b("Command journal for this title", () => c.journal(subject)),
      page > 1 && b("Previous events", () => show(order, page - 1)),
      first + d.timeline.length < d.timelineCount && b("Next events", () => show(order, page + 1)),
      ...d.timeline.map((r) =>
        b(r.at + "  " + (r.label || r.title || r.kind), () =>
          facts("Event", r, [
            r.command && b("Check command", () => c.status(r.command)),
            r.run && b("Open workflow", () => c.run(r.run)),
            r.message && b("Open thread", () => thread(r.message)),
            r.request && b("Track request", () => requestStatus(r.request)),
            r.source === "Delivery" && r.label === "Delivery verified" &&
            b("Open receipt", () => files(subject, r.at)),
          ]), r.detail)
      ),
    ]);
  }
  function decisions(r, allow) {
    const candidate = (choice) => {
      const { id, match, revision } = choice;
      const lines = [nameOf(r), "Review  " + r.id, ...evidence(choice)];
      const decide = (label, op, input) =>
        review(label, "operations." + op, input, [
          ...lines,
          "Selected change",
          ...evidence(input),
          "Rechecks the original case and candidate before writing.",
        ]);
      panel("Compare identities", lines, [
        allow("confirm") &&
        b(
          "Use this series",
          () =>
            decide("Choose series", "confirm", { review: r.id, id, revision: r.reviewRevision }),
        ),
        allow("link") && match &&
        b("Link exact episode", () =>
          decide("Link episode", "resolve", {
            action: "link",
            target: r.id,
            revision: match.revision,
            candidate: id,
            match: match.id,
          })),
        allow("exclude") && revision &&
        b("Exclude this candidate", () =>
          decide("Exclude", "resolve", {
            action: "exclude",
            target: r.id,
            revision,
            candidate: id,
          })),
      ]);
    };
    return (r.candidates || []).map((row) =>
      b("Compare · " + (nameOf(row) || row.id), () => candidate(row), String(row.id))
    );
  }
  function details(subject, opts = {}, hunt = false, overview = false) {
    catalog("Title", { view: "library", filter: "all", item: subject, ...opts }, (d) => {
      if (!d.detail) {
        return panel("No current match", [
          subject,
          "Check the current decisions before acting. Nothing changed.",
        ], [
          b("Decisions", () => list({ view: "decisions" })),
          b("Search titles", () => c.ask()),
        ]);
      }
      const {
        row: r,
        work: w,
        transfer,
        receipts,
        episodes,
        intents,
        messages,
        seasons,
        coverage,
      } = d.detail;
      const key = r.key || r.id, name = nameOf(r), season = opts.season;
      const allowed = (verb) => w.actions.some((a) => a.action === verb && !a.disabled);
      const disabled = w.actions.filter((a) => a.disabled).map((a) =>
        cap(a.action) + " · " + a.disabled
      );
      if (overview) {
        const page = panel(
          name,
          [
            w.label,
            w.next,
            r.delivered && "Verified at delivery  " + r.delivered,
            transfer && "Transfer  " + transfer.state,
          ].filter(Boolean),
          [
            receipts[0] && b("Latest receipt", () => files(key, receipts[0].at)),
            b("Ask about this title", () => c.draft({ subject: key })),
            b("Manage", () => details(subject)),
          ],
        );
        page.poster = key;
        page.attached = key;
        page.ask = () => c.draft({ subject: key });
        return;
      }
      const lines = [
        name,
        code(r),
        key + " · " + w.label,
        w.next,
        w.eligibleAt ? "Next check  " + w.eligibleAt : "",
        w.actor + " · " + w.confidence + " · " + (w.lastChange || "date unavailable"),
        w.rule ? w.rule.name + "   " + w.rule.revision : "",
        ...disabled,
      ];
      if (transfer) lines.push(...evidence(transfer));
      if (!d.control && ["downloading", "paused"].includes(transfer?.state)) {
        lines.push("Pause and resume require a fresh session on the protected downloader.");
      }
      const reviewAction = (action) => {
        const revision = action === "retry" ? r.search?.searchedAt : r.hash;
        const control = ["pause", "resume", "reseed"].includes(action) ? d.control : undefined;
        const effect = {
          retry: "Enable another search for this failed item.",
          pause: "Pause this download. Leave partial files in place. A manual resume is required.",
          resume: "Resume this exact download under current ownership and connection checks.",
          reseed: "Start seeding this exact release again.",
          recheck: "Check the current transfer and recovery state.",
        }[action];
        review(cap(action), "operations.resolve", { action, target: key, revision, control }, [
          name,
          key,
          effect,
          revision,
          control
            ? "Changes to the protected connection or downloader session stop this operation."
            : "",
        ]);
      };
      const saveName = () => {
        const previous = key.startsWith("s-") ? r.title : r.show ? r.episodeTitle || "" : r.title;
        form(
          "Rename",
          [name, "Only the display label changes. File paths stay in place."],
          "New label",
          (value) => {
            if (!value || value.length > 200) throw Error();
            review("Rename", "library.rename", { subject: key, previous, name: value }, [
              key,
              "Was  " + previous,
              "New  " + value,
            ]);
          },
          previous,
        );
      };
      const artwork = () => {
        const revision = r.artworkRevision ?? null;
        panel("Artwork source", [
          name,
          key,
          ...evidence(r.artwork),
          revision ? "Current selection  " + revision : "Provider default",
        ], [
          b(
            "Choose artwork",
            () =>
              form(
                "Artwork",
                [name, "Use an HTTPS JPEG from TMDB or TVmaze without a query or fragment."],
                "Source",
                (source) => {
                  if (!source || source.length > 1500) throw Error();
                  form("Artwork credit", [name, source], "Attribution", (attribution) => {
                    if (!attribution || attribution.length > 200) throw Error();
                    review("Pin artwork", "artwork.change", {
                      subject: key,
                      revision,
                      source,
                      attribution,
                    }, [
                      name,
                      key,
                      source,
                      attribution,
                      "Previous  " + (revision || "provider default"),
                      "A later refresh will retrieve the image.",
                    ]);
                  });
                },
              ),
          ),
          revision &&
          b(
            "Reset to provider",
            () =>
              review("Reset choice", "artwork.change", { subject: key, revision, reset: true }, [
                name,
                key,
                revision,
                "Restore the provider choice at the next refresh.",
              ]),
          ),
        ]);
      };
      const selection = { subject: key, ...season != null ? { season } : {} };
      const scope = [name, key, season != null ? "Season  " + season : "Whole selection"];
      const get = (target) =>
        review("Request copy", "copies.request", target, [
          ...scope,
          key.startsWith("s-")
            ? "Freeze missing catalog episodes including archived copies. Known future airings and unrequested listings stay out."
            : "Use normal search and storage limits. Prior receipts and shared work stay in place.",
        ]);
      const preview = (target) =>
        review("Preview removal", "copies.preview", target, [
          ...scope,
          "Read local files, verify hashes and save a preview. Files stay in place.",
        ]);
      const links = [
        ...decisions(r, allowed),
        /^[me]-/.test(key) && b("Compare releases", () => c.hunt(key)),
        d.control && transfer?.state === "downloading" && !transfer.seed &&
        r.state === "downloading" && allowed("recheck") && b("Pause download", () =>
          reviewAction("pause")),
        ...["retry", "resume", "reseed", "recheck"].filter((action) =>
          allowed(action) && (!["resume", "reseed"].includes(action) || d.control)
        ).map((action) =>
          b(
            ({ retry: "Retry search", reseed: "Resume seed" })[action] || cap(action),
            () => reviewAction(action),
          )
        ),
        allowed("replace") &&
        b(
          "Report wrong release",
          () =>
            review(
              "Report wrong",
              "operations.replace",
              { id: r.replacementRequest, hash: r.hash },
              [
                name,
                key,
                r.hash,
                r.replacementRequest,
                "Exclude this exact release. The file stays until you export it and separately confirm removal.",
              ],
            ),
        ),
        allowed("inspect") &&
        b(
          "Check files",
          () =>
            review("Check files", "copies.inspect", { subject: key, verifiedAt: r.delivered }, [
              name,
              key,
              r.delivered,
              "Recheck the current manifest and record possession. No copy requested.",
            ]),
        ),
        r.copyCheck?.state === "absent" && r.copyCheck.verifiedAt === r.delivered &&
        b("Get missing copy", () => missing(r.copyCheck)),
        (allowed("get") || allowed("fill-series") || season != null && allowed("fill-season")) &&
        b(r.archived ? "Get archived copy" : "Get missing copies", () => get(selection)),
        ...["get-aired", "get-episode", "follow", "through-finale"].filter(allowed).map((action) =>
          b(cap(action), () => c.resolveExisting(r, action, season))
        ),
        ...receipts.map((row) =>
          b(
            (row.unread ? "New · " : "") + "Receipt   " + row.at,
            () => files(key, row.at),
            row.bytes + " bytes",
          )
        ),
        d.detail.receiptCount > 0 && b("All receipts and files", () => files(key)),
        b("Timeline and attempts", () => timeline(d.detail)),
        r.hash &&
        b(
          "Transfer samples",
          () =>
            read(
              "Transfer samples",
              "transfers.history",
              { subject: key },
              (samples) => facts("Transfer samples", samples),
            ),
        ),
        r.hash && b("Release and search evidence", () => facts("Release", r)),
        key.startsWith("s-") && b("Season coverage", () =>
          panel("Coverage", evidence(coverage), [
            b("All seasons", () => details(subject)),
            ...seasons.map((s) => b("Season " + s, () => details(subject, { season: s }))),
          ])),
        ...episodes.map((ep) => b(label(ep), () => item(ep))),
        ...intents.map((o) =>
          b("Request  " + (o.id || o.request), () => requestStatus(o.id || o.request))
        ),
        ...(r.follows || []).map((o) => b("Follow · " + o.scope, () => requestStatus(o.id))),
        ...messages.map((msg) => b("Thread · " + (msg.question || msg.id), () => thread(msg.id))),
        b(
          "Ask about this title",
          () => c.draft({ subject: key }),
        ),
        /^[me]-/.test(key) && b("Related service events", () => c.feed({ subject: key })),
        allowed("rename") && b("Rename", saveName),
        allowed("artwork") && b("Artwork source", artwork),
        (allowed("remove") || season != null && allowed("remove-season")) &&
        b("Preview removal", () => preview(selection)),
        r.removals?.length && b("Removal status", () => facts("Removals", r.removals)),
        b("Case evidence", () => caseEvidence(key)),
        b(
          "Status and evidence",
          () =>
            facts("Evidence", {
              ...r,
              work: w,
              coverage,
              decisions: d.detail.decisions,
              log: d.log,
            }),
        ),
      ];
      for (
        const [field, total] of [
          ["detailPage", Math.max(d.detail.episodeCount, d.detail.receiptCount)],
          ["intentPage", d.detail.intentCount],
          ["candidatePage", d.detail.candidateCount],
        ]
      ) {
        const page = opts[field] || 1;
        const turn = (n) => details(subject, { ...opts, [field]: n });
        const label = {
          detailPage: "titles and receipts",
          intentPage: "requests",
          candidatePage: "candidates",
        }[field];
        if (page > 1) links.push(b("Previous " + label, () => turn(page - 1)));
        if (page * 40 < total) links.push(b("More " + label, () => turn(page + 1)));
      }
      if (hunt) lines.push("Review the pinned release before choosing a search or change.");
      const attach = () => c.draft({ subject: key });
      const screen = panel(hunt ? "Hunt" : name, lines.filter(Boolean), links);
      screen.attached = key;
      screen.ask = attach;
    });
  }
  function missing({ subject, revision, verifiedAt }) {
    if (!revision) {
      return explain("Absence unconfirmed", ["Check the files again before requesting."]);
    }
    review("Get missing copy", "copies.request", { subject, absence: { revision, verifiedAt } }, [
      subject,
      verifiedAt,
      "Absence evidence  " + revision,
      "Request one copy after rechecking the same receipt. Retain earlier history.",
    ]);
  }
  function copyOutcome(frame, info, choices, lines) {
    if (info.state) lines.unshift(info.subject + " · " + info.state);
    if (info.state === "absent" && info.revision) {
      choices.push(b("Get missing copy", () => missing(info)));
    }
    if (info.subject) choices.push(b("Return to title", () => details(info.subject)));
    if (info.removal) {
      lines.unshift(
        info.bytesRemoved + " bytes removed · " + info.status,
        "Removed files stay removed. Check pending files before any retry.",
      );
      choices.push(
        b(
          "Check each file",
          () =>
            read(
              "Removal",
              "copies.status",
              { id: info.removal },
              (value) => facts("Removal", value),
            ),
        ),
      );
    }
    if (["copies.preview", "copies.week"].includes(frame.op)) {
      if (!info.id || info.needsReview || !info.files || info.manifest?.length !== info.files) {
        lines.unshift("No complete removal manifest. Review with the operator. No files removed.");
        return;
      }
      const proof = [
        ...info.titles,
        info.files + " files · " + info.bytes + " bytes",
        ...info.manifest.flatMap(
          (r) => [
            r.subject + "   " + r.path,
            r.verifiedAt + "   " + r.bytes + " bytes",
            "Recorded  " + r.recorded,
            "Checked   " + r.sha256,
            "Manifest  " + r.manifest,
          ],
        ),
        "Preview  " + info.id,
      ];
      lines.unshift(...proof);
      choices.push(
        b("Review exact files", () =>
          review(
            frame.op === "copies.week"
              ? "Remove " + info.titles.length + " local copies"
              : "Remove files",
            "copies.remove",
            { id: info.id, preview: frame.key, exported: true },
            [
              "Permanently remove these local files. Receipts remain. No refund. Removed files stay removed. Hoardarr creates no off-site copy.",
              ...proof,
              "Check a separate export before continuing.",
            ],
            { check: "I exported and checked these files" },
          )),
      );
    }
  }
  return { list, shelf, arrivals, details, files, copyOutcome };
}
