function applyAppearance(choice) {
  document.documentElement.dataset.theme = choice;
  document.querySelector('meta[name="theme-color"]').content = choice === "print"
    ? "#eee7d8"
    : "#19171c";
  document.querySelectorAll("[data-theme-choice]").forEach((b) =>
    b.setAttribute("aria-pressed", String(b.dataset.themeChoice === choice))
  );
}
let appearance = "night";
try {
  if (localStorage.getItem("nightshift.appearance") === "print") appearance = "print";
} catch { /* Use dark stock when storage is unavailable. */ }
applyAppearance(appearance);
document.addEventListener("DOMContentLoaded", () => applyAppearance(appearance));
document.addEventListener("click", (e) => {
  const button = e.target.closest("[data-theme-choice]");
  if (!button || button.dataset.themeChoice === appearance) return;
  appearance = button.dataset.themeChoice;
  try {
    localStorage.setItem("nightshift.appearance", appearance);
  } catch { /* Session only. */ }
  if (document.startViewTransition && !matchMedia("(prefers-reduced-motion:reduce)").matches) {
    document.startViewTransition(() => applyAppearance(appearance));
  } else applyAppearance(appearance);
});
