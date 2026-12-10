import { jacket } from "./night-shift.js";
const format = (date) =>
  new Date(date).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
const tags = (text) => text.split(",").map((value) => value.trim()).filter(Boolean);
const requestStates = {
  queued: "Queued",
  "waiting-for-metadata": "Waiting for title metadata",
  active: "Acquisition in progress",
  partial: "Partially delivered",
  fulfilled: "Delivered",
  blocked: "Needs attention",
  unavailable: "Unavailable",
};

export function briefShelf({
  el,
  draw,
  call,
  openTitle,
  selected,
  select,
  tracked,
  track,
  titleFor,
  terminal,
  online,
}) {
  let items, detail, pending, working = false, editing = false, notice = "", failure = "";
  let lastRead = 0, readSelection, draftId;
  let statusReading;
  const commandKeys = new Map();

  async function read(force = false) {
    if (!online()) return;
    const current = selected();
    if (pending) return current === readSelection ? pending : pending.then(() => read(force));
    if (!force && current === readSelection && Date.now() - lastRead < 15000) return;
    readSelection = current;
    pending = (async () => {
      try {
        const listed = await call("briefs.list");
        const next = listed.some((item) => item.id === current) ? current : listed[0]?.id;
        const fresh = next ? await call("briefs.get", { id: next }) : null;
        if (current !== selected()) return;
        items = listed;
        detail = fresh;
        failure = "";
      } catch {
        failure = "Briefs are temporarily unavailable. Your last shortlist is still here.";
      } finally {
        pending = null;
        lastRead = Date.now();
        render();
      }
    })();
    return pending;
  }

  async function act(operation, input, result) {
    if (working) return;
    working = true;
    notice = "";
    try {
      await call(operation, input);
      if (input.key) commandKeys.delete(operation + "/" + input.id + "/" + input.revision);
      notice = result;
      editing = false;
      draftId = undefined;
      if (operation === "briefs.save" && input.revision === 0) select(input.id);
      await pending;
      await read(true);
    } catch {
      notice = "Could not confirm the change. Retry the same action or refresh your brief.";
    } finally {
      working = false;
      render();
    }
  }

  function button(label, action, attrs = {}) {
    const node = el("button", { type: "button", ...attrs }, label);
    node.onclick = action;
    return node;
  }
  function form(brief) {
    const settings = brief?.settings ?? {};
    const timezone = settings.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const field = (label, name, attrs) =>
      el("label", {}, label, el("input", { name, value: settings[name], ...attrs }));
    const choices = (name, options, initial) =>
      el(
        "select",
        { name },
        options.map(([value, label]) =>
          el("option", { value, selected: (settings[name] ?? initial) === value }, label)
        ),
      );
    const schedule = (cadence, zone) =>
      cadence === "friday" ? "Every Friday at 10:00 a.m. · " + zone : "Runs once after saving.";
    const node = el(
      "form",
      { class: "brief-form", "data-key": "brief-form-" + (brief?.id ?? "new") },
      el(
        "label",
        {},
        "What should the brief find?",
        el(
          "textarea",
          { name: "text", required: true, maxlength: 4000, rows: 3 },
          settings.text ?? "",
        ),
      ),
      el(
        "div",
        { class: "brief-fields" },
        el(
          "label",
          {},
          "When",
          choices("cadence", [["once", "Once"], ["friday", "Fridays"]], "once"),
        ),
        field("Time zone", "timezone", {
          required: true,
          value: timezone,
        }),
        field("Home region", "region", {
          required: true,
          pattern: "[A-Za-z]{2}",
          value: settings.region || "US",
        }),
        el(
          "label",
          {},
          "Acquisition",
          choices("acquisition", [
            ["suggestions", "Suggest for review"],
            ["automatic", "Request eligible picks automatically"],
          ], "suggestions"),
        ),
      ),
      el("p", { id: "brief-schedule", role: "status" }, schedule(settings.cadence, timezone)),
      el(
        "details",
        { "data-key": "brief-criteria" },
        el("summary", {}, "More criteria"),
        el(
          "div",
          { class: "brief-fields" },
          field("Original language", "language", { maxlength: 60 }),
          field("Maximum minutes", "maxMinutes", { type: "number", min: 1, max: 600 }),
          field("Genres", "genres", { value: settings.genres?.join(", ") }),
          field("Prefer", "preferences", { value: settings.preferences?.join(", ") }),
          field("Exclude", "exclude", { value: settings.exclude?.join(", ") }),
          field("New picks per run", "limit", {
            type: "number",
            min: 1,
            max: 12,
            required: true,
            value: settings.limit || 3,
          }),
        ),
      ),
      el(
        "div",
        { class: "item-actions" },
        el("button", { type: "submit", class: "primary" }, "Save brief"),
        button("Cancel", () => {
          editing = false;
          draftId = undefined;
          render();
        }),
      ),
    );
    node.addEventListener("input", (event) => {
      if (!["cadence", "timezone"].includes(event.target.name)) return;
      const { cadence, timezone } = event.currentTarget.elements;
      event.currentTarget.querySelector("#brief-schedule").textContent = schedule(
        cadence.value,
        timezone.value.trim(),
      );
    });
    node.onsubmit = (event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const get = (name) => String(fields.get(name) ?? "").trim();
      const payload = {
        id: brief?.id ?? (draftId ||= crypto.randomUUID()),
        revision: brief?.revision ?? 0,
        settings: {
          text: get("text"),
          cadence: get("cadence"),
          timezone: get("timezone"),
          region: get("region").toUpperCase(),
          language: get("language") || undefined,
          maxMinutes: Number(get("maxMinutes")) || undefined,
          genres: tags(get("genres")),
          preferences: tags(get("preferences")),
          exclude: tags(get("exclude")),
          limit: Number(get("limit")),
          acquisition: get("acquisition"),
        },
      };
      void act("briefs.save", payload, "Brief saved.");
    };
    return node;
  }
  function card(pick, run, decision) {
    const action = (label, verb) =>
      button(label, () => {
        void act(
          "briefs.decide",
          {
            run: run.id,
            pick: pick.id,
            decision: verb,
            revision: decision?.revision ?? 0,
          },
          {
            get: "Request accepted.",
            save: "Saved to your collection.",
            pass: "Pick passed.",
            undo: "Decision undone.",
            useful: "Local match marked useful.",
          }[verb],
        );
      }, { "data-key": verb + "-" + pick.id, class: verb === "get" ? "primary" : "small" });
    const subject = decision?.subject || pick.subject;
    const title = subject && titleFor(subject);
    const disk = title ? title.delivered && !title.archived : pick.local;
    return el(
      "article",
      { class: "brief-pick", "data-key": "pick-" + pick.id },
      jacket(el, title, "brief-jacket") ||
        el("div", { class: "brief-jacket", "aria-hidden": "true" }, String(pick.year)),
      el(
        "div",
        {},
        el("h3", {}, pick.title + " (" + pick.year + ")"),
        el(
          "p",
          {},
          [
            disk
              ? "On disk"
              : decision?.requestId
              ? "Request accepted"
              : decision?.decision === "save"
              ? "Saved"
              : decision?.decision === "pass"
              ? "Passed"
              : "",
            ...pick.matched.filter((fact) => disk || fact !== "Verified file"),
          ].filter(Boolean).join(" · "),
        ),
        el(
          "details",
          { "data-key": "evidence-" + pick.id },
          el("summary", {}, "Why this?"),
          pick.unknowns.length
            ? el("ul", {}, pick.unknowns.map((fact) => el("li", {}, fact)))
            : null,
          el(
            "ul",
            {},
            pick.evidence.map((source) =>
              el(
                "li",
                {},
                el(
                  "a",
                  { href: source.url, target: "_blank", rel: "noopener noreferrer" },
                  new URL(source.url).hostname,
                ),
                " · " + source.claims.map((claim) => claim.replace("-", " ")).join(", ") +
                  " · " + format(source.retrievedAt),
              )
            ),
          ),
        ),
        el(
          "div",
          { class: "item-actions" },
          subject && title
            ? button(disk ? "View file" : "View title", () => openTitle(subject, disk))
            : null,
          !disk && decision?.requestId
            ? button("Track request", () => track(run.brief.id, decision.requestId), {
              class: "primary",
              "data-key": "track-" + pick.id,
              "data-request": decision.requestId,
              "aria-pressed": String(tracked() === decision.requestId),
            })
            : null,
          disk && decision?.decision !== "useful" ? action("Mark useful", "useful") : null,
          !disk && !decision?.requestId && pick.eligible && decision?.decision !== "pass"
            ? action("Get", "get")
            : null,
          !disk && !decision?.requestId && decision?.decision !== "save" &&
            decision?.decision !== "pass"
            ? action("Save", "save")
            : null,
          !disk && !decision?.requestId && decision?.decision !== "pass"
            ? action("Pass", "pass")
            : null,
          decision && ["pass", "save", "useful"].includes(decision.decision)
            ? action("Undo", "undo")
            : null,
        ),
      ),
    );
  }

  function requestPanel(brief, picks, decisions) {
    const id = tracked();
    if (!id) return null;
    const decision = [...decisions.values()].find((entry) => entry.requestId === id);
    if (!decision) return null;
    const pick = picks.get(decision.pick)?.[0];
    if (statusReading?.id !== id) statusReading = { id };
    const reading = statusReading;
    if (online() && !reading.pending && Date.now() - (reading.checked ?? 0) >= 15000) {
      reading.pending = true;
      void call("requests.get", { id }).then((response) => {
        reading.status = response?.requests?.find((request) => request.id === id);
        reading.error = !reading.status;
      }).catch(() => {
        reading.error = true;
      }).finally(() => {
        reading.pending = false;
        reading.checked = Date.now();
        if (tracked() === id) render();
      });
    }
    const status = reading.status;
    const subject = decision.subject || status?.items?.[0]?.key || pick?.subject;
    const title = subject && titleFor(subject);
    const onDisk = title?.delivered && !title.archived;
    return el(
      "section",
      {
        class: "brief-request",
        "data-key": "request-" + id,
        "aria-labelledby": "brief-request-heading",
      },
      el(
        "div",
        { class: "shelf-heading" },
        el(
          "h4",
          { id: "brief-request-heading", tabindex: -1 },
          "Request for " + (pick?.title || title?.title || status?.media?.title || "this pick"),
        ),
        button("Close request", () => track(brief.id, null), {
          class: "small",
          "data-key": "close-request",
        }),
      ),
      el(
        "p",
        { role: "status" },
        onDisk
          ? "Verified file on disk"
          : status
          ? requestStates[status.status] || "Request accepted"
          : reading.error
          ? "Request accepted. Progress is temporarily unavailable."
          : "Reading request progress…",
      ),
      reading.error && status ? el("p", {}, "Showing the last request reading.") : null,
      !onDisk && status?.error ? el("p", {}, status.error) : null,
      !onDisk && status?.items?.[0]?.nextSearchAt
        ? el("p", {}, "Next search " + format(status.items[0].nextSearchAt))
        : null,
      onDisk ? button("View file", () => openTitle(subject, true), { class: "primary" }) : null,
    );
  }

  function render() {
    const current = selected();
    const shown = current && items?.some((item) => item.id === current) &&
        detail?.brief.id !== current
      ? null
      : detail;
    const brief = shown?.brief, latest = shown?.runs[0];
    const shortlist = shown?.runs.find((run) =>
      run.state === "complete" && (run.picks.length || !run.note)
    );
    const decisions = new Map(shown?.decisions.map((item) => [item.pick, item]));
    const picks = new Map(), inShortlist = new Set(shortlist?.picks.map((pick) => pick.id));
    for (const run of shown?.runs || []) {
      for (const pick of run.picks) {
        if (!picks.has(pick.id)) picks.set(pick.id, [pick, run]);
      }
    }
    const earlier = [...picks.values()].filter(([pick]) => !inShortlist.has(pick.id));
    const saved = earlier.filter(([pick]) => {
      const decision = decisions.get(pick.id);
      return decision?.decision === "save" && !decision.requestId;
    });
    const requested = earlier.filter(([pick]) => decisions.get(pick.id)?.requestId);
    const pickCards = (entries) =>
      entries.map(([pick, run]) => card(pick, run, decisions.get(pick.id)));
    const start = (value) => {
      editing = value;
      render();
      document.querySelector(".brief-form textarea")?.focus();
    };
    draw(
      "brief-panel",
      el(
        "div",
        { class: "shelf-heading" },
        el("h2", {}, "Discovery briefs"),
        button("New brief", () => start("new"), { class: "small" }),
      ),
      el("p", { role: "status", "data-key": "brief-status" }, notice || failure),
      editing === "new" ? form() : null,
      items?.length
        ? el(
          "nav",
          { class: "item-actions", "aria-label": "Briefs" },
          items.map((item) =>
            button(item.settings.text.slice(0, 70), () => {
              editing = false;
              select(item.id);
              void read(true);
            }, { "aria-pressed": String(brief?.id === item.id), "data-key": "brief-" + item.id })
          ),
        )
        : null,
      brief
        ? el(
          "section",
          { class: "brief-detail", "data-key": "brief-detail-" + brief.id },
          el("h3", {}, brief.settings.text),
          el(
            "p",
            {},
            [
              brief.paused
                ? "Paused"
                : brief.settings.cadence === "friday"
                ? "Fridays at 10:00"
                : "One time",
              brief.settings.cadence === "friday" ? brief.settings.timezone : "",
              brief.settings.region,
              brief.settings.acquisition === "automatic" ? "Automatic requests" : "Suggestions",
            ].filter(Boolean).join(" · "),
          ),
          el(
            "div",
            { class: "item-actions" },
            button("Edit", () => start("edit"), { "data-key": "edit-brief" }),
            button("Ask terminal", () => terminal(brief.id), { "data-key": "brief-terminal" }),
            ...[
              [brief.paused ? "Resume" : "Pause", brief.paused ? "resume" : "pause"],
              ...(!brief.paused ? [["Run now", "run"]] : []),
            ].map(([label, verb]) => {
              return button(label, () => {
                const command = "briefs." + verb + "/" + brief.id + "/" + brief.revision;
                const key = commandKeys.get(command) ?? crypto.randomUUID();
                commandKeys.set(command, key);
                void act(
                  "briefs." + verb,
                  { id: brief.id, revision: brief.revision, key },
                  {
                    run: "Research queued.",
                    pause: "Brief paused.",
                    resume: "Brief resumed.",
                  }[verb],
                );
              }, { "data-key": verb + "-brief" });
            }),
          ),
          editing === "edit" ? form(brief) : null,
          requestPanel(brief, picks, decisions),
          latest?.state === "queued"
            ? el("p", {}, "Research queued · " + format(latest.createdAt))
            : null,
          latest?.note ? el("p", {}, latest.note) : null,
          shortlist
            ? el(
              "div",
              { class: "brief-shortlist", "data-key": "shortlist" },
              el("h4", {}, "Picks · " + format(shortlist.finishedAt)),
              shortlist.picks.length
                ? shortlist.picks.filter((pick) => {
                  const decision = decisions.get(pick.id);
                  return decision?.decision !== "pass" || decision.run === shortlist.id;
                }).map((pick) => card(pick, shortlist, decisions.get(pick.id)))
                : el("p", {}, "No eligible films found. Edit a constraint or try another run."),
            )
            : null,
          saved.length
            ? el(
              "section",
              { "data-key": "saved-picks" },
              el("h4", {}, "Saved from earlier runs"),
              pickCards(saved),
            )
            : null,
          requested.length
            ? el(
              "section",
              { "data-key": "requested-picks" },
              el("h4", {}, "Requested in earlier runs"),
              pickCards(requested),
            )
            : null,
        )
        : null,
    );
  }
  return { render, read };
}
