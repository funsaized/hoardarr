// Direct controls use the same library service and receipts as the agent.
export function libraryActions({ el, tag, btn, call, updated, owner, lookup, rules }) {
  const dialog = document.getElementById("library-action"),
    body = document.getElementById("action-body");
  let generation = 0;
  dialog.addEventListener("close", () => {
    generation++;
  });
  function open(heading) {
    generation++;
    document.getElementById("action-title").textContent = heading;
    body.replaceChildren();
    if (!dialog.open) dialog.showModal();
    return generation;
  }
  function show(...nodes) {
    body.replaceChildren(...nodes.filter(Boolean));
  }
  const message = (text) => el("p", { role: "status" }, text);
  const textField = (label, name, value = "") =>
    el(
      "label",
      {},
      label,
      el("input", { name, value, required: true, maxlength: 500, autocomplete: "off" }),
    );
  function submit(label) {
    return el("button", { class: "primary", type: "submit" }, label);
  }
  function form(nodes, action) {
    const f = el("form", { class: "action-form" }, nodes);
    const output = el("output", { role: "status" });
    f.append(output);
    const track = generation;
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!owner() || f.dataset.pending) return;
      f.dataset.pending = "yes";
      const b = f.querySelector("[type=submit]");
      if (b) b.disabled = true;
      output.textContent = "Working…";
      try {
        await action(new FormData(f), track);
      } catch (error) {
        if (track === generation) {
          output.textContent = error.message || "The request could not be completed.";
        }
      } finally {
        delete f.dataset.pending;
        if (b) b.disabled = false;
      }
    });
    return f;
  }
  function success(track, text) {
    if (track === generation) show(message(text), btn("action-done", "Done", { class: "primary" }));
    updated();
  }
  // Retry an uncertain non-destructive submission with the same key and original evidence.
  // A different selection requires another explicit submission.
  async function submitIntent(op, input) {
    const { key: _key, resolutionId: _resolution, ...intent } = input;
    const fingerprint = JSON.stringify([op, intent]);
    const slot = "library.intent." +
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fingerprint)))
        .toHex();
    const request = JSON.parse(sessionStorage.getItem(slot) || "null") ?? input;
    sessionStorage.setItem(slot, JSON.stringify(request));
    try {
      const result = await call(op, request);
      sessionStorage.removeItem(slot);
      return result;
    } catch (error) {
      if ([400, 409].includes(error.code)) sessionStorage.removeItem(slot);
      throw error;
    }
  }
  function add(defaults = {}) {
    open(defaults.name ? "Request a copy" : "Add a title");
    const available = rules?.()?.scoped !== false;
    if (!available && defaults.media === "tv") {
      show(
        message(
          "Episode requests and follows need a provider with title lookup and membership expansion. You can still request a film by verified title and year.",
        ),
      );
      return;
    }
    const type = el(
      "select",
      { name: "media" },
      el("option", { value: "movie" }, "Movie"),
      el(
        "option",
        { value: "tv", disabled: !available, selected: defaults.media === "tv" },
        "TV series",
      ),
    );
    const year = el("input", {
      name: "year",
      type: "number",
      min: 1800,
      max: 2200,
      value: defaults.year,
    });
    const yearLabel = el("span", {}, "Year (optional)");
    const local = el("input", { type: "checkbox", name: "local", checked: !available });
    const localLabel = el(
      "label",
      { class: "export-check" },
      local,
      "Use a movie title and year I verified without a provider lookup",
    );
    const hint = el(
      "p",
      { class: "note" },
      "This checks the local catalog and existing requests. Confirm the exact film before requesting it. An incorrect year can select a remake.",
    );
    const syncIdentity = () => {
      const movie = type.value === "movie";
      localLabel.hidden = !movie;
      local.disabled = !movie || !available;
      year.required = movie && local.checked;
      yearLabel.textContent = year.required ? "Year" : "Year (optional)";
      hint.hidden = !year.required;
    };
    local.onchange = type.onchange = syncIdentity;
    syncIdentity();
    const lookupForm = form([
      textField("Title", "title", defaults.name),
      el("label", {}, "Media type", type),
      el("label", {}, yearLabel, year),
      localLabel,
      hint,
      submit("Find title"),
    ], async (f, track) => {
      const media = f.get("media"), query = String(f.get("title")).trim();
      const result = await call("titles.resolve", {
        mediaKind: media,
        query,
        year: Number(f.get("year")) || undefined,
        local: media === "movie" && local.checked ? true : undefined,
      });
      if (track !== generation) return;
      if (!result.candidates?.length) {
        lookupForm.querySelector("output").textContent = "No matches. Try another title.";
        return;
      }
      const choices = el(
        "select",
        { name: "candidate", "aria-label": "Matching title" },
        result.candidates.map((r, i) =>
          el(
            "option",
            { value: i },
            [
              r.title,
              r.year || "Year unknown",
              r.mediaKind,
              r.originalTitle,
              r.source || "Catalog",
              r.ownership,
            ].filter(Boolean).join(" · "),
          )
        ),
      );
      const scope = el(
        "select",
        { name: "scope" },
        ...[["episode", "One episode"], ["season", "Get aired episodes in a season"], [
          "series",
          "Get aired episodes across seasons",
        ], [
          "through-finale",
          "Through the season finale",
        ], [
          "follow",
          "Follow new episodes",
        ]].map(([value, title]) =>
          el("option", { value, selected: value === (defaults.scope || "series") }, title)
        ),
      );
      const season = el(
        "label",
        {},
        "Season",
        el("input", {
          name: "season",
          type: "number",
          min: 0,
          max: 10000,
          required: true,
          value: defaults.season ?? 1,
        }),
      );
      const episode = el(
        "label",
        {},
        "Episode",
        el("input", {
          name: "episode",
          type: "number",
          min: 1,
          max: 10000,
          required: true,
          value: defaults.episode || 1,
        }),
      );
      const finale = el(
        "label",
        {},
        "Final episode number, if known",
        el("input", { name: "finalEpisode", type: "number", min: 1, max: 10000 }),
      );
      const preview = el("p", { role: "status" });
      const setScope = () => {
        season.hidden = !["season", "episode", "through-finale"].includes(scope.value);
        episode.hidden = scope.value !== "episode";
        finale.hidden = scope.value !== "through-finale";
        preview.textContent = scope.value === "through-finale"
          ? "Request this season’s aired episodes and add later episodes through its finale. Leave the finale blank if you don’t know it."
          : scope.value === "follow"
          ? "Request aired episodes and follow new episodes in future seasons."
          : scope.value === "episode"
          ? "Only this episode. No future expansion."
          : "Freeze regular episodes aired at acceptance. Later episodes are excluded.";
        preview.textContent += " Existing work is shared. Search and submission limits apply.";
      };
      scope.addEventListener("change", setScope);
      setScope();
      for (const label of [season, episode, finale]) {
        const input = label.querySelector("input");
        const sync = () => input.disabled = label.hidden;
        sync();
        scope.addEventListener("change", sync);
      }
      const key = crypto.randomUUID();
      const selectedFacts = message("");
      const describe = () => {
        const m = result.candidates[Number(choices.value)];
        selectedFacts.textContent = [
          m.title,
          m.originalTitle && m.originalTitle !== m.title ? "Original · " + m.originalTitle : null,
          m.year,
          m.mediaKind,
          m.source,
          m.ownership,
        ].filter(Boolean).join(" · ");
      };
      choices.addEventListener("change", describe);
      describe();
      const requested = form([
        el("label", {}, "Matching title", choices),
        selectedFacts,
        media === "tv" && el("label", {}, "Request", scope),
        media === "tv" && season,
        media === "tv" && episode,
        media === "tv" && finale,
        media === "tv" ? preview : message(
          "One film. Existing work is shared. Normal capacity limits apply. Removed files require an explicit new copy request.",
        ),
        submit("Send request"),
      ], async (input, seq) => {
        const selected = result.candidates[Number(input.get("candidate"))],
          selection = { scope: media === "movie" ? "movie" : scope.value };
        if (["episode", "season", "through-finale"].includes(selection.scope)) {
          selection.season = Number(input.get("season"));
        }
        if (selection.scope === "episode") selection.episode = Number(input.get("episode"));
        if (selection.scope === "through-finale" && input.get("finalEpisode")) {
          selection.finalEpisode = Number(input.get("finalEpisode"));
        }
        const identity = selected.localId
          ? { localId: selected.localId }
          : { tmdbId: selected.tmdbId };
        const command = {
          key,
          resolutionId: result.resolutionId,
          ...identity,
          selection,
          text: "Request " + selected.title + " · " + selection.scope,
        };
        if (defaults.apply) {
          await defaults.apply({ resolutionId: command.resolutionId, ...identity, selection });
        } else await submitIntent("titles.request", command);
        success(seq, "Request accepted for " + selected.title + ".");
      });
      show(requested);
      choices.focus();
    });
    show(lookupForm);
    lookupForm.querySelector("input").focus();
  }
  async function manage(type, row, season) {
    if (!owner() || !row) return;
    const group = !!row.episodes, name = row.name || row.episodeTitle || row.title;
    const subject = row.key;
    if (type === "follow" || type === "through-finale") {
      add({
        name: row.providerName || (group ? row.name : row.show || row.title),
        media: group || row.show ? "tv" : "movie",
        scope: type,
        season: season ?? row.season,
        episode: row.episode,
      });
      return;
    }
    if (type === "set-finale") {
      open("Set the season finale");
      show(form([
        el("p", {}, name + " · Season " + row.season),
        el(
          "label",
          {},
          "Final episode number",
          el("input", {
            type: "number",
            inputmode: "numeric",
            min: 1,
            max: 10000,
            required: true,
            name: "episode",
          }),
        ),
        el(
          "p",
          {},
          "Set this number once. Keep all accepted episodes. The follow adds aired episodes up to this number under the usual limits and ends once every episode through the finale is included.",
        ),
        submit("Set finale"),
      ], async (f, seq) => {
        const episode = Number(f.get("episode"));
        const { requests: [accepted] } = await submitIntent("follows.finale", {
          id: row.id,
          revision: row.revision,
          key: crypto.randomUUID(),
          episode,
        });
        success(
          seq,
          accepted.endReason === "finale"
            ? "Every episode through the finale is included. The follow has ended."
            : "Finale set to episode " + accepted.selection.finalEpisode +
              ". Accepted work stays in the library.",
        );
      }));
      return;
    }
    if (!subject && type !== "stop-follow") return;
    const target = season != null ? { subject, season } : { subject };
    if (type === "inspect") {
      const track = open("Check local files");
      show(message("Checking the volume and this receipt’s files…"));
      try {
        const reading = await call("copies.inspect", { subject, verifiedAt: row.delivered });
        updated();
        if (track !== generation) return;
        if (reading.state === "absent" && reading.revision) {
          const key = crypto.randomUUID();
          show(
            form([
              el(
                "p",
                {},
                name +
                  " · No files from this receipt were found. Request just this copy? The media run checks again first. The prior receipt stays in history. Normal search and capacity limits apply.",
              ),
              submit("Request missing copy"),
            ], async (_, seq) => {
              await submitIntent("copies.request", {
                key,
                subject,
                absence: { verifiedAt: reading.verifiedAt, revision: reading.revision },
              });
              success(seq, "One copy requested. Check Requests for verification.");
            }),
          );
        } else {show(
            message(
              ({
                present: "All files match the receipt.",
                offline: "Volume unavailable. Reconnect storage before checking again.",
                archived: "Removed by choice. Use Get copy to restore it.",
                changed:
                  "The file or manifest changed. Reconcile the retained evidence before replacing it.",
                pending: "Wait for cleanup to finish, then check again.",
              })[reading.state] || "Unable to establish the file state. No copy requested.",
            ),
            btn("action-done", "Done"),
          );}
      } catch (e) {
        if (track === generation) show(message(e.message), btn("action-done", "Done"));
      }
      return;
    }
    if (type === "artwork") {
      open("Change artwork");
      const f = form([
        textField("JPEG URL from TVmaze or TMDB", "source"),
        textField("Artwork credit", "attribution"),
        submit("Pin artwork"),
      ], async (v, seq) => {
        await call("artwork.change", {
          subject,
          revision: row.artworkRevision ?? null,
          source: v.get("source"),
          attribution: v.get("attribution"),
        });
        success(seq, "Artwork choice saved. The next refresh will fetch the image.");
      });
      show(f);
      f.querySelector("input").focus();
      return;
    }
    if (type === "rename") {
      open("Rename " + (group ? "series" : row.show ? "episode" : "movie"));
      const previous = group ? row.name : row.show ? row.episodeTitle || "" : row.title;
      const f = form(
        [textField("Display title", "name", previous), submit("Save title")],
        async (v, seq) => {
          const next = String(v.get("name")).trim();
          await call("library.rename", { subject, name: next, previous });
          success(seq, "Display title saved as " + next + ".");
        },
      );
      show(f);
      const input = f.querySelector("input");
      input.maxLength = 200;
      input.focus();
      input.select();
      return;
    }
    if (type === "get") {
      open("Get copy");
      const key = crypto.randomUUID();
      show(
        form([
          tag("p", "", name + (season != null ? " · Season " + season : "")),
          el(
            "p",
            {},
            group
              ? "Freeze the missing catalog episodes in this selection now. Includes previously removed copies and imprecise dates. Known future airings and unrequested listings stay out. Shared work continues under normal limits."
              : "Request this copy under normal search and capacity limits. Existing work and earlier receipts stay in place.",
          ),
          submit("Request copy"),
        ], async (_, seq) => {
          const result = await submitIntent("copies.request", { ...target, key });
          success(
            seq,
            "Requested " + result.count + " " + (result.count === 1 ? "copy" : "copies") + ".",
          );
        }),
      );
      return;
    }
    if (type === "stop-follow") {
      const following = (row.follows || []).filter((request) =>
        season == null ? true : request.scope === "through-finale" && request.season === season
      );
      if (!following.length) return;
      open("Stop following");
      const choices = following.map((r) =>
        el(
          "option",
          { value: r.id },
          r.scope === "through-finale"
            ? "Season " + r.season +
              (r.finalEpisode ? " through episode " + r.finalEpisode : " through its finale")
            : "Future seasons",
        )
      );
      show(
        form([
          el("p", {}, name),
          el(
            "p",
            {},
            "Stop future expansion. Already accepted episodes, shared work and files remain.",
          ),
          el("label", {}, "Follow request", el("select", { name: "id" }, choices)),
          submit("Stop following"),
        ], async (f, seq) => {
          const follow = following.find((v) => v.id === f.get("id"));
          await call("follows.stop", { id: follow.id, revision: follow.revision });
          success(seq, "Follow ended. Existing targets and files stay in the library.");
        }),
      );
      return;
    }
    if (type !== "remove") return;
    const track = open("Remove local copies");
    show(message("Checking the files on disk…"));
    try {
      const preview = await call("copies.preview", target);
      if (track !== generation) return;
      if (!preview.files || !preview.id) {
        show(
          message(
            preview.needsReview
              ? "Some copies need review before removal."
              : "There are no local files in this selection.",
          ),
        );
        return;
      }
      const count = Array.isArray(preview.files) ? preview.files.length : preview.files;
      show(
        form([
          el("p", {}, name + (season != null ? " · Season " + season : "")),
          tag(
            "p",
            "",
            fileCount(count) + " · " + fileSize(preview.bytes),
          ),
          preview.needsReview && tag("p", "", "Some files need review and will stay on disk."),
          el(
            "ul",
            { class: "preview-list" },
            (preview.titles || []).map((t) => el("li", {}, t)),
          ),
          preview.manifest?.map((f) =>
            el(
              "details",
              {},
              el("summary", {}, f.path + " · " + f.bytes + " bytes"),
              el("code", {}, f.sha256),
            )
          ),
          exportCheck(),
          submit("Remove these files"),
        ], async (_, seq) => {
          await confirmRemoval(preview.id, seq);
        }),
      );
    } catch (error) {
      if (track === generation) show(message(error.message));
    }
  }
  function exportCheck() {
    return el(
      "label",
      { class: "export-check" },
      el("input", { type: "checkbox", required: true }),
      "I exported these files. Remove only the listed local copies. History stays. Hoardarr creates no off-site backup.",
    );
  }
  async function confirmRemoval(id, seq) {
    try {
      success(seq, removalReceipt(await call("copies.remove", { id })));
    } catch (error) {
      if (error.code !== 409) throw error;
      if (generation === seq) show(message(error.message), btn("action-done", "Close"));
      updated();
    }
  }
  function fileCount(count) {
    return count.toLocaleString() + (count === 1 ? " file" : " files");
  }
  function fileSize(bytes) {
    const exact = bytes.toLocaleString() + (bytes === 1 ? " byte" : " bytes");
    if (bytes < 1048576) return exact;
    const mib = (bytes / 1048576).toLocaleString(undefined, { maximumFractionDigits: 1 });
    return mib + " MiB (" + exact + ")";
  }
  function removalReceipt(receipt) {
    const amount = Number.isFinite(receipt.bytesRemoved)
      ? fileSize(receipt.bytesRemoved) + " removed"
      : "";
    const status = ({
      queued: "Removal queued",
      running: "Removal in progress",
      completed: "Removal completed",
      "needs-review": "Removal needs review",
      cancelled: "Removal cancelled",
    })[receipt.status] || "Removal status unavailable";
    return [status, fileCount(receipt.fileCount) + " selected", amount].filter(Boolean).join(" · ");
  }
  function savedRemoval(preview) {
    if (!owner() || !preview?.id) return;
    open("Confirm file removal");
    show(
      form([
        preview.subject &&
        tag(
          "p",
          "",
          lookup(preview.subject)?.name || lookup(preview.subject)?.title || preview.subject,
        ),
        tag(
          "p",
          "",
          (preview.titles?.length
            ? preview.titles.length + (preview.titles.length === 1 ? " movie · " : " movies · ")
            : "") +
            fileCount(preview.files) + " · " + fileSize(preview.bytes),
        ),
        preview.titles?.length && el(
          "ul",
          { class: "preview-list" },
          preview.titles.map((t) => el("li", {}, t)),
        ),
        exportCheck(),
        submit("Remove these files"),
      ], async (_, seq) => {
        await confirmRemoval(preview.id, seq);
      }),
    );
  }
  const action = (kind, title, row, extra = {}) =>
    btn("manage", title, { "data-kind": kind, "data-id": row.id, class: "small", ...extra });
  function scope(label, buttons, removal) {
    return el(
      "fieldset",
      { class: "manage-scope", "data-key": "scope-" + label },
      el("legend", {}, label),
      tag("div", "manage-items", buttons),
      removal ? tag("div", "manage-removal", removal) : null,
    );
  }
  function controls(row, season, allowed) {
    if (!owner() || !row?.key) return null;
    const group = row.key.startsWith("s-");
    const label = group ? "Series" : row.show ? "Episode" : "Movie";
    const sections = [];
    if (group && season != null) {
      const options = { "data-season": season };
      const following = row.follows?.some((r) =>
        r.scope === "through-finale" && r.season === season
      );
      if (following || allowed("fill-season") || allowed("remove-season")) {
        sections.push(scope("Season " + season, [
          following && allowed("stop-follow") &&
          action("stop-follow", "Stop following season…", row, options),
          allowed("fill-season") && action("get", "Fill season gaps", row, options),
        ], allowed("remove-season") && action("remove", "Remove season files…", row, options)));
      }
    }
    if (allowed("rename") || allowed("artwork") || allowed("remove")) {
      sections.push(scope(
        label,
        [
          allowed("artwork") && action("artwork", "Change artwork…", row),
          allowed("rename") && action("rename", "Rename " + label.toLowerCase(), row),
          group && allowed("stop-follow") && action("stop-follow", "Stop following…", row),
          group && allowed("fill-series") && action("get", "Fill series gaps", row),
        ],
        allowed("remove") &&
          action("remove", group ? "Remove series files…" : "Remove this copy…", row),
      ));
    }
    return tag(
      "div",
      "item-actions",
      allowed("get") &&
        action(
          "get",
          row.archived ? "Get copy" : row.show ? "Get this episode" : "Request copy",
          row,
          { class: "primary" },
        ),
      sections.length &&
        el(
          "details",
          { class: "manage-menu", "data-key": "manage-" + row.id },
          el("summary", {}, "Manage"),
          tag("div", "manage-scopes", sections),
        ),
    );
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-close-modal")) b.closest("dialog")?.close();
    if (b.dataset.action === "action-done") dialog.close();
    if (b.dataset.action === "add-title" && owner()) add();
    if (b.dataset.action === "manage") {
      void manage(
        b.dataset.kind,
        lookup(b.dataset.id),
        b.dataset.season == null ? undefined : Number(b.dataset.season),
      );
    }
  });
  return { add, controls, manage, savedRemoval };
}
