import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { connectionPresentation, createConnectionControl } from "../../src/web/connection-control.js";
import { setLocale, t } from "../../src/web/i18n.js";

test("connection labels stay binary, errors remain in details and Token values are never projected", () => {
  const format = { t: value => value, dateTime: value => `date:${value}` };
  const pending = connectionPresentation({ error: "Invalid token", origin: "http://localhost:43118", hasToken: true, token: "must-never-appear" }, format);
  assert.equal(pending.label, "未连接"); assert.equal(pending.reason, "Invalid token"); assert.equal(pending.auth, "Token 尚未验证");
  assert.equal(pending.verified, "尚无成功连接"); assert.ok(!JSON.stringify(pending).includes("must-never-appear"));
  const missing = connectionPresentation({ error: "需要 API Token", hasToken: false }, format);
  assert.equal(missing.auth, "尚未设置 Token"); assert.equal(missing.connected, false);
  const connected = connectionPresentation({ error: null, hasToken: true, verifiedAt: "2026-10-16T10:00:00Z" }, format);
  assert.equal(connected.label, "已连接"); assert.equal(connected.reason, ""); assert.equal(connected.auth, "本地 API 已验证");
  assert.equal(connected.verified, "date:2026-10-16T10:00:00Z");
});

test("connection details are bilingual without translating the service URL or raw diagnostic", context => {
  context.after(() => setLocale("zh-CN"));
  for (const locale of ["zh-CN", "en-US"]) {
    setLocale(locale);
    const view = connectionPresentation({ error: "HTTP 401 <not HTML>", origin: "http://127.0.0.1:43118", hasToken: true }, { t, dateTime: value => value });
    assert.equal(view.label, locale === "zh-CN" ? "未连接" : "Disconnected");
    assert.equal(view.auth, locale === "zh-CN" ? "Token 尚未验证" : "Token not verified");
    assert.equal(view.reason, "HTTP 401 <not HTML>"); assert.equal(view.origin, "http://127.0.0.1:43118");
  }
});

function target(document, parent = null) {
  const listeners = new Map();
  return {
    ownerDocument: document, parent, properties: {}, selectors: {},
    addEventListener(type, handler) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(handler); },
    removeEventListener(type, handler) { listeners.get(type)?.delete(handler); },
    emit(type, values = {}) { const event = { target: this, preventDefault() { this.prevented = true; }, ...values }; for (const handler of listeners.get(type) ?? []) handler(event); return event; },
    querySelector(selector) { return this.selectors[selector]; },
    matches() { return true; },
    contains(node) { for (let item = node; item; item = item.parent) if (item === this) return true; return false; },
    getBoundingClientRect() { return { left: -60, right: 240 }; },
    style: { setProperty() {} },
  };
}

test("one connection control supports hover/focus information, click-to-edit and safe dismissal", () => {
  const document = target(); document.documentElement = { clientWidth: 320 }; document.defaultView = target(document);
  const root = target(document); const button = target(document, root); const popup = target(document, root); const outside = target(document);
  root.selectors["#connection"] = button; root.selectors["#connection-info"] = popup; document.activeElement = outside;
  let edits = 0; let shows = 0;
  const control = createConnectionControl(root, { onEdit() { assert.equal(popup.hidden, true); edits += 1; }, onShow() { shows += 1; } });
  root.emit("pointerenter", { pointerType: "touch" }); assert.equal(popup.hidden, true);
  root.emit("pointerenter", { pointerType: "mouse" }); assert.equal(popup.hidden, false); assert.equal(document.activeElement, outside);
  root.emit("pointerleave", { pointerType: "mouse" }); assert.equal(popup.hidden, true);
  document.activeElement = button; button.emit("focus"); assert.equal(popup.hidden, false);
  root.emit("pointerleave", { pointerType: "mouse" }); assert.equal(popup.hidden, false);
  assert.equal(document.emit("keydown", { key: "Escape" }).prevented, true); assert.equal(popup.hidden, true);
  root.emit("pointerenter", { pointerType: "mouse" }); button.emit("click"); assert.equal(edits, 1);
  button.emit("focus"); document.emit("pointerdown", { target: outside }); assert.equal(popup.hidden, true);
  button.emit("focus"); document.emit("focusin", { target: outside }); assert.equal(popup.hidden, true);
  assert.ok(shows >= 4); control.dispose(); button.emit("click"); assert.equal(edits, 1);
});

test("markup exposes only one connection/Token action and a local SVG tab icon", async () => {
  const html = await readFile(new URL("../../src/web/index.html", import.meta.url), "utf8");
  assert.match(html, /<button id="connection"[^>]*aria-controls="token-dialog"[^>]*aria-describedby="connection-info"/);
  assert.doesNotMatch(html, /id="token-button"/);
  assert.match(html, /id="connection-info"[^>]*role="tooltip"/);
  assert.match(html, /rel="icon"[^>]*type="image\/svg\+xml"[^>]*href="\/ui\/favicon.svg"/);
  const icon = await readFile(new URL("../../src/web/favicon.svg", import.meta.url), "utf8");
  assert.match(icon, /viewBox="0 0 64 64"/); assert.doesNotMatch(icon, /<script|<image|<foreignObject|href=/i);
});
