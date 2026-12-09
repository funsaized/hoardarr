// Navigation and presentation for the offline design study. The library script owns media state.
(() => {
  const byId = (id) => document.getElementById(id);
  const palette = byId("palette");
  const movieDialog = byId("movie-dialog");
  const prompt = byId("prompt");
  const composer = byId("terminal-composer");
  const composerHome = composer.parentElement;
  const quickActions = composer.nextElementSibling;
  let openingStats = false;
  const covers = new Set(["signal", "atlas", "violet", "orbit"]);
  const commands = [
    ["Library stats", "show stats", "Inspect data, transfer time and library coverage"],
    ["Inspect holdings", "status", "Show the selected title's copies"],
    [
      "Fill gaps and follow",
      "Get the missing episodes and follow this series",
      "Get the missing episodes and keep following this show",
    ],
    ["Follow new episodes", "follow", "Apply a standing series instruction"],
    ["Add a movie", "add movie ", "Enter the title to add"],
    ["Rename this title", "rename to ", "Set a display name"],
    ["Remove a local copy…", "remove file", "Preview the selected file"],
  ];

  function focusPrompt() {
    document.dispatchEvent(new Event("nightshift:terminal"));
    byId("console").scrollIntoView({ block: "nearest" });
    prompt.focus({ preventScroll: true });
  }
  function showCommands() {
    if (palette.open) return;
    byId("palette-input").append(composer);
    openingStats = false;
    palette.showModal();
    prompt.focus();
  }
  function restoreComposer() {
    if (composer.parentElement !== composerHome) composerHome.insertBefore(composer, quickActions);
  }
  document.addEventListener("nightshift:showstats", () => {
    if (palette.open) openingStats = true;
  });
  palette.addEventListener("submit", (event) => {
    if (prompt.value.trim()) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  palette.addEventListener("submit", () => {
    palette.close();
    restoreComposer();
    if (!openingStats) focusPrompt();
  });
  palette.addEventListener("close", () => {
    if (!palette.open) restoreComposer();
  });

  for (const [label, value, hint] of commands) {
    const button = document.createElement("button");
    button.type = "button";
    const title = document.createElement("strong");
    const description = document.createElement("small");
    title.textContent = label;
    description.textContent = hint;
    button.append(title, description);
    button.addEventListener("click", () => {
      prompt.value = value;
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
      if (value.endsWith(" ")) prompt.focus();
      else byId("command-form").requestSubmit();
    });
    byId("palette-items").append(button);
  }

  document.querySelectorAll("[data-menu]").forEach((button) => {
    button.addEventListener("click", showCommands);
  });
  document.querySelectorAll("[data-close]").forEach((button) => {
    button.addEventListener("click", () => button.closest("dialog").close());
  });
  document.querySelectorAll("dialog").forEach((dialog) => {
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (
        event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom
      ) dialog.close();
    });
  });
  byId("add-title").addEventListener("click", () => {
    byId("movie-name").value = "";
    movieDialog.showModal();
    byId("movie-name").focus();
  });
  byId("movie-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const title = byId("movie-name").value.trim();
    if (!title) return;
    movieDialog.close();
    prompt.value = "add movie " + title;
    byId("command-form").requestSubmit();
    byId("feature").scrollIntoView({ block: "start" });
  });
  byId("mobile-terminal").addEventListener("click", focusPrompt);
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (palette.open) palette.close();
      else if (!movieDialog.open) showCommands();
    }
  });
  const appearanceButtons = [...document.querySelectorAll("[data-appearance]")];
  function setAppearance(theme) {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === "print"
      ? "#eee7d8"
      : "#151419";
    for (const button of appearanceButtons) {
      button.setAttribute("aria-pressed", String(button.dataset.appearance === theme));
    }
  }
  setAppearance(document.documentElement.dataset.theme || "night");
  const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
  let materialChange;
  let targetTheme = document.documentElement.dataset.theme;
  function changeStock(theme) {
    if (theme === targetTheme) return;
    targetTheme = theme;
    materialChange?.skipTransition();
    if (!document.startViewTransition || motionPreference.matches || document.hidden) {
      setAppearance(theme);
      return;
    }
    const transition = document.startViewTransition(() => setAppearance(targetTheme));
    materialChange = transition;
    transition.ready.catch(() => {}); // Skipping an interrupted exposure rejects ready.
    transition.finished.then(() => {
      if (materialChange === transition) materialChange = null;
    });
  }
  motionPreference.addEventListener("change", () => materialChange?.skipTransition());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) materialChange?.skipTransition();
  });
  for (const button of appearanceButtons) {
    button.addEventListener("click", () => {
      const theme = button.dataset.appearance;
      changeStock(theme);
      try {
        localStorage.setItem("nightshift.appearance", theme);
      } catch { /* Session only. */ }
    });
  }

  // The original jackets have individual type treatments. Owner-created titles use plain type.
  const lettering = {
    signal: ["Signal", "House"],
    atlas: ["After Hours", "Atlas"],
    violet: ["Violet", "Static"],
    orbit: ["Low", "Orbit"],
  };
  function setFeatureTitle(id, title) {
    const heading = byId("feature-title");
    if (heading.dataset.title === title && heading.dataset.subject === id) return;
    heading.dataset.title = title;
    heading.dataset.subject = id;
    const parts = lettering[id];
    if (parts?.join(" ") !== title) {
      heading.textContent = title;
      return;
    }
    const [first, last] = parts.map((part) => {
      const line = document.createElement("span");
      line.textContent = part;
      return line;
    });
    heading.replaceChildren(first, document.createTextNode(" "), last);
  }

  document.addEventListener("nightshift:selection", ({ detail }) => {
    if (!detail) return;
    const feature = byId("feature");
    feature.dataset.art = covers.has(detail.id) ? detail.id : "custom";
    document.documentElement.dataset.reel = feature.dataset.art;
    feature.dataset.kind = detail.kind;
    byId("batch-follow").hidden = detail.kind !== "series";
    setFeatureTitle(detail.id, detail.title);
    byId("title-position").textContent = [detail.position, detail.collectionSize].map((n) =>
      String(n).padStart(2, "0")
    ).join(" / ");
    feature.classList.toggle("is-long", detail.title.length > 18);
    byId("feature-meta").textContent = [
      detail.kind === "series" ? "Series" : "Movie",
      detail.year,
      detail.kind === "series" ? "Season 01" : "",
    ].filter(Boolean).join("   /   ");
    byId("feature-genre").textContent = detail.genre || "";
    const slots = [...byId("detail").querySelectorAll(".episode")];
    const states = slots.map((slot) => slot.dataset.state);
    const complete = states.length > 0 && states.every((state) => state === "local");
    byId("feature-holdings").textContent = complete
      ? detail.holdings + "  ·  Season complete"
      : detail.holdings || "";
    for (const button of byId("palette-items").children) {
      const seriesOnly = /fill gaps|new episodes/i.test(button.firstChild.textContent);
      button.hidden = seriesOnly && detail.kind !== "series";
    }
  });
  document.querySelector(".feature-nav").addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = event.key === "ArrowLeft" ? -1 : 1;
    const arrow = document.querySelector(`[data-step="${step}"]`);
    arrow.focus({ preventScroll: true });
    arrow.click();
  });
  byId("activity").addEventListener("click", (event) => {
    if (event.target.closest("[data-event-item]")) {
      byId("feature").scrollIntoView({ block: "start" });
    }
  });
  byId("shelf").addEventListener("click", (event) => {
    if (event.target.closest("button")) byId("feature").scrollIntoView({ block: "start" });
  });
})();
