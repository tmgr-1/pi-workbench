export function normalizeTheme(value) { return ["light", "dark"].includes(value) ? value : "system"; }
export function resolveTheme(preference, systemDark) { return normalizeTheme(preference) === "system" ? systemDark ? "dark" : "light" : preference; }

export function createThemeController({ root, storage, media, onChange = () => {} }) {
  let saved;
  try { saved = storage.getItem("pi-work-theme"); } catch { /* Theme still works without storage. */ }
  let preference = normalizeTheme(saved);
  const apply = () => {
    root.dataset.theme = preference;
    root.dataset.colorScheme = resolveTheme(preference, media.matches);
    onChange(preference);
  };
  const systemChanged = () => { if (preference === "system") apply(); };
  media.addEventListener("change", systemChanged);
  apply();
  return {
    getPreference: () => preference,
    setPreference(value, { persist = true } = {}) {
      preference = normalizeTheme(value);
      if (persist) try { storage.setItem("pi-work-theme", preference); } catch { /* Keep the page-local selection. */ }
      apply();
    },
    dispose() { media.removeEventListener("change", systemChanged); },
  };
}
