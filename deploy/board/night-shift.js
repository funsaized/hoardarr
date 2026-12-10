// An image is resolved by catalog identity. The title and year remain visible without art.
export function jacket(el, row, klass, full = false) {
  const artwork = row?.artwork;
  return artwork
    ? el("img", {
      class: klass,
      src: full ? artwork.full : artwork.thumbnail,
      alt: "",
      width: artwork.width,
      height: artwork.height,
      loading: full ? "eager" : "lazy",
      decoding: "async",
    })
    : null;
}
export function onDisk(r) {
  return !r.archived &&
    Boolean(r.delivered || ["transferred", "cleanup-pending"].includes(r.state));
}
export function awaitingLibrary(r) {
  return Boolean(
    r.key && !r.archived && !r.review && !onDisk(r) &&
      !["failed", "blocked", "missing"].includes(r.catalogState) &&
      (r.seed || ["seeding", "seed-stopped", "transfer-ready"].includes(r.state)),
  );
}
export function frontShelf(
  {
    el,
    tag,
    btn,
    draw,
    groups,
    catalog,
    delivered,
    selected,
    episode,
    season,
    owner,
    actions,
    work,
  },
) {
  const movies = catalog.filter((r) => !r.review && r.key?.startsWith("m-"));
  const titles = [...groups.values(), ...movies].sort((a, b) =>
    Number(Boolean(b.selected)) - Number(Boolean(a.selected)) ||
    String(b.delivered ?? "").localeCompare(String(a.delivered ?? "")) ||
    (a.name || a.title).localeCompare(b.name || b.title, undefined, { numeric: true })
  );
  const last = delivered[0]?.item;
  const first = last?.showId != null ? "series:" + last.showId : last?.id;
  const at = Math.max(0, titles.findIndex((r) => r.id === (selected || first)));
  const r = titles[at];
  const nav = (offset, aria) =>
    btn("feature", offset > 0 ? "→" : "←", {
      "aria-label": aria,
      "data-id": titles[(at + offset + titles.length) % titles.length]?.id,
      disabled: titles.length < 2,
    });
  const hero = el(
    "section",
    {
      class: "sleeve",
      "data-key": "sleeve:" + (r?.id || "home"),
      "aria-labelledby": "sleeve-title",
    },
    jacket(el, r, "jacket-art", true),
    tag(
      "div",
      "sleeve-nav",
      titles.length
        ? el("small", {}, String(at + 1).padStart(2, "0") + " / " + titles.length)
        : null,
      nav(-1, "Previous title"),
      nav(1, "Next title"),
    ),
    tag(
      "div",
      "sleeve-copy",
      tag("p", "jacket-meta", r?.episodes ? "Series" : r ? "Movie" : "Night Shift"),
      el("h1", { id: "sleeve-title" }, r?.name || r?.title || "Your library"),
      tag(
        "p",
        "jacket-meta",
        r?.episodes
          ? r.episodes.filter(onDisk).length + " of " + r.episodes.length + " episodes on disk"
          : r
          ? [
            r.year,
            onDisk(r)
              ? "On disk"
              : r.archived
              ? "Copy removed"
              : awaitingLibrary(r)
              ? "Waiting for library"
              : "Cataloged",
          ].filter(
            Boolean,
          ).join(" · ")
          : "",
      ),
    ),
  );
  const catalogBtn = btn("view", "Browse catalog ↗", { "data-id": "library", class: "text-link" });
  if (!r) {
    draw(
      "results",
      work,
      hero,
      tag(
        "div",
        "shelf-heading",
        tag("h2", "", "Your collection"),
        owner && btn("add-title", "+ Add a title", { class: "small" }),
      ),
      tag(
        "p",
        "empty",
        catalog.length
          ? "No movie or series titles available."
          : "Your cataloged titles will appear here.",
      ),
    );
    return;
  }
  const eps = r.episodes || [];
  const seasons = [...new Set(eps.map((e) => e.season))];
  const pickedSeason = seasons.find((n) => String(n) === season) ??
    eps.find((e) => e.id === episode)?.season ?? seasons[0];
  const seasonRows = eps.filter((e) => e.season === pickedSeason);
  const unit = seasonRows.find((e) => e.id === episode) || seasonRows.find((e) => !onDisk(e)) ||
    seasonRows[0];
  const seasonSelect = seasons.length > 0 &&
    el(
      "select",
      { id: "shelf-season", "aria-label": "Select season" },
      seasons.map((n) =>
        el(
          "option",
          { value: String(n), selected: n === pickedSeason },
          "Season " + (n ?? "unknown"),
        )
      ),
    );
  const detail = el(
    "section",
    { class: "sleeve-detail", "data-key": "sleeve-detail" },
    tag(
      "div",
      "shelf-heading",
      el("h2", {}, r.episodes ? "Episodes" : "File record"),
      seasonSelect,
    ),
    seasonRows.length > 0 &&
      el(
        "div",
        { class: "film-strip", "aria-label": "Episodes in selected season" },
        seasonRows.map((e) =>
          btn("feature-episode", [
            tag("span", "", "E" + String(e.episode ?? "–").padStart(2, "0")),
            el(
              "small",
              { "aria-hidden": "true" },
              onDisk(e) ? "✓" : e.archived ? "−" : e.live ? "↓" : "·",
            ),
          ], {
            "data-id": e.id,
            "data-disposition": onDisk(e) ? "local" : e.live ? "working" : "missing",
            "aria-pressed": String(e.id === unit?.id),
            "aria-label": "Episode " + (e.episode ?? "unknown") + ", " + (e.episodeTitle || "") +
              ", " + (onDisk(e) ? "on disk" : e.archived ? "removed" : e.state),
          })
        ),
      ),
    unit &&
      tag(
        "p",
        "episode-name",
        [unit.episodeTitle, onDisk(unit) ? "On disk" : unit.archived ? "Removed" : unit.state]
          .filter(Boolean).join(" · "),
      ),
    actions(unit || r, r, pickedSeason),
    (unit?.artwork ?? r.artwork) && el("a", {
      class: "art-credit",
      href: (unit?.artwork ?? r.artwork).creditUrl,
      rel: "noopener noreferrer",
      target: "_blank",
    }, "Artwork from " + (unit?.artwork ?? r.artwork).attribution),
  );
  // Keep the first shelf useful for a collection with thousands of titles. Browse exposes every entry.
  const featured = titles.filter((title) => title.id !== r.id).slice(0, 8);
  const cards = el(
    "div",
    { class: "jacket-grid" },
    featured.map((t) =>
      btn("feature", [
        jacket(el, t, "jacket-art"),
        tag(
          "span",
          "card-type",
          [t.year, t.episodes ? "Series" : "Movie"].filter(Boolean).join(" · "),
        ),
        tag("strong", "", t.name || t.title),
      ], {
        class: "jacket-card",
        "data-id": t.id,
        "aria-pressed": String(t.id === r.id),
      })
    ),
  );
  draw(
    "results",
    work,
    hero,
    detail,
    tag(
      "div",
      "shelf-heading",
      tag("h2", "", "Your collection"),
      catalogBtn,
      owner && btn("add-title", "+ Add a title", { class: "small" }),
    ),
    cards,
  );
}
