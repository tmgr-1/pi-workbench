// Runs before the stylesheet: honor saved appearance without a wrong-theme flash.
(() => {
  let saved;
  try { saved = localStorage.getItem("pi-work-theme"); } catch { /* Storage can be disabled. */ }
  const preference = ["light", "dark"].includes(saved) ? saved : "system";
  document.documentElement.dataset.theme = preference;
  document.documentElement.dataset.colorScheme = preference === "system" ? matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" : preference;
})();
