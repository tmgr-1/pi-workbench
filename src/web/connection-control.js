import { positionHeaderPopup } from "./header-menus.js";

// Accept presence only, never a Token value: connection info must not expose it.
export function connectionPresentation({ error, origin, verifiedAt, hasToken }, { t, dateTime }) {
  const connected = error === null;
  return {
    connected, label: t(connected ? "已连接" : "未连接"), origin,
    auth: t(connected ? "本地 API 已验证" : hasToken ? "Token 尚未验证" : "尚未设置 Token"),
    verified: verifiedAt ? dateTime(verifiedAt) : t("尚无成功连接"),
    reason: connected ? "" : error,
  };
}

export function createConnectionControl(root, { onEdit, onShow = () => {} }) {
  const document = root.ownerDocument;
  const button = root.querySelector("#connection");
  const popup = root.querySelector("#connection-info");
  const listeners = [];
  const close = () => { popup.hidden = true; };
  function show() { onShow(); popup.hidden = false; positionHeaderPopup(popup); }
  function listen(target, type, handler) {
    target.addEventListener(type, handler);
    listeners.push(() => target.removeEventListener(type, handler));
  }
  listen(root, "pointerenter", event => { if (event.pointerType === "mouse") show(); });
  listen(root, "pointerleave", event => { if (event.pointerType === "mouse" && !root.contains(document.activeElement)) close(); });
  listen(button, "focus", () => { if (button.matches(":focus-visible")) show(); });
  listen(button, "click", () => { close(); onEdit(); });
  listen(document, "pointerdown", event => { if (!root.contains(event.target)) close(); });
  listen(document, "focusin", event => { if (!root.contains(event.target)) close(); });
  listen(document, "keydown", event => { if (event.key === "Escape" && !popup.hidden) { close(); event.preventDefault(); } });
  listen(document.defaultView, "resize", () => { if (!popup.hidden) positionHeaderPopup(popup); });
  close();
  return { close, dispose() { close(); for (const remove of listeners) remove(); } };
}
