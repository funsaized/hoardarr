// Direct controls use the same library service and receipts as the agent.
export function libraryActions({ el, tag, btn, call, updated, owner, lookup }) {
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
  function add(defaults = {}) {
    open(defaults.name ? "Request a copy" : "Add a title");
    const type = el(
      "select",
      { name: "media" },
      el("option", { value: "movie" }, "Movie"),
      el("option", { value: "tv", selected: defaults.media === "tv" }, "TV series"),
    );
    const lookupForm = form([
      textField("Title", "title", defaults.name),
      el("label", {}, "Media type", type),
      submit("Find title"),
    ], async (f, track) => {
      const media = f.get("media"), query = String(f.get("title")).trim();
      const result = await call("titles.resolve", { mediaKind: media, query });
      if (track !== generation) return;
      if (!result.candidates?.length) {
        lookupForm.querySelector("output").textContent = "No matches. Try another title.";
        return;
      }
      const choices = el(
        "select",
        { name: "candidate", "aria-label": "Matching title" },
        result.candidates.map((r, i) =>
          el("option", { value: i }, [r.title, r.year].filter(Boolean).join(" · "))
        ),
      );
      const scope = el(
        "select",
        { name: "scope" },
        ...[["episode", "One episode"], ["season", "One season"], ["series", "Whole series"], [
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
          min: 1,
          max: 10000,
          required: true,
          value: defaults.season || 1,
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
          : "";
      };
      scope.addEventListener("change", setScope);
      setScope();
      const key = crypto.randomUUID();
      const requested = form([
        el("label", {}, "Matching title", choices),
        media === "tv" && el("label", {}, "Request", scope),
        media === "tv" && season,
        media === "tv" && episode,
        media === "tv" && finale,
        media === "tv" && preview,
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
        await call("titles.request", {
          key,
          resolutionId: result.resolutionId,
          ...identity,
          selection,
          text: "Request " + selected.title + " · " + selection.scope,
        });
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
    if (!subject) return;
    const target = season != null ? { subject, season } : { subject };
    if (type === "artwork") {
      open("Change artwork");
      const f = form([
        textField("JPEG URL from TVmaze or TMDB", "source"),
        textField("Artwork credit", "attribution"),
        submit("Pin artwork"),
      ], async (v, seq) => {
        await call("artwork.change", {
          subject,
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
          submit("Request copy"),
        ], async (_, seq) => {
          const result = await call("copies.request", { ...target, key });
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
        season == null
          ? request.scope === "follow"
          : request.scope === "through-finale" && request.season === season
      );
      if (!following.length) return;
      open("Stop following");
      const choices = following.map((r) =>
        el(
          "option",
          { value: r.id },
          r.scope === "through-finale"
            ? "Season " + r.season + " through its finale"
            : "Future seasons",
        )
      );
      show(
        form([
          el("p", {}, name),
          el("label", {}, "Follow request", el("select", { name: "id" }, choices)),
          submit("Stop following"),
        ], async (f, seq) => {
          const follow = following.find((v) => v.id === f.get("id"));
          await call("follows.stop", { id: follow.id, revision: follow.revision });
          success(seq, "Follow ended. Existing files are still on disk.");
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
            String(count) + " " + (count === 1 ? "file" : "files") + " · " +
              Math.round(preview.bytes / 1048576).toLocaleString() + " MiB",
          ),
          preview.needsReview && tag("p", "", "Some files need review and will stay on disk."),
          el(
            "ul",
            { class: "preview-list" },
            (preview.titles || []).map((t) => el("li", {}, t)),
          ),
          submit("Remove these files"),
        ], async (_, seq) => {
          const receipt = await call("copies.remove", { id: preview.id });
          success(seq, removalReceipt(receipt));
        }),
      );
    } catch (error) {
      if (track === generation) show(message(error.message));
    }
  }
  function removalReceipt(receipt) {
    const amount = Number.isFinite(receipt.bytesRemoved)
      ? (receipt.bytesRemoved / 1048576).toLocaleString(undefined, { maximumFractionDigits: 1 }) +
        " MiB removed"
      : "";
    const status = ({
      queued: "Removal queued",
      running: "Removal in progress",
      completed: "Removal completed",
      "needs-review": "Removal needs review",
      cancelled: "Removal cancelled",
    })[receipt.status] || "Removal status unavailable";
    return [status, receipt.fileCount + " files selected", amount].filter(Boolean).join(" · ");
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
            preview.files + " files · " + Math.round(preview.bytes / 1048576).toLocaleString() +
            " MiB",
        ),
        preview.titles?.length && el(
          "ul",
          { class: "preview-list" },
          preview.titles.map((t) => el("li", {}, t)),
        ),
        submit("Remove these files"),
      ], async (_, seq) => {
        const receipt = await call("copies.remove", { id: preview.id });
        success(seq, removalReceipt(receipt));
      }),
    );
  }
  const action = (kind, title, row, extra = {}) =>
    btn("manage", title, { "data-kind": kind, "data-id": row.id, class: "small", ...extra });
  const hasCopy = (row) => row.delivered && !row.archived;
  function scope(label, buttons, removal) {
    return el(
      "fieldset",
      { class: "manage-scope", "data-key": "scope-" + label },
      el("legend", {}, label),
      tag("div", "manage-items", buttons),
      removal ? tag("div", "manage-removal", removal) : null,
    );
  }
  function seasonControls(group, season) {
    if (!owner() || !group?.key || season == null) return null;
    const options = { "data-season": season };
    const members = group.episodes.filter((episode) => episode.season === season);
    const following = group.follows?.some((request) =>
      request.scope === "through-finale" && request.season === season
    );
    return scope("Season " + season, [
      following
        ? action("stop-follow", "Stop following season…", group, options)
        : action("through-finale", "Follow through the finale", group, options),
      members.some((episode) => !hasCopy(episode))
        ? action("get", "Fill season gaps", group, options)
        : null,
    ], members.some(hasCopy) ? action("remove", "Remove season files…", group, options) : null);
  }
  function controls(row, group, season, record = true) {
    if (!row) return null;
    const tools = record
      ? [btn("in-library", "File record ↗", { "data-id": row.id, class: "small" })]
      : [];
    if (!owner()) return tools.length ? tag("div", "item-actions", tools) : null;
    if (row.key) {
      tools.push(btn("ask-agent", "Ask terminal", { "data-id": row.key, class: "small" }));
    }
    const isGroup = !!row.episodes;
    if (!isGroup && row.archived) {
      tools.unshift(action("get", "Get copy", row, { class: "primary" }));
    }
    if (!isGroup && !row.archived && !row.delivered && !row.live) {
      tools.unshift(action("get", "Request copy", row, { class: "primary" }));
    }
    const sections = [];
    if (row.key && !isGroup) {
      const media = row.show ? "episode" : "movie";
      sections.push(scope(row.show ? "Episode" : "Movie", [
        action("artwork", "Change artwork…", row),
        action("rename", "Rename " + media, row),
      ], hasCopy(row) ? action("remove", "Remove this copy…", row) : null));
    }
    if (group?.episodes && group.key) {
      if (season != null) sections.push(seasonControls(group, season));
      sections.push(scope("Series", [
        isGroup ? action("artwork", "Change artwork…", group) : null,
        action("rename", "Rename series", group),
        group.follows?.some((request) => request.scope === "follow")
          ? action("stop-follow", "Stop following series…", group)
          : action("follow", "Follow new episodes", group),
        group.episodes.some((episode) => !hasCopy(episode))
          ? action("get", "Fill series gaps", group)
          : null,
      ], group.episodes.some(hasCopy) ? action("remove", "Remove series files…", group) : null));
    }
    if (sections.length) {
      tools.push(
        el(
          "details",
          { class: "manage-menu", "data-key": "manage-" + row.id },
          el("summary", {}, "Manage"),
          tag("div", "manage-scopes", sections),
        ),
      );
    }
    return tag("div", "item-actions", tools);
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
  return { controls, seasonControls, manage, savedRemoval };
}
