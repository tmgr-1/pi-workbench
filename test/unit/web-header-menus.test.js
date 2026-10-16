import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHeaderMenus, updateMenuSelection } from "../../src/web/header-menus.js";

class Node {
  constructor(document, parent = null) {
    this.ownerDocument = document; this.parent = parent;
    this.dataset = {}; this.attributes = {}; this.listeners = new Map(); this.selectors = {};
    this.properties = {}; this.style = { setProperty: (key, value) => { this.properties[key] = value; } };
    this.bounds = { left: 20, right: 230 };
  }
  addEventListener(type, listener) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(listener); }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
  emit(type, values = {}) {
    const event = { target: this, prevented: false, preventDefault() { this.prevented = true; }, ...values };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
    return event;
  }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key]; }
  querySelectorAll(selector) { return this.selectors[selector] ?? []; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  contains(node) { for (let item = node; item; item = item.parent) if (item === this) return true; return false; }
  focus() { this.ownerDocument.activeElement = this; }
  getBoundingClientRect() { return this.bounds; }
}

function fixture() {
  const document = new Node(); document.defaultView = new Node(document); document.documentElement = { clientWidth: 390 };
  const container = new Node(document); const outside = new Node(document); document.activeElement = outside;
  const menus = Object.fromEntries([["theme", ["system", "light", "dark"]], ["locale", ["zh-CN", "en-US"]]].map(([name, values]) => {
    const root = new Node(document, container); root.dataset.headerMenu = name;
    const trigger = new Node(document, root); const popup = new Node(document, root);
    const items = values.map((value, index) => { const item = new Node(document, popup); item.dataset.menuValue = value; item.setAttribute("aria-checked", String(index === 0)); return item; });
    root.selectors['[aria-haspopup="menu"]'] = [trigger]; root.selectors['[role="menu"]'] = [popup];
    root.selectors['[role="menuitemradio"]'] = popup.selectors['[role="menuitemradio"]'] = items;
    return [name, { root, trigger, popup, items }];
  }));
  container.selectors["[data-header-menu]"] = Object.values(menus).map(menu => menu.root);
  const timers = new Map(); let nextTimer = 0;
  const calls = [];
  const controller = createHeaderMenus(container, { onSelect: (...args) => calls.push(args), setTimer: callback => { timers.set(++nextTimer, callback); return nextTimer; }, clearTimer: id => timers.delete(id) });
  return { document, outside, menus, controller, calls, timers, tick() { for (const [id, callback] of [...timers]) if (timers.delete(id)) callback(); } };
}

test("hover opens a custom menu without stealing focus, bridges pointer gaps and ignores touch hover", () => {
  const fx = fixture(); const { root, trigger, popup } = fx.menus.theme;
  root.emit("pointerenter", { pointerType: "touch" }); assert.equal(popup.hidden, true);
  root.emit("pointerenter", { pointerType: "mouse" }); assert.equal(popup.hidden, false); assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(fx.document.activeElement, fx.outside);
  root.emit("pointerleave", { pointerType: "mouse" }); assert.equal(popup.hidden, false);
  root.emit("pointerenter", { pointerType: "mouse" }); fx.tick(); assert.equal(popup.hidden, false);
  root.emit("pointerleave", { pointerType: "mouse" }); fx.tick(); assert.equal(popup.hidden, true);
});

test("first click after hover pins instead of closing, touch/click toggles and only one menu can be open", () => {
  const fx = fixture(); const theme = fx.menus.theme; const locale = fx.menus.locale;
  theme.root.emit("pointerenter", { pointerType: "mouse" }); theme.trigger.emit("click");
  theme.root.emit("pointerleave", { pointerType: "mouse" }); fx.tick(); assert.equal(theme.popup.hidden, false);
  theme.trigger.emit("click"); assert.equal(theme.popup.hidden, true);
  theme.trigger.emit("click"); assert.equal(theme.popup.hidden, false);
  locale.trigger.emit("click"); assert.equal(theme.popup.hidden, true); assert.equal(locale.popup.hidden, false);
  assert.equal(theme.trigger.getAttribute("aria-expanded"), "false");
});

test("arrows wrap, Home/End select focus, Escape restores the trigger and Tab leaves normal focus order", () => {
  const fx = fixture(); const menu = fx.menus.theme;
  assert.equal(menu.trigger.emit("keydown", { key: "ArrowUp" }).prevented, true); assert.equal(fx.document.activeElement, menu.items[2]);
  menu.popup.emit("keydown", { key: "ArrowDown" }); assert.equal(fx.document.activeElement, menu.items[0]);
  menu.popup.emit("keydown", { key: "ArrowUp" }); assert.equal(fx.document.activeElement, menu.items[2]);
  menu.popup.emit("keydown", { key: "Home" }); assert.equal(fx.document.activeElement, menu.items[0]);
  menu.popup.emit("keydown", { key: "End" }); assert.equal(fx.document.activeElement, menu.items[2]);
  assert.equal(fx.document.emit("keydown", { key: "Escape" }).prevented, true); assert.equal(menu.popup.hidden, true); assert.equal(fx.document.activeElement, menu.trigger);
  menu.trigger.emit("keydown", { key: "ArrowDown" });
  assert.equal(menu.root.emit("keydown", { key: "Tab" }).prevented, false);
  menu.trigger.focus(); fx.tick(); assert.equal(menu.popup.hidden, true); assert.equal(fx.document.activeElement, menu.trigger);
});

test("outside pointer/focus and route close dismiss without selecting or stealing editor focus", () => {
  const fx = fixture(); const menu = fx.menus.theme;
  menu.trigger.emit("click"); fx.document.emit("pointerdown", { target: menu.items[1] }); assert.equal(menu.popup.hidden, false);
  fx.document.emit("pointerdown", { target: fx.outside }); assert.equal(menu.popup.hidden, true);
  menu.root.emit("pointerenter", { pointerType: "mouse" }); fx.outside.focus(); fx.document.emit("keydown", { key: "Escape" }); assert.equal(fx.document.activeElement, fx.outside);
  menu.trigger.emit("click"); fx.document.emit("focusin", { target: fx.outside }); assert.equal(menu.popup.hidden, true);
  menu.trigger.emit("click"); fx.controller.close(); assert.equal(menu.popup.hidden, true);
  assert.deepEqual(fx.calls, []);
});

test("selection sends the exact choice, restores focus and updates one radio without replacing the icons", () => {
  const fx = fixture(); const menu = fx.menus.theme;
  menu.trigger.emit("click"); menu.items[2].emit("click");
  assert.deepEqual(fx.calls, [["theme", "dark"]]); assert.equal(menu.popup.hidden, true); assert.equal(fx.document.activeElement, menu.trigger);
  updateMenuSelection(menu.popup, "dark"); assert.deepEqual(menu.items.map(item => item.getAttribute("aria-checked")), ["false", "false", "true"]);
  updateMenuSelection(fx.menus.locale.popup, "en-US"); assert.deepEqual(fx.menus.locale.items.map(item => item.getAttribute("aria-checked")), ["false", "true"]);
});

test("open menus clamp to the viewport on both sides and disposal removes timers/listeners", () => {
  const fx = fixture(); const menu = fx.menus.theme;
  menu.popup.bounds = { left: -30, right: 180 }; menu.trigger.emit("click"); assert.equal(menu.popup.properties["--menu-offset"], "42px");
  menu.popup.bounds = { left: 250, right: 460 }; fx.document.defaultView.emit("resize"); assert.equal(menu.popup.properties["--menu-offset"], "-82px");
  menu.trigger.emit("click"); menu.root.emit("pointerenter", { pointerType: "mouse" }); menu.root.emit("pointerleave", { pointerType: "mouse" });
  assert.equal(fx.timers.size, 1); fx.controller.dispose(); assert.equal(fx.timers.size, 0);
  menu.trigger.emit("click"); menu.root.emit("pointerenter", { pointerType: "mouse" }); assert.equal(menu.popup.hidden, true);
});

test("header markup uses local SVG icons, accessible custom radio menus and no native theme select", async () => {
  const html = await readFile(new URL("../../src/web/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /id="theme-select"/);
  for (const name of ["theme", "locale"]) {
    assert.match(html, new RegExp(`id="${name}-button"[^>]*aria-haspopup="menu"[^>]*aria-controls="${name}-menu"`));
    assert.match(html, new RegExp(`id="${name}-menu"[^>]*role="menu"[^>]*hidden`));
  }
  assert.equal([...html.matchAll(/role="menuitemradio"/g)].length, 5);
  assert.match(html, /class="translation-icon"/); assert.match(html, /class="palette-dots"/);
});
