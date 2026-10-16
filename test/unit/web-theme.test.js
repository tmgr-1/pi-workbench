import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createThemeController, normalizeTheme, resolveTheme } from "../../src/web/theme.js";

function harness(saved, matches = false, blocked = false) {
  let stored = saved;
  const writes = [];
  const listeners = new Set();
  const root = { dataset: {} };
  const storage = {
    getItem() { if (blocked) throw new Error("storage unavailable"); return stored; },
    setItem(key, value) { if (blocked) throw new Error("storage unavailable"); writes.push([key, value]); stored = value; },
  };
  const media = { matches, addEventListener(type, listener) { assert.equal(type, "change"); listeners.add(listener); }, removeEventListener(type, listener) { listeners.delete(listener); } };
  return { root, storage, media, writes, listeners, change(value) { media.matches = value; for (const listener of listeners) listener(); } };
}

test("appearance defaults to the system and rejects unsupported saved values", () => {
  for (const saved of [null, undefined, "", "auto", "LIGHT", "<script>"]) {
    assert.equal(normalizeTheme(saved), "system");
    assert.equal(resolveTheme(saved, true), "dark");
    assert.equal(resolveTheme(saved, false), "light");
  }
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
});

test("system changes apply live only in automatic mode; explicit choices persist across reloads", () => {
  const fx = harness(null, true);
  const changes = [];
  const controller = createThemeController({ ...fx, onChange: value => changes.push(value) });
  assert.deepEqual(fx.root.dataset, { theme: "system", colorScheme: "dark" });
  fx.change(false);
  assert.equal(fx.root.dataset.colorScheme, "light");
  assert.deepEqual(fx.writes, [], "following the OS must not write a forced preference");
  controller.setPreference("dark");
  fx.change(true); fx.change(false);
  assert.equal(fx.root.dataset.colorScheme, "dark");
  controller.setPreference("light");
  fx.change(true);
  assert.equal(fx.root.dataset.colorScheme, "light");
  controller.dispose();
  const reloaded = createThemeController(fx);
  assert.equal(reloaded.getPreference(), "light");
  reloaded.setPreference("system");
  assert.equal(fx.root.dataset.colorScheme, "dark");
  fx.change(false);
  assert.equal(fx.root.dataset.colorScheme, "light");
  assert.deepEqual(fx.writes.map(entry => entry[1]), ["dark", "light", "system"]);
  assert.ok(changes.includes("system"));
  reloaded.dispose(); assert.equal(fx.listeners.size, 0);
});

test("cross-tab/reset synchronization does not write back or trigger a storage loop", () => {
  const fx = harness("light", true);
  const controller = createThemeController(fx);
  controller.setPreference("dark", { persist: false });
  assert.equal(fx.root.dataset.colorScheme, "dark");
  controller.setPreference(null, { persist: false });
  assert.equal(controller.getPreference(), "system");
  assert.equal(fx.root.dataset.colorScheme, "dark");
  assert.deepEqual(fx.writes, []);
});

test("blocked browser storage does not prevent theme changes", () => {
  const fx = harness(null, false, true);
  const controller = createThemeController(fx);
  assert.equal(fx.root.dataset.colorScheme, "light");
  assert.doesNotThrow(() => controller.setPreference("dark"));
  assert.equal(fx.root.dataset.colorScheme, "dark");
});

test("pre-paint bootstrap agrees with runtime resolution and is loaded before styles under self-only CSP", async () => {
  const script = await readFile(new URL("../../src/web/theme-init.js", import.meta.url), "utf8");
  for (const saved of [null, "light", "dark", "system", "invalid"]) for (const matches of [false, true]) {
    const fx = harness(saved, matches);
    runInNewContext(script, { document: { documentElement: fx.root }, localStorage: fx.storage, matchMedia: () => fx.media });
    assert.deepEqual(fx.root.dataset, { theme: normalizeTheme(saved), colorScheme: resolveTheme(saved, matches) });
  }
  const blocked = harness(null, false, true);
  assert.doesNotThrow(() => runInNewContext(script, { document: { documentElement: blocked.root }, localStorage: blocked.storage, matchMedia: () => blocked.media }));
  const html = await readFile(new URL("../../src/web/index.html", import.meta.url), "utf8");
  assert.ok(html.indexOf('src="/ui/theme-init.js"') < html.indexOf('rel="stylesheet"'));
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
});
