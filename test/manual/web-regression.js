// Run this expression in the Chrome MCP fixture page after entering its token.
// It only accepts the dedicated QA port and the named, isolated fixture Goals.
(async () => {
  if (location.hostname !== "127.0.0.1" || location.port !== "43118") throw new Error("Only the isolated Chrome QA fixture on 43118 is allowed");
  const originalFetch = window.fetch;
  const results = [];
  const check = (condition, label) => { if (!condition) throw new Error(label); results.push(label); };
  const checkWidth = label => {
    // On mobile, overflow itself can enlarge innerWidth; use the layout viewport.
    const width = document.documentElement.clientWidth;
    check(document.documentElement.scrollWidth <= width && document.body.scrollWidth <= width, `${label} has no page-wide horizontal overflow`);
  };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(predicate) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) { if (predicate()) return; await delay(20); }
    throw new Error("Browser assertion timed out");
  }
  async function request(path, body) {
    const response = await originalFetch(path, { headers: { authorization: `Bearer ${sessionStorage.getItem("pi-work-token")}`, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw new Error(`Fixture request HTTP ${response.status}`);
    return response.json();
  }
  const goals = (await request("/api/v1/goals")).items;
  const processSlot = await request("/api/v1/process");
  const find = title => goals.find(goal => goal.title === title);
  const design = find("设计样例 · 尚未开始研究");
  const waiting = find("研究样例 · 等待回答");
  const paused = find("实现样例 · 已暂停");
  if (!design || !waiting || !paused || !design.workspacePath.startsWith("/tmp/pi-workbench-test-")) throw new Error("Not the isolated manual fixture");
  async function panel(goal, section) {
    location.hash = `#goals/${goal.id}/${section}`;
    await until(() => document.querySelector(".goal-section")?.dataset.goalId === goal.id && document.querySelector(".goal-section")?.dataset.section === section && document.querySelector("#goal-detail").getAttribute("aria-busy") === "false");
  }
  function input(selector, text) {
    const field = document.querySelector(selector);
    field.value = text; field.dispatchEvent(new Event("input", { bubbles: true }));
    return field;
  }
  function choose(menu, value) {
    document.querySelector(`#${menu}-button`).click();
    const popup = document.querySelector(`#${menu}-menu`);
    if (popup.hidden) throw new Error(`${menu} menu did not open`);
    popup.querySelector(`[data-menu-value="${value}"]`).click();
  }
  function checkHeader() {
    const centers = [...document.querySelectorAll('.topbar > .brand,.topbar > .primary-nav,.topbar > .top-actions')].map(node => { const box = node.getBoundingClientRect(); return box.top + box.height / 2; });
    check(Math.max(...centers) - Math.min(...centers) < 2, `${document.documentElement.lang} header stays on one line`);
    checkWidth("header");
  }
  try {
    check(document.querySelector('#connection').tagName === 'BUTTON' && !document.querySelector('#token-button') && document.querySelector('link[rel=icon]').href.endsWith('/ui/favicon.svg'), "one connection/Token button and a real tab icon are available");
    checkHeader();
    const validToken = sessionStorage.getItem('pi-work-token');
    let observedStream;
    const submitToken = value => {
      if (!document.querySelector('#token-dialog').open) document.querySelector('#connection').click();
      document.querySelector('#token-input').value = value;
      document.querySelector('#token-form').requestSubmit();
    };
    try {
      window.fetch = (url, options) => { if (String(url) === '/api/v1/events') observedStream = options.signal; return originalFetch(url, options); };
      submitToken(validToken);
      await until(() => observedStream && document.querySelector('#connection').classList.contains('online'));
      submitToken('invalid-isolated-browser-test');
      await until(() => document.querySelector('#token-dialog').open && document.querySelector('#connection').classList.contains('offline'));
      check(observedStream.aborted, "changing Token aborts the former authenticated event stream");
      check(['未连接','Disconnected'].includes(document.querySelector('#connection').textContent), "a rejected Token shows only Disconnected on the merged control");
      const info = document.querySelector('#connection-info').textContent;
      check(!info.includes(validToken) && !info.includes('invalid-isolated-browser-test') && document.querySelector('#connection-address').textContent === location.origin, "connection details identify the Controller without revealing either Token");
    } finally {
      window.fetch = originalFetch;
      submitToken(validToken);
      await until(() => document.querySelector('#connection').classList.contains('online') && !document.querySelector('#token-dialog').open);
    }
    check(document.querySelector('#connection-auth').textContent.includes('已验证') || document.querySelector('#connection-auth').textContent.includes('verified'), "the same merged control reconnects and reports successful local API validation");
    let endStream;
    try {
      window.fetch = (url, options) => String(url) === '/api/v1/events' ? Promise.resolve(new Response(new ReadableStream({ start(controller) { endStream = () => controller.close(); } }), { headers: { 'content-type': 'text/event-stream' } })) : originalFetch(url, options);
      submitToken(validToken);
      await until(() => endStream && document.querySelector('#connection').classList.contains('online'));
      window.fetch = originalFetch;
      endStream();
      await until(() => document.querySelector('#connection').classList.contains('offline'));
      check(['未连接','Disconnected'].includes(document.querySelector('#connection').textContent), "a closed event connection cannot leave a false Connected indicator");
      await until(() => document.querySelector('#connection').classList.contains('online'));
      check(true, "the status recovers after reconnecting the real authenticated event stream");
    } finally { window.fetch = originalFetch; }
    check(!document.querySelector('#theme-select') && document.querySelectorAll('.header-icon-button svg').length === 2, "theme and language use icon buttons rather than a native select");
    check(!document.querySelector('[data-view="approvals"]') && document.querySelectorAll('.primary-nav [data-view]').length === 3, "approvals are not a global primary tab");
    for (const section of ["core", "approvals", "status", "directions", "work", "logs"]) {
      await panel(waiting, section);
      check(document.querySelectorAll(".goal-section").length === 1 && document.querySelector("#goal-index").hidden, `only ${section} is mounted; Goal list hidden`);
      check(document.querySelectorAll("#goal-navigation [aria-current=page]").length === 1, `${section} has one selected navigation item`);
      checkWidth(section);
      const nav = document.querySelector('#goal-navigation');
      if (nav.scrollWidth > nav.clientWidth) {
        const bounds = nav.getBoundingClientRect();
        const active = nav.querySelector('[aria-current=page]').getBoundingClientRect();
        check(active.left >= bounds.left - 1 && active.right <= bounds.right + 1, `${section} stays visible inside the scrolling section navigation`);
      }
    }
    check(!!document.querySelector('.goal-sidebar #goal-identity') && !!document.querySelector('.goal-sidebar #back-to-goals'), "Goal title, metadata and Back live above the left navigation");
    if (innerWidth > 760) check(Math.abs(document.querySelector('#goal-detail').getBoundingClientRect().top - document.querySelector('.goal-sidebar').getBoundingClientRect().top) < 2, "no full-width Goal header displaces the right panel");
    check(document.querySelectorAll('#goal-navigation a')[1].dataset.goalSection === "approvals", "Goal approvals occupy section 02; other sections follow");
    const workLink = document.querySelector('[data-goal-section="work"]');
    workLink.focus(); workLink.click();
    await until(() => document.querySelector(".goal-section")?.dataset.section === "work");
    check(document.activeElement?.dataset.goalSection === "work", "section navigation preserves keyboard focus");
    await panel(design, "core");
    checkWidth("design editor");
    const draftSelector = "textarea[data-design-field=markdown]";
    const feedbackSelector = "textarea[data-design-field=feedback]";
    const draft = `${document.querySelector(draftSelector).value}\n\nUNSAVED Chrome regression draft`;
    input(draftSelector, draft); input(feedbackSelector, "UNSAVED Chrome regression feedback");
    await panel(waiting, "work"); await panel(design, "core");
    check(document.querySelector(draftSelector).value === draft && document.querySelector(feedbackSelector).value === "UNSAVED Chrome regression feedback", "unsaved draft and feedback survive changing Goals/panels");
    choose("locale", "en-US");
    await until(() => document.documentElement.lang === "en-US" && document.querySelector(draftSelector)?.value === draft);
    check(document.querySelector("#goal-navigation").textContent.includes("Work & history"), "Goal navigation translated to English");
    checkHeader();
    choose("locale", "zh-CN");
    await until(() => document.documentElement.lang === "zh-CN" && document.querySelector(draftSelector)?.value === draft);
    await delay(150);
    const focused = document.querySelector(feedbackSelector);
    focused.focus(); focused.setSelectionRange(2, 7);
    const before = document.querySelector(".goal-section");
    await request(`/api/v1/goals/${paused.id}/messages`, { type: "GOAL_FEEDBACK", content: "Chrome regression SSE refresh" });
    await until(() => document.querySelector(".goal-section") !== before && document.querySelector("#goal-detail").getAttribute("aria-busy") === "false");
    check(document.querySelector(draftSelector).value === draft && document.activeElement === document.querySelector(feedbackSelector) && document.activeElement.selectionStart === 2 && document.activeElement.selectionEnd === 7, "SSE refresh preserves dirty draft, feedback focus and selection");

    let release;
    let held = false;
    const hold = new Promise(resolve => { release = resolve; });
    window.fetch = async (url, options) => {
      if (String(url) === `/api/v1/goals/${waiting.id}`) { held = true; await hold; }
      return originalFetch(url, options);
    };
    location.hash = `#goals/${waiting.id}/work`;
    await until(() => held);
    await panel(paused, "status");
    release(); await delay(200); window.fetch = originalFetch;
    check(document.querySelector(".goal-section").dataset.goalId === paused.id && document.querySelector(".goal-section").dataset.section === "status", "late Goal response cannot overwrite a different Goal");
    check(document.querySelectorAll("#goal-detail button").length > 0 && ![...document.querySelectorAll("#goal-detail button")].some(button => button.textContent === "暂停任务") && document.querySelector("#goal-detail").textContent.includes("任务已停止"), "paused Goal has one resume path and a stop reason, no pause overlay");

    window.fetch = (url, options) => String(url) === `/api/v1/goals/${paused.id}/directions` ? Promise.resolve(new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Injected missing section record" } }), { status: 404 })) : originalFetch(url, options);
    location.hash = `#goals/${paused.id}/directions`;
    await until(() => document.querySelector("#goal-detail").querySelector(".error-text") && document.querySelector("#goal-detail").getAttribute("aria-busy") === "false");
    check(location.hash.includes(paused.id) && !document.querySelector("#goal-workspace").hidden, "missing section record never deletes or hides its Goal");
    window.fetch = originalFetch;
    document.querySelector("#toast .dismiss")?.click();
    await panel(paused, "core");
    check(document.querySelector(".core-body").textContent.includes("Deliver a verified local result."), "another panel remains usable after a section failure");

    let streamSignal;
    window.fetch = (url, options) => {
      if (String(url) === `/api/v1/goals/${waiting.id}/events`) streamSignal = options.signal;
      return originalFetch(url, options);
    };
    await panel(waiting, "logs");
    await until(() => streamSignal && document.querySelector(".goal-event button"));
    document.querySelector(".goal-event button").click();
    check(JSON.parse(document.querySelector("#detail-content").textContent).goalId === waiting.id, "Goal event details belong to selected Goal");
    document.querySelector('[data-close="detail-dialog"]').click();
    await panel(paused, "logs");
    await until(() => document.querySelector(".goal-event button"));
    check(streamSignal.aborted, "leaving logs aborts the previous Goal stream");
    document.querySelector(".goal-event button").click();
    check(JSON.parse(document.querySelector("#detail-content").textContent).goalId === paused.id, "switching Goal logs does not leak old events");
    document.querySelector('[data-close="detail-dialog"]').click();
    window.fetch = originalFetch;

    const allApprovals = (await request('/api/v1/approvals')).items;
    window.fetch = (url, options) => String(url) === `/api/v1/approvals?goalId=${waiting.id}` ? Promise.resolve(new Response(JSON.stringify({items:allApprovals}), {headers:{'content-type':'application/json'}})) : originalFetch(url, options);
    await panel(waiting, "approvals");
    check(document.querySelectorAll('[data-approval-goal]').length === 1 && document.querySelectorAll('.approval-card').length === allApprovals.filter(item => item.goalId === waiting.id).length && [...document.querySelectorAll('.approval-card')].every(card => card.textContent.includes(waiting.id)), "Goal approval panel excludes foreign records even in a mixed response");
    window.fetch = originalFetch;
    const expired = document.querySelector('details.approval-card');
    check(!!expired && !expired.open, "historical expired approval starts collapsed inside its Goal");
    expired.querySelector('summary').click();
    const expiredId = expired.dataset.approvalId;
    choose("locale", "en-US");
    await until(() => document.documentElement.lang === 'en-US' && document.querySelector('.panel-heading h2')?.textContent === 'Approvals' && document.querySelector('#goal-detail').getAttribute('aria-busy') === 'false');
    check(document.querySelector(`details[data-approval-id="${expiredId}"]`).open, "Goal approval disclosure survives translation and live rerender");
    choose("locale", "zh-CN");
    await until(() => document.documentElement.lang === 'zh-CN' && document.querySelector('.panel-heading h2')?.textContent === '审批' && document.querySelector('#goal-detail').getAttribute('aria-busy') === 'false');
    const denyReason = [...document.querySelectorAll('#approval-list button')].find(button => button.textContent === '拒绝并说明原因…');
    denyReason.click();
    check(document.querySelector('#approval-rejection-dialog').open && document.querySelector('#approval-rejection-scope').textContent.includes(waiting.id), "rejection dialog identifies the exact owning Goal");
    await panel(paused, "approvals");
    check(!document.querySelector('#approval-rejection-dialog').open && [...document.querySelectorAll('.approval-card')].every(card => card.textContent.includes(paused.id)), "changing Goal closes the old rejection dialog and isolates its records");
    await panel(design, "approvals");
    check(document.querySelectorAll('.approval-card').length === 0 && document.querySelector('#approval-list').textContent.includes('暂无审批记录'), "an approval-free Goal never inherits another Goal's requests");

    document.querySelector('[data-view="process"]').click();
    await until(() => location.hash === "#process");
    check(document.querySelectorAll("[data-process-goal]").length === 2 && document.querySelectorAll(".process-active").length === Number(processSlot.occupied), "current and historical processes grouped without duplicate active job");
    checkWidth("Process");
    document.querySelector('[data-view="system"]').click();
    await until(() => location.hash === "#system");
    const pendingCount = allApprovals.filter(item => item.status === 'PENDING').length;
    await until(() => Number(document.querySelector('[data-metric="pending-approvals"] strong')?.textContent) === pendingCount);
    check(document.querySelectorAll("#system-grid .metric").length === 9 && !!document.querySelector('#view-system a[href="/api/v1/openapi.yaml"]') && Number(document.querySelector('#system-approval-count').textContent) === pendingCount, "System owns the global pending badge and nine overview metrics");
    checkWidth("System");
    const goalLink = document.querySelector(`[data-pending-goal="${waiting.id}"]`);
    goalLink.click();
    await until(() => document.querySelector('.goal-section')?.dataset.goalId === waiting.id && document.querySelector('.goal-section')?.dataset.section === 'approvals');
    check([...document.querySelectorAll('.approval-card')].every(card => card.textContent.includes(waiting.id)), "System pending summary links directly to that Goal's approvals");
    location.hash = '#approvals';
    await until(() => location.hash === '#system' && document.querySelector('.view.active').id === 'view-system');
    check(!document.querySelector('#view-approvals'), "old global approval bookmarks redirect to System rather than a mixed approval page");

    await panel(design, "core");
    const themeDraft = document.querySelector(draftSelector);
    const draftValue = themeDraft.value;
    const selectTheme = preference => choose("theme", preference);
    const colors = {};
    for (const preference of ['dark','light','system']) {
      selectTheme(preference);
      colors[preference] = getComputedStyle(document.body).backgroundColor;
      const expected = preference === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' : preference;
      check(document.documentElement.dataset.colorScheme === expected && localStorage.getItem('pi-work-theme') === preference && document.querySelector(draftSelector) === themeDraft && themeDraft.value === draftValue && document.querySelector('#theme-menu').hidden && document.querySelector('#theme-menu [aria-checked=true]').dataset.menuValue === preference, `${preference} custom menu applies and persists without replacing unsaved input`);
    }
    check(colors.dark !== colors.light, 'light and dark provide distinct real page colors');
    document.querySelector('[data-view="goals"]').click();
    check(!document.querySelector("#goal-index").hidden && document.querySelector("#goal-workspace").hidden, "top Goals returns to full list rather than stale detail");
    checkWidth("Goal list");
    choose("locale", "en-US");
    await until(() => document.title === "Goals · Pi Workbench");
    check(document.title === "Goals · Pi Workbench", "primary view document title follows UI language");
    choose("locale", "zh-CN");
    return { passed: results.length, checks: results };
  } finally { window.fetch = originalFetch; }
})()
