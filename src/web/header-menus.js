// Page-owned menus: no native select UI, external icons, or network requests.
export function updateMenuSelection(popup, value) {
  for (const item of popup.querySelectorAll('[role="menuitemradio"]')) item.setAttribute("aria-checked", String(item.dataset.menuValue === value));
}

export function positionHeaderPopup(popup) {
  popup.style.setProperty("--menu-offset", "0px");
  const bounds = popup.getBoundingClientRect();
  const width = popup.ownerDocument.documentElement.clientWidth;
  const offset = bounds.left < 12 ? 12 - bounds.left : bounds.right > width - 12 ? width - 12 - bounds.right : 0;
  popup.style.setProperty("--menu-offset", `${offset}px`);
}

export function createHeaderMenus(container, { onSelect, onOpen = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const document = container.ownerDocument;
  const menus = [...container.querySelectorAll("[data-header-menu]")].map(root => ({
    root, trigger: root.querySelector('[aria-haspopup="menu"]'), popup: root.querySelector('[role="menu"]'),
    items: [...root.querySelectorAll('[role="menuitemradio"]')], pinned: false,
  }));
  let active = null;
  let leaveTimer = null;
  let tabTimer = null;
  const listeners = [];
  function listen(target, type, listener) {
    target.addEventListener(type, listener);
    listeners.push(() => target.removeEventListener(type, listener));
  }
  function cancelTimers() { clearTimer(leaveTimer); clearTimer(tabTimer); leaveTimer = tabTimer = null; }
  function close({ restoreFocus = false } = {}) {
    cancelTimers();
    if (!active) return;
    const menu = active;
    active = null;
    menu.popup.hidden = true;
    menu.trigger.setAttribute("aria-expanded", "false");
    menu.pinned = false;
    if (restoreFocus) menu.trigger.focus({ preventScroll: true });
  }
  function open(menu, { pinned = false, focus = null } = {}) {
    cancelTimers();
    if (active !== menu) close();
    onOpen();
    active = menu;
    menu.pinned = pinned;
    menu.popup.hidden = false;
    menu.trigger.setAttribute("aria-expanded", "true");
    positionHeaderPopup(menu.popup);
    if (focus !== null) {
      const selected = menu.items.find(item => item.getAttribute("aria-checked") === "true");
      (focus === "first" ? menu.items[0] : focus === "last" ? menu.items.at(-1) : selected ?? menu.items[0])?.focus({ preventScroll: true });
    }
  }
  for (const menu of menus) {
    menu.popup.hidden = true;
    menu.trigger.setAttribute("aria-expanded", "false");
    listen(menu.root, "pointerenter", event => {
      if (event.pointerType !== "mouse") return;
      cancelTimers();
      if (active !== menu) open(menu);
    });
    listen(menu.root, "pointerleave", event => {
      if (event.pointerType !== "mouse" || active !== menu || menu.pinned) return;
      leaveTimer = setTimer(() => { if (active === menu && !menu.pinned) close(); }, 180);
    });
    listen(menu.trigger, "click", () => {
      if (active === menu && menu.pinned) close();
      else open(menu, { pinned: true, focus: "selected" });
    });
    listen(menu.trigger, "keydown", event => {
      if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
      event.preventDefault();
      open(menu, { pinned: true, focus: event.key === "ArrowDown" ? "first" : "last" });
    });
    listen(menu.popup, "keydown", event => {
      const index = menu.items.indexOf(document.activeElement);
      const next = { ArrowDown: (index + 1) % menu.items.length, ArrowUp: (index - 1 + menu.items.length) % menu.items.length, Home: 0, End: menu.items.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      menu.pinned = true;
      menu.items[next].focus({ preventScroll: true });
    });
    listen(menu.root, "keydown", event => {
      // Let the browser move focus normally before hiding the focused item.
      if (event.key === "Tab" && active === menu) tabTimer = setTimer(() => { if (active === menu) close(); }, 0);
    });
    for (const item of menu.items) listen(item, "click", () => {
      close({ restoreFocus: true });
      onSelect(menu.root.dataset.headerMenu, item.dataset.menuValue);
    });
  }
  listen(document, "pointerdown", event => { if (active && !active.root.contains(event.target)) close(); });
  listen(document, "focusin", event => { if (active && !active.root.contains(event.target)) close(); });
  listen(document, "keydown", event => {
    if (event.key !== "Escape" || !active) return;
    event.preventDefault();
    close({ restoreFocus: active.root.contains(document.activeElement) });
  });
  listen(document.defaultView, "resize", () => { if (active) positionHeaderPopup(active.popup); });
  return { close, dispose() { close(); for (const remove of listeners) remove(); } };
}
