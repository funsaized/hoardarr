import { jacket } from "./artwork.js";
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
  fulfilled: "Delivery recorded",
  blocked: "Needs attention",
  unavailable: "Unavailable",
};

export function briefShelf({
  el,
  technical,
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
  signal,
  region,
  state,
  navigate,
}) {
  let items, detail, pending, working = false, editing = false, notice = "", failure = "";
  let lastRead = 0, readSelection, displayedSelection, draftId;
  let statusReading, readSignal, again = false;
  let more = false, formId = 0, editId;
  const pageNumber = (value) =>
    Number.isSafeInteger(+value) && +value >= 0 && +value <= 10000000 ? +value : 0;
  const filters = () => {
    const s = state();
    return {
      section: ["picks", "saved", "requested", "feedback"].includes(s.collection)
        ? s.collection
        : "picks",
      offset: pageNumber(s.picks),
      historyOffset: pageNumber(s.editions),
      run: /^[a-f0-9]{64}$/.test(s.run) ? s.run : undefined,
    };
  };
  const identity = () => JSON.stringify([selected(), filters(), state().briefsOffset]);
  let proposed, preview;
  const example = () => ({
    text: "Every Friday suggest three mysteries under 100 minutes available at home in my region.",
    cadence: "friday",
    genres: ["Mystery"],
    maxMinutes: 99,
    limit: 3,
    region: region?.() || "US",
  });
  const nextTime = (at, zone) =>
    at
      ? new Intl.DateTimeFormat(undefined, {
        timeZone: zone,
        dateStyle: "full",
        timeStyle: "short",
      }).format(new Date(at)) + " · " + zone
      : "Once on the next brief run";

  function read(force = false, afterWrite = false, starting = false) {
    if ((!starting && !online()) || (working && !afterWrite)) return;
    const current = identity();
    const route = signal?.();
    if (pending && current === readSelection && route === readSignal) {
      if (force) again = true;
      return pending;
    }
    if (!force && current === displayedSelection && !failure && Date.now() - lastRead < 15000) {
      return;
    }
    readSelection = current;
    readSignal = route;
    again = false;
    const valid = () => current === identity() && !route?.aborted && route === readSignal;
    const id = selected();
    const get = (id) => call("briefs.get", { id, ...filters() }, route);
    const job = (async () => {
      try {
        const [listed, chosen] = await Promise.all([
          call("briefs.list", {
            offset: pageNumber(state().briefsOffset),
            limit: 13,
          }, route),
          id ? get(id) : null,
        ]);
        if (!valid()) return;
        const fresh = id ? chosen : listed.length ? await get(listed[0].id) : null;
        if (!valid()) return;
        more = listed.length > 12;
        items = listed.slice(0, 12);
        detail = fresh;
        displayedSelection = current;
        failure = "";
      } catch {
        if (valid()) {
          failure = current === displayedSelection && detail
            ? "Briefs are temporarily unavailable. Your last shortlist is still here."
            : "Unable to read these briefs. Retry when the library is available.";
        }
      } finally {
        if (pending === job) pending = null;
        if (valid()) {
          lastRead = Date.now();
          if (online()) render();
          if (again) void read(true);
        }
      }
    })();
    pending = job;
    return pending;
  }

  async function act(operation, input, result) {
    if (working) return;
    working = true;
    notice = "Saving…";
    render();
    try {
      const saved = await call(operation, input);
      if (input.key) sessionStorage.removeItem(operation + "/" + input.id + "/" + input.revision);
      if (saved.shared) result = "This film already has a request. You can track it here.";
      notice = result;
      editing = false;
      draftId = proposed = preview = undefined;
      if (operation === "briefs.save" && input.revision === 0) select(input.id);
      await pending;
      await read(true, true);
    } catch (e) {
      notice = e.message;
      if (e.code === 409) await read(true, true);
    } finally {
      working = false;
      render();
    }
  }

  function button(label, action, attrs = {}) {
    const node = el("button", { type: "button", disabled: working, ...attrs }, label);
    node.onclick = action;
    return node;
  }
  function refine(pick, verb) {
    const settings = structuredClone(detail.brief.settings);
    const field = verb === "pass" ? "exclude" : "preferences";
    // Owner sees, can edit and must save the proposed change before it has effect.
    settings[field] = [...new Set([...settings[field], ...pick.genres])].slice(0, 12);
    proposed = { settings };
    editId = detail.brief.id;
    editing = "edit";
    preview = undefined;
    formId++;
    render();
    const form = document.querySelector(".brief-form");
    form.querySelector("details").open = true;
    form.elements[field].focus();
  }
  function form(brief) {
    const settings = proposed?.settings ?? brief?.settings ?? {};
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
      { class: "brief-form", "data-key": "brief-form-" + (brief?.id ?? "new") + "-" + formId },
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
          value: settings.region || region?.() || "US",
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
        "p",
        {},
        "Use the fields for hard limits. The original words guide source search. Storefront runtimes round up to whole minutes. The maximum is inclusive. Under 100 uses 99, so a 99 minute 30 second film may be excluded. Prefer and Exclude match reported genres.",
      ),
      el("div", { id: "interpretation", role: "status" }),
      el(
        "div",
        { class: "item-actions" },
        el("button", { type: "submit", class: "primary" }, "Preview brief"),
        button("Cancel", () => {
          const back = editing === "edit" ? "edit-brief" : "new-brief";
          editing = false;
          draftId = undefined;
          proposed = preview = undefined;
          render();
          document.querySelector('[data-key="' + back + '"]')?.focus();
        }),
      ),
    );
    node.oninput = (event) => {
      preview = undefined;
      event.currentTarget.querySelector("#interpretation").replaceChildren();
      event.currentTarget.querySelector("button[type=submit]").textContent = "Preview brief";
      if (!["cadence", "timezone"].includes(event.target.name)) return;
      const { cadence, timezone } = event.currentTarget.elements;
      event.currentTarget.querySelector("#brief-schedule").textContent = schedule(
        cadence.value,
        timezone.value.trim(),
      );
    };
    node.onsubmit = async (event) => {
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
      const key = JSON.stringify(payload);
      const form = event.currentTarget,
        output = form.querySelector("#interpretation"),
        save = form.querySelector("button[type=submit]");
      if (save.disabled || working) return;
      save.disabled = true;
      const locked = preview === key
        ? Array.from(form.elements).filter((field) => !field.disabled)
        : [];
      for (const field of locked) field.disabled = true;
      try {
        if (preview === key) {
          if (proposed?.apply) {
            await proposed.apply(payload.settings);
            proposed = undefined;
            editing = false;
            render();
          } else await act("briefs.save", payload, "Brief saved.");
          preview = undefined;
          return;
        }
        const before = JSON.stringify([...fields]);
        const { next, settings: j, warning, impact } = await call(
          "briefs.preview",
          brief ? payload : payload.settings,
        );
        if (!form.isConnected || before !== JSON.stringify([...new FormData(form)])) return;
        if (warning) {
          output.textContent = warning;
          return;
        }
        const effect = j.acquisition === "automatic"
          ? "Eligible picks create requests under this revision. Pausing or editing revokes future authority. Accepted work stays."
          : "Suggestions only. No downloads.";
        output.replaceChildren(
          el("strong", {}, nextTime(next, j.timezone)),
          el(
            "p",
            {},
            [
              j.region,
              j.language,
              j.genres.join(", "),
              j.maxMinutes && "≤ " + j.maxMinutes + " min",
              "Up to " + j.limit + " new picks",
              "Prefer " + (j.preferences.join(", ") || "any"),
              "Exclude " + (j.exclude.join(", ") || "none"),
            ].filter(Boolean).join(" · "),
          ),
          el(
            "p",
            {},
            effect + " " + (brief
              ? "Edits apply to future runs."
              : next
              ? Date.parse(next) <= Date.now()
                ? "Eligible on saving today."
                : "Eligible at this time."
              : "Saving queues one occurrence.") +
              " Preview starts no work.",
          ),
          ...(impact
            ? [
              el(
                "p",
                {},
                impact.eligible + " of " + impact.published +
                  " previous picks could be new suggestions with these rules. " + impact.unknown +
                  " lack evidence or miss a requirement. Results can change on the next run.",
              ),
            ]
            : []),
        );
        preview = key;
        save.textContent = "Save brief";
      } catch (e) {
        output.textContent = e.message;
      } finally {
        for (const field of locked) field.disabled = false;
        save.disabled = false;
        if (output.textContent && form.isConnected && !form.closest("[hidden]")) {
          output.scrollIntoView({ block: "start" });
        }
      }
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
    const current = pick.current;
    const demand = decision?.requestId || current?.request;
    const subject = current?.conflict
      ? null
      : current?.subject || decision?.subject || pick.subject;
    const title = subject && titleFor(subject);
    const disk = current?.held === true;
    const available = !!current && !disk && !demand && !current?.conflict && !current?.missing &&
      !current?.removed && !current?.unconfirmed;
    return el(
      "article",
      { class: "brief-pick", "data-key": "pick-" + pick.id },
      jacket(el, current?.artwork ? current : title, "brief-jacket") ||
        el("div", { class: "brief-jacket", "aria-hidden": "true" }, String(pick.year)),
      el(
        "div",
        {},
        el("h3", {}, pick.title + " (" + pick.year + ")"),
        el(
          "small",
          {},
          pick.eligible
            ? pick.local ? "Local at publication" : "Eligible at publication"
            : "Needs evidence or a change of criteria",
        ),
        el(
          "p",
          {},
          [
            disk
              ? "On disk"
              : current?.conflict
              ? "Identity conflict. Check the sources before requesting."
              : current?.reported
              ? "Wrong release reported. Open the title to review the copy."
              : current?.unconfirmed
              ? "File status unconfirmed. Check storage and the receipt."
              : current?.missing
              ? "Previous file unavailable"
              : current?.removed
              ? "Removed locally"
              : demand
              ? "Already requested"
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
          decision &&
            el(
              "p",
              {},
              (decision.actor === "automation"
                ? "Automatic request"
                : decision.actor === "board"
                ? "Board decision"
                : decision.actor === "operator"
                ? "Operator decision"
                : "Recorded decision") +
                " · " + decision.decision + " · " + format(decision.changedAt),
            ),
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
                source.url
                  ? el(
                    "a",
                    { href: source.url, target: "_blank", rel: "noopener noreferrer" },
                    new URL(source.url).hostname,
                  )
                  : "Source link withheld",
                " · " + source.claims.map((claim) => claim.replace("-", " ")).join(", ") +
                  " · " + format(source.retrievedAt),
              )
            ),
          ),
          decision && technical(decision, "Decision evidence"),
        ),
        el(
          "div",
          { class: "item-actions" },
          subject
            ? button(disk ? "View file" : "View title", () => openTitle(subject, disk))
            : null,
          !disk && demand
            ? button("Track request", () => track(run.brief.id, demand), {
              class: "primary",
              "data-key": "track-" + pick.id,
              "data-request": demand,
              "aria-pressed": String(tracked() === demand),
            })
            : null,
          disk && decision?.decision !== "useful" ? action("Mark useful", "useful") : null,
          available && pick.eligible && decision?.decision !== "pass" ? action("Get", "get") : null,
          !disk && !demand && decision?.decision !== "save" &&
            decision?.decision !== "pass"
            ? action("Save", "save")
            : null,
          !disk && !demand && decision?.decision !== "pass" ? action("Pass", "pass") : null,
          decision && ["pass", "useful"].includes(decision.decision) && pick.genres.length
            ? button(
              decision.decision === "pass" ? "Review genre exclusions" : "Review genre preferences",
              () => refine(pick, decision.decision),
            )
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
    const pick = picks.get(decision?.pick)?.[0] ||
      [...picks.values()].find(([p]) => p.current?.request === id)?.[0];
    if (!decision && !pick) return null;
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
    const subject = decision?.subject || status?.items?.[0]?.key || pick?.current?.subject ||
      pick?.subject;
    const title = subject && titleFor(subject);
    // A fulfilled request remains part of the history after a removal or volume failure.
    const reported = pick?.current?.reported || status?.items?.[0]?.state === "awaiting-archive";
    const onDisk = !reported && pick?.current?.held && pick.current.subject === subject;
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
        reported
          ? "Replacement awaits review of the reported copy."
          : onDisk
          ? "Verified file on disk"
          : status
          ? requestStates[status.status] || "Request accepted"
          : reading.error
          ? "Request accepted. Progress is temporarily unavailable."
          : "Reading request progress…",
      ),
      reading.error && status ? el("p", {}, "Showing the last request reading.") : null,
      !onDisk && status?.error ? el("p", {}, status.error) : null,
      !onDisk && status?.status !== "fulfilled" && status?.items?.[0]?.nextSearchAt
        ? el("p", {}, "Next search " + format(status.items[0].nextSearchAt))
        : null,
      reported && subject
        ? button("Review reported copy", () => openTitle(subject, false), { class: "primary" })
        : onDisk
        ? button("View file", () => openTitle(subject, true), { class: "primary" })
        : null,
    );
  }

  function render() {
    const current = identity();
    const shown = displayedSelection === current ? detail : null;
    const brief = shown?.brief, latest = shown?.runs[0];
    const opts = filters(), offset = pageNumber(state().briefsOffset);
    const decisions = new Map(shown?.decisions.map((item) => [item.pick, item]));
    const picks = new Map();
    for (const r of shown?.runs ?? []) for (const pick of r.picks) picks.set(pick.id, [pick, r]);
    const occurrence = (r) =>
      r.occurrence.startsWith("manual-")
        ? "Manual"
        : r.occurrence === "first"
        ? "One time"
        : "Scheduled";
    const nav = (values) => navigate({ brief: brief.id, request: null, ...values });
    const page = shown?.page;
    const collections = {
      picks: "Picks",
      saved: "Saved",
      requested: "Requested",
      feedback: "Feedback",
    };
    const chosen = shown?.runs.find((r) => r.id === shown.selected);
    const start = (value) => {
      formId++;
      proposed = undefined;
      preview = undefined;
      editId = brief?.id;
      editing = value;
      render();
      document.querySelector(".brief-form textarea")?.focus();
    };
    const sample = () =>
      el(
        "section",
        { class: "example" },
        el("h2", {}, example().text),
        el(
          "p",
          {},
          "Up to three suggestions with dated sources, local matches and missing facts. Friday at 10 am in your time zone. No automatic requests.",
        ),
        button("Edit example", () => {
          formId++;
          proposed = { settings: example() };
          editing = "new";
          preview = undefined;
          render();
          document.querySelector(".brief-form textarea")?.focus();
        }, { class: "primary" }),
      );
    const choose = () =>
      el(
        "nav",
        { class: "item-actions", "aria-label": "Briefs" },
        offset > 0 && button("Previous briefs", () =>
          navigate({
            briefsOffset: Math.max(0, offset - 12),
            brief: null,
            picks: null,
            run: null,
          })),
        more && button("More briefs", () =>
          navigate({ briefsOffset: offset + 12, brief: null, picks: null, run: null })),
        items?.map((item) =>
          button(item.settings.text.slice(0, 70), () => {
            editing = false;
            notice = "";
            const chooser = document.querySelector('[data-key="choose-brief"]');
            if (chooser) {
              chooser.open = false;
            }
            select(item.id);
            void read(true);
          }, { "aria-pressed": String(brief?.id === item.id), "data-key": "brief-" + item.id })
        ),
      );
    const populated = items?.length || offset || brief;
    if (editing === "edit" && shown && editId !== brief?.id) {
      editing = false;
      proposed = preview = undefined;
    }
    draw(
      "brief-panel",
      el(
        "div",
        { class: "heading" },
        el("h1", {}, "Discover"),
        button("New brief", () => start("new"), { "data-key": "new-brief" }),
      ),
      el("p", { role: "status", "data-key": "brief-status" }, failure || notice),
      failure && button("Retry", () => read(true)),
      editing === "new" ? form() : null,
      !editing && !populated && displayedSelection === current && sample(),
      !editing && populated &&
        el(
          "div",
          { class: "brief-tools", "data-key": "brief-tools" },
          el("details", { "data-key": "choose-brief" }, el("summary", {}, "Your briefs"), choose()),
          el(
            "details",
            { "data-key": "brief-example" },
            el("summary", {}, "Friday example"),
            sample(),
          ),
        ),
      !editing && displayedSelection !== current && !failure &&
        el("p", { class: "empty" }, "Reading briefs…"),
      brief && editing !== "new"
        ? el(
          "section",
          { class: "brief-detail", "data-key": "brief-detail-" + brief.id },
          brief.settings.text.length > 180
            ? el(
              "details",
              { "data-key": "brief-instruction" },
              el("summary", {}, "Full instructions"),
              el("p", {}, brief.settings.text),
            )
            : null,
          el(
            "h2",
            {},
            brief.settings.text.length > 180
              ? Array.from(brief.settings.text).slice(0, 177).join("") + "…"
              : brief.settings.text,
          ),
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
            button("Ask about this", () => terminal(brief.id), { "data-key": "brief-terminal" }),
            ...[
              [brief.paused ? "Resume" : "Pause", brief.paused ? "resume" : "pause"],
              ...(!brief.paused ? [["Run now", "run"]] : []),
            ].map(([label, verb]) => {
              return button(label, () => {
                const command = "briefs." + verb + "/" + brief.id + "/" + brief.revision;
                const key = sessionStorage.getItem(command) ?? crypto.randomUUID();
                sessionStorage.setItem(command, key);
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
          !brief.paused && shown.next &&
            el("p", {}, "Next eligible · " + nextTime(shown.next, brief.settings.timezone)),
          latest &&
            el(
              "p",
              {},
              occurrence(latest) + " · " + latest.state + " · " + format(latest.createdAt),
            ),
          technical({
            brief: brief.id,
            revision: brief.revision,
            changedAt: brief.changedAt,
            changedBy: brief.actor,
            acquisition: brief.settings.acquisition,
            command: brief.command,
            run: chosen &&
              {
                id: chosen.id,
                occurrence: chosen.occurrence,
                queuedBy: chosen.queuedBy,
                queuedAt: chosen.createdAt,
                deadline: chosen.deadline,
                finishedAt: chosen.finishedAt,
                instructionRevision: chosen.brief.revision,
                authorizedBy: chosen.brief.actor,
                acquisition: chosen.brief.settings.acquisition,
                state: chosen.state,
              },
          }, "Instruction and run evidence"),
          shown.runCount > 1 &&
            el(
              "details",
              { "data-key": "runs" },
              el("summary", {}, "All runs · " + shown.runCount),
              shown.history.map((r) =>
                el(
                  "p",
                  {},
                  occurrence(r) + " · " + format(r.createdAt) + " · " + r.state + " · " + r.picks +
                    " picks · revision " + r.revision,
                  button("Review run", () => nav({ collection: null, picks: null, run: r.id }), {
                    "data-key": r.id,
                  }),
                )
              ),
              opts.historyOffset > 0 &&
                button("Newer runs", () => nav({ editions: Math.max(0, opts.historyOffset - 12) })),
              opts.historyOffset + 12 < shown.runCount &&
                button("Older runs", () => nav({ editions: opts.historyOffset + 12 })),
            ),
          editing === "edit" ? form(brief) : null,
          requestPanel(brief, picks, decisions),
          latest?.state === "queued"
            ? el("p", {}, "Research queued · " + format(latest.createdAt))
            : null,
          latest?.note ? el("p", {}, latest.note) : null,
          page &&
            el(
              "nav",
              { "aria-label": "Brief collections" },
              Object.entries(collections).map(([key, label]) =>
                button(
                  label + " · " + page.counts[key],
                  () => nav({ collection: key, run: null, picks: null }),
                  { "aria-pressed": String(opts.section === key), "data-key": "collection-" + key },
                )
              ),
            ),
          page &&
            el(
              "section",
              { class: "brief-shortlist", "data-key": "shortlist" },
              el(
                "h4",
                {},
                collections[opts.section] + (opts.section === "picks" && chosen
                  ? " · " + occurrence(chosen) + " · " + format(chosen.createdAt)
                  : ""),
              ),
              opts.run && chosen?.note && el("p", {}, chosen.note),
              ...[...picks.values()].map(([pick, run]) => card(pick, run, decisions.get(pick.id))),
              !picks.size && (opts.section !== "picks" || chosen?.state === "complete") &&
                el(
                  "p",
                  {},
                  opts.section === "picks"
                    ? "No picks to review. Check the criteria or run again."
                    : "Nothing here yet.",
                ),
            ),
          page &&
            el(
              "div",
              { class: "item-actions" },
              page.offset > 0 && button("Previous picks", () =>
                nav({ picks: Math.max(0, page.offset - page.limit) })),
              page.offset + page.limit < page.total && button("More picks", () =>
                nav({ picks: page.offset + page.limit })),
            ),
        )
        : null,
    );
  }
  return {
    render,
    read,
    propose(settings, apply) {
      formId++;
      proposed = { settings, apply };
      editing = "new";
      preview = draftId = undefined;
      render();
      document.querySelector(".brief-form textarea")?.focus();
    },
  };
}
