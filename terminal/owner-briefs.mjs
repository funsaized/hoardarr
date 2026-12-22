import { evidence, nameOf } from "./owner-pages.mjs";
const labels = { picks: "Picks", saved: "Saved", requested: "Requested", feedback: "Feedback" };
const decisions = { save: "Save", pass: "Pass", undo: "Undo", useful: "Useful", get: "Get" };
const fields = {
  text: "Instruction",
  timezone: "Time zone",
  region: "Region",
  language: "Language",
  maxMinutes: "Maximum minutes",
  genres: "Required genres",
  preferences: "Preferred genres",
  exclude: "Excluded genres",
  limit: "Picks per edition",
};
const ret = "Earlier conversations, Swamp versions, exports and backups may keep this evidence.";
const split = (value) => value.split(",").map((x) => x.trim()).filter(Boolean);
const initial = () => ({
  text: "",
  cadence: "once",
  timezone: "UTC",
  region: "US",
  limit: 3,
  genres: [],
  preferences: [],
  exclude: [],
});
export function differences(current, proposed) {
  const saved = { ...current.settings, useTaste: !!current.useTaste };
  const draft = { ...proposed.settings, useTaste: !!proposed.useTaste };
  const show = (v) =>
    Array.isArray(v)
      ? v.join(", ") || "None"
      : v == null
      ? "None"
      : typeof v === "boolean"
      ? (v ? "yes" : "no")
      : String(v);
  const names = { ...fields, cadence: "Cadence", acquisition: "Authority", useTaste: "Use taste" };
  return [...new Set([...Object.keys(saved), ...Object.keys(draft)])].flatMap((key) =>
    JSON.stringify(saved[key]) === JSON.stringify(draft[key]) ? [] : [
      names[key] || key,
      "Current   " + show(saved[key]),
      "Draft     " + show(draft[key]),
    ]
  );
}

export function createBriefs(c) {
  const { brief: b, panel, form, review, read, facts, explain, requestStatus, details } = c;
  function list(offset = 0, friday = false) {
    read(
      "Briefs",
      "briefs.list",
      { offset, limit: 20 },
      (rows) =>
        panel(friday ? "Friday permissions" : "Briefs and editions", [
          friday
            ? "Friday rules · check the next run and current limits."
            : "Create one edition or schedule Friday suggestions.",
          "Review source facts and today’s possession before choosing Get.",
          "No new paid inference or automatic downloads.",
        ], [
          b("New brief", () => edit()),
          ...rows.filter((row) => !friday || row.settings.cadence === "friday").map((r) =>
            b(
              (r.paused ? "Paused · " : "") + r.settings.text,
              () => briefPage(r.id),
              r.settings.cadence + " · revision " + r.revision,
            )
          ),
          b(
            "Example · short mysteries",
            () => edit({ text: "Suggest short mysteries", genres: ["Mystery"], maxMinutes: 90 }),
          ),
          b(
            "Example · weekly documentaries",
            () =>
              edit({
                text: "Documentaries every Friday",
                genres: ["Documentary"],
                cadence: "friday",
              }),
          ),
          b("Taste and preferences", () => taste("review")),
          b("Different lineup", () => c.desk("owner.lineup")),
          b("This week", () => c.desk("owner.week")),
          offset > 0 && b("Previous briefs", () => list(offset - 20, friday)),
          rows.length === 20 && b("More briefs", () => list(offset + 20, friday)),
        ]),
    );
  }
  function reconcile(input) {
    read("Compare revisions", "briefs.get", { id: input.id }, ({ brief }) => {
      if (brief.id !== input.id) return explain("Brief unavailable", [input.id]);
      const changes = differences(brief, input);
      panel("Compare revisions", [
        "Draft based on revision " + input.revision,
        "Current revision " + brief.revision + " · " + (brief.paused ? "paused" : "active"),
        "No changes saved.",
        ...changes.length ? changes : ["Settings already match."],
        "Review a new preview before saving.",
      ], [
        b("Open current brief", () => briefPage(brief.id)),
        b("Edit from current", () => edit(brief.settings, brief)),
        changes.length &&
        b("Review draft against current", () => edit(input.settings, brief, null, input.useTaste)),
      ]);
    });
  }
  function edit(settings = {}, existing, part, useTaste = existing?.useTaste || false) {
    const values = { ...initial(), ...settings, acquisition: "suggestions" };
    const revise = (key, value) => {
      const next = { ...values, [key]: value };
      if (value === undefined) delete next[key];
      edit(next, existing, part, useTaste);
    };
    const change = (key) => {
      const array = Array.isArray(values[key]);
      const hint = array
        ? "Use commas between genres. Clear to remove."
        : key === "timezone"
        ? "Use an IANA zone such as Europe/Prague."
        : key === "region"
        ? "Use a two-letter region."
        : key === "maxMinutes"
        ? "1–600 or blank"
        : key === "limit"
        ? "1–12"
        : "";
      form(fields[key], [values.text, hint], fields[key], (v) => {
        if (array) {
          const tags = split(v);
          if (tags.length > 12 || tags.some((s) => s.length > 60)) throw Error();
          return revise(key, tags);
        }
        if (key === "region") {
          if (!/^[a-z]{2}$/i.test(v)) throw Error();
          v = v.toUpperCase();
        }
        if (key === "timezone") new Intl.DateTimeFormat("en", { timeZone: v });
        if (key === "limit" || key === "maxMinutes" && v) {
          if (!/^\d+$/.test(v) || +v < 1 || +v > (key === "limit" ? 12 : 600)) throw Error();
          v = +v;
        }
        if (!v && !["language", "maxMinutes"].includes(key)) throw Error();
        revise(key, v || undefined);
      }, array ? values[key].join(", ") : String(values[key] ?? ""));
    };
    if (!values.text) return change("text");
    const draft = { id: existing?.id, revision: existing?.revision, settings: values, useTaste };
    function preview() {
      if (!existing) return showPreview();
      read("Current rule", "briefs.get", { id: existing.id }, ({ brief }) => {
        if (brief.revision !== existing.revision) return reconcile(draft);
        showPreview();
      });
    }
    function showPreview() {
      const args = existing
        ? { id: existing.id, revision: existing.revision, settings: values }
        : values;
      read("Preview", "briefs.preview", args, (d) => {
        const lines = [
          ...evidence(d.settings),
          d.next ? "Next  " + d.next : "Single edition",
          d.warning || "Suggestions only. Get requires a separate decision.",
          ...d.impact ? ["Against the last edition", ...evidence(d.impact)] : [],
        ];
        if (!part) {
          lines.unshift(
            useTaste ? "Use current local taste for each edition" : "No taste features applied",
          );
        }
        if (existing) {
          lines.unshift(
            "Replace revision " + existing.revision + "   " + existing.id,
            ...differences(existing, draft),
          );
        }
        if (part) lines.unshift("Proposal " + (part.slot + 1) + "   " + part.revision);
        const label = existing
          ? "Save changes"
          : d.settings.cadence === "friday"
          ? "Schedule suggestions"
          : "Save once";
        panel("Preview", lines, [
          b(
            label,
            () =>
              part
                ? review(label, "messages.decide", {
                  ...part,
                  choice: { kind: "brief", settings: d.settings },
                }, lines)
                : review(label, "briefs.save", {
                  id: existing?.id || crypto.randomUUID(),
                  revision: existing?.revision || 0,
                  settings: d.settings,
                  useTaste,
                }, lines),
          ),
          existing && b("Compare revisions", () => reconcile(draft)),
          b("Edit", () => edit(d.settings, existing, part, useTaste)),
        ]);
      });
    }
    panel(existing ? "Edit brief" : "Draft brief", [
      values.text,
      "Suggestions only · " + values.cadence + " · " + values.timezone,
      "Preview changes before saving.",
    ], [
      b("Preview", preview),
      !part &&
      b("Use taste · " + (useTaste ? "yes" : "no"), () => edit(values, existing, part, !useTaste)),
      b(
        values.cadence === "once" ? "Every Friday" : "Once",
        () => revise("cadence", values.cadence === "once" ? "friday" : "once"),
      ),
      ...Object.entries(fields).map(([key, label]) =>
        b(label + "   " + (values[key] || "—"), () => change(key))
      ),
    ]);
  }
  function briefPage(id, query = {}) {
    read("Brief", "briefs.get", { id, ...query }, (data) => {
      const r = data.brief, s = r.settings, rev = "Revision " + r.revision;
      const lines = [
        s.text,
        rev + " · " + (r.paused ? "paused" : s.cadence) + " · " + s.acquisition,
        data.next ? "Next  " + data.next : "No next run recorded",
        id,
        data.runCount + " editions",
      ];
      const command = (label, key, note) =>
        review(label, "briefs." + key, { id, revision: r.revision }, [...lines, note]);
      const change = (patch) => briefPage(id, { ...query, ...patch });
      const picks = data.runs.flatMap((run) =>
        run.picks.map((item) =>
          b(
            nameOf(item),
            () => pick(item, run, data),
            "Rule " + run.brief.revision + " · " +
              (item.current.held ? "held" : item.eligible ? "eligible" : "check facts"),
          )
        )
      );
      const { offset, total, counts } = data.page, h = query.historyOffset || 0;
      const safe = s.acquisition === "suggestions";
      const controls = [
        b("Criteria and permission", () =>
          facts("Permission", r, [
            b("Authorization limits", () =>
              explain("Authorization", [
                "New automatic acquisitions and paid inference are off.",
                "Existing limits and accepted work remain in force. A preview grants no permission.",
                "Review a suggestion and choose Get for a single request.",
              ])),
          ])),
        b("Edit", () => edit(s, r)),
        !r.paused &&
        b("Pause", () =>
          command(
            "Pause",
            "pause",
            "Stop future editions. Accepted work and budget evidence remain.",
          )),
        r.paused && safe &&
        b("Resume", () => command("Resume", "resume", "Resume suggestions under this rule.")),
        !r.paused && safe &&
        b("Run now", () =>
          command(
            "Run now",
            "run",
            "Queue an edition using configured metadata sources. No paid call authorized.",
          )),
        !safe &&
        b("Review automatic permission", () =>
          explain("Permission held", [
            "Edit to suggestions before a manual run or resume.",
            "Acquisition requires proven storage and policy boundaries.",
          ])),
        ...Object.entries(labels).map(([section, label]) =>
          b(label + "  " + counts[section], () => briefPage(id, { section }))
        ),
        ...data.history.map((row) =>
          b(
            row.createdAt + "   " + row.state + "   " + row.picks + " picks",
            () => briefPage(id, { run: row.id, section: "picks" }),
            "Rule " + row.revision,
          )
        ),
        h > 0 && b("Previous editions", () => change({ historyOffset: h - 12 })),
        h + 12 < data.runCount && b("More editions", () => change({ historyOffset: h + 12 })),
      ];
      if (query.run && data.runs.length) {
        const run = data.runs.find((x) => x.id === query.run);
        if (run) lines.push(run.state + " · rule " + run.brief.revision, run.note || "", run.id);
      }
      panel("Brief", lines, [
        ...picks,
        offset > 0 && b("Previous picks", () => change({ offset: offset - 12 })),
        offset + 12 < total && b("More picks", () => change({ offset: offset + 12 })),
        ...controls,
      ]);
    });
  }
  function pick(row, run, data) {
    const { current } = row;
    const prior = data.decisions.find((d) => d.pick === row.id && d.run === run.id);
    const revision = prior?.revision || 0;
    const subject = current.subject || row.subject;
    const request = current.request || prior?.requestId;
    const lines = [
      nameOf(row),
      "Rule " + run.brief.revision + " · " + run.brief.settings.text,
      "At publication  " +
      (row.local ? "already local" : row.eligible ? "eligible" : "needs review"),
      "Now  " +
      (current.conflict
        ? "conflicting identity"
        : current.unconfirmed
        ? "possession unconfirmed"
        : current.held
        ? "verified"
        : current.missing
        ? "missing"
        : current.removed
        ? "removed"
        : request
        ? "requested"
        : "no matching receipt"),
      ...row.matched,
      ...row.unknowns,
      prior ? "Decision  " + prior.decision + " · revision " + revision : "No decision",
    ];
    const decide = (decision) => {
      const note = decision === "get"
        ? "Request this one film. Normal search and capacity limits apply."
        : "Record feedback. Accepted requests and files stay in place.";
      review(decisions[decision], "briefs.decide", {
        run: run.id,
        pick: row.id,
        decision,
        revision,
      }, [
        ...lines,
        "Identity  " + (row.tmdbId || row.localId),
        "Edition  " + run.id,
        "Pick  " + row.id,
        note,
      ]);
    };
    const canGet = !current.held && !current.conflict && !current.unconfirmed && !request &&
      row.eligible;
    panel("Why this pick", lines, [
      b("Source facts", () => facts("Evidence", row)),
      b("Original rule", () => facts("Original rule", run.brief)),
      ...["save", "pass", "useful", ...prior ? ["undo"] : [], ...canGet ? ["get"] : []].map((k) =>
        b(decisions[k], () => decide(k))
      ),
      request && b("Track request", () => requestStatus(request)),
      subject && b("View title", () => details(subject)),
      current.held && subject && b("View file", () => c.files(subject)),
      b(
        "Refine genres",
        () =>
          edit({
            ...data.brief.settings,
            preferences: [...new Set([...data.brief.settings.preferences, ...row.genres])].slice(
              0,
              12,
            ),
          }, data.brief),
      ),
      b("Return to latest brief", () => briefPage(data.brief.id)),
    ]);
  }
  function taste(kind, row) {
    read("Taste", "taste.get", {}, (d) => {
      const target = row?.key || row?.id;
      const update = (action, subject) =>
        review(
          ({
            "+": "More like this",
            "-": "Less like this",
            undo: "Undo",
            forget: "Forget",
            clear: "Clear taste",
          })[action],
          "taste.change",
          { revision: d.revision, action, subject },
          [
            subject || "All taste features",
            "Revision " + d.revision,
            "Only future suggestions using taste can change. Requests, edition history and explicit rule criteria stay in place.",
            ret,
          ],
        );
      const canVote = /^m-[1-9]\d*$/.test(target);
      if (canVote && ["plus", "minus"].includes(kind)) {
        return update(kind === "plus" ? "+" : "-", target);
      }
      if (kind === "undo" && d.undo) return update("undo", d.undo.target);
      panel("Taste and preferences", [
        "Revision " + d.revision + " · " + d.votes.length + " votes",
        ret,
        "This never grants acquisition or paid inference.",
      ], [
        d.undo && b("Undo last vote", () => update("undo", d.undo.target)),
        ...d.votes.map((v) =>
          b(
            v.vote + "   " + v.target,
            () =>
              facts("Taste evidence", v, [
                b("Open title", () => details(v.target)),
                b("Forget this vote", () => update("forget", v.target)),
              ]),
          )
        ),
        b(
          "Preferred genres",
          () =>
            form(
              "Preferences",
              ["Comma-separated. Clear to remove. Only briefs with taste enabled use these."],
              "Genres",
              (value) => {
                const preferences = split(value);
                if (preferences.length > 12 || preferences.some((v) => v.length > 60)) {
                  throw Error();
                }
                review("Update taste", "taste.change", {
                  revision: d.revision,
                  action: "preferences",
                  preferences,
                }, ["Use in future suggestion editions", ...preferences, ret]);
              },
              d.preferences.join(", "),
            ),
        ),
        (d.votes.length || d.preferences.length) && b("Clear taste", () => update("clear")),
        b("Briefs", () => list()),
      ]);
    });
  }
  return { list, edit, briefPage, taste, pick, reconcile };
}
