import { dateTime, enumLabel, errorMessage, getLocale, hasTranslation, selectLocale, setLocale, t, time } from "./i18n.js";
import { canDeleteGoal, deleteGoalFromUi } from "./goal-deletion.js";
import { expandedApprovalIds, nextApprovalExpiryDelay, renderApprovalCard } from "./approval-card.js";
import { goalDesignControls } from "./goal-design-controls.js";
import { approvalsForGoal, defaultGoalSection, goalHref, goalSectionPaths, goalSections, groupByGoal, parseRoute } from "./navigation.js";
import { createThemeController } from "./theme.js";
import { createHeaderMenus, updateMenuSelection } from "./header-menus.js";
import { connectionPresentation, createConnectionControl } from "./connection-control.js";

const state = {
  token: sessionStorage.getItem("pi-work-token") || "",
  locale: selectLocale(localStorage.getItem("pi-work-locale"), navigator.language),
  connectionError: "未连接",
  connectionVersion: 0,
  connectionVerifiedAt: null,
  goals: [],
  view: "goals",
  selectedGoalId: null,
  goalSection: null,
  goalsRenderVersion: 0,
  processRenderVersion: 0,
  systemRenderVersion: 0,
  approvals: [],
  process: null,
  lastEventId: "",
  eventAbort: null,
  toastTimer: null,
  lastToastError: null,
  goalRenderVersion: 0,
  refreshTimer: null,
  approvalExpiryTimer: null,
  rejectionApproval: null,
  approvalRenderVersion: 0,
  designEdits: new Map(),
  steerEdits: new Map(),
  events: [],
  deletedGoals: new Set(),
  goalEventAbort: null,
  goalEvents: [],
  goalLogId: null,
  goalLogStatus: "正在连接目标日志…",
  controlBusy: new Set(),
  steerBusy: new Set(),
};
setLocale(state.locale);

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const themeController = createThemeController({
  root: document.documentElement, storage: localStorage, media: matchMedia("(prefers-color-scheme: dark)"),
  onChange: preference => updateMenuSelection($("#theme-menu"), preference),
});
const headerMenus = createHeaderMenus($(".top-actions"), {
  onSelect: (menu, value) => menu === "theme" ? themeController.setPreference(value) : changeLocale(value),
  onOpen: () => connectionControl.close(),
});
const connectionControl = createConnectionControl($(".connection-control"), {
  onShow: () => headerMenus.close(),
  onEdit: () => { $("#token-input").value = ""; $("#token-dialog").showModal(); },
});

function renderConnection() {
  const error = state.connectionError === null ? null : state.connectionError instanceof Error ? errorMessage(state.connectionError) : t(state.connectionError);
  const view = connectionPresentation({ error, origin: location.origin, verifiedAt: state.connectionVerifiedAt, hasToken: Boolean(state.token) }, { t, dateTime });
  const button = $("#connection");
  button.textContent = view.label;
  button.classList.toggle("online", view.connected);
  button.classList.toggle("offline", !view.connected);
  $("#connection-address").textContent = view.origin;
  $("#connection-auth").textContent = view.auth;
  $("#connection-verified").textContent = view.verified;
  $("#connection-reason").textContent = view.reason;
  $("#connection-reason").hidden = !view.reason;
}

function element(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(options)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value ?? "";
    else if (key.startsWith("data-")) node.setAttribute(key, value);
    else node[key] = value;
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}

function badge(value) { return element("span", { class: `badge ${value}`, text: enumLabel(value) }); }
function code(value) { return element("code", { text: value ?? "—" }); }
const coreSources = { USER_EDITED: "用户编辑", USER_CREATED: "用户新建", USER_ACCEPTED_SUPERVISOR_CANDIDATE: "用户确认 AI 候选", SUPERVISOR_CANDIDATE: "AI 更新的草稿（尚未激活）" };
const sourceLabel = (source) => coreSources[source] ? t(coreSources[source]) : source;
const viewLabels = { goals: "Goals", process: "Process", system: "System" };

const staticText = [];
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
while (walker.nextNode()) {
  const node = walker.currentNode;
  const raw = node.nodeValue;
  const key = raw.trim();
  if (hasTranslation(key)) staticText.push({ node, key, prefix: raw.slice(0, raw.indexOf(key)), suffix: raw.slice(raw.indexOf(key) + key.length) });
}
const staticAttributes = [...document.querySelectorAll("[aria-label], [placeholder]")].flatMap((node) => ["aria-label", "placeholder"].filter((attribute) => hasTranslation(node.getAttribute(attribute))).map((attribute) => ({ node, attribute, key: node.getAttribute(attribute) })));
function translateStatic() {
  document.documentElement.lang = getLocale();
  for (const { node, key, prefix, suffix } of staticText) node.nodeValue = prefix + t(key) + suffix;
  for (const { node, attribute, key } of staticAttributes) node.setAttribute(attribute, t(key));
  updateMenuSelection($("#locale-menu"), getLocale());
  renderConnection();
}
translateStatic();

function openCoreEditor(goalId, markdown, source = "USER_EDITED") {
  const form = $("#core-form");
  form.elements.goalId.value = goalId;
  form.elements.markdown.value = markdown;
  form.elements.source.value = source;
  $("#core-source-note").textContent = t("版本来源：{source}。这是记录标签，不是文档模板。", { source: sourceLabel(source) });
  $("#core-dialog").showModal();
}

function toast(message, isError = false) {
  const target = $("#toast");
  state.lastToastError = message instanceof Error ? message : null;
  const modal = isError ? $$("dialog").find((dialog) => dialog.open) : null;
  const host = modal ?? document.body;
  if (target.parentElement !== host) {
    if (typeof target.hidePopover === "function" && target.matches(":popover-open")) target.hidePopover();
    host.append(target);
  }
  target.replaceChildren();
  if (message instanceof Error) {
    const dismiss = element("button", { class: "dismiss quiet", text: "×", type: "button" });
    dismiss.setAttribute("aria-label", t("关闭"));
    dismiss.addEventListener("click", () => { if (typeof target.hidePopover === "function" && target.matches(":popover-open")) target.hidePopover(); target.classList.remove("show", "error"); });
    target.append(dismiss);
    target.append(element("span", { text: errorMessage(message) }));
    const details = element("details");
    details.append(element("summary", { text: t("诊断详情") }), element("pre", { text: `${message.code || "ERROR"}: ${message.message}${message.details ? `\n${JSON.stringify(message.details, null, 2)}` : ""}` }));
    target.append(details);
  } else target.textContent = message;
  target.classList.toggle("error", isError);
  if (typeof target.showPopover === "function") {
    if (!target.matches(":popover-open")) target.showPopover();
  } else {
    target.classList.add("show");
  }
  clearTimeout(state.toastTimer);
  if (!(message instanceof Error)) state.toastTimer = setTimeout(() => {
    if (typeof target.hidePopover === "function" && target.matches(":popover-open")) target.hidePopover();
    target.classList.remove("show", "error");
  }, 4200);
}

async function api(path, options = {}) {
  const connectionVersion = state.connectionVersion;
  const headers = { accept: "application/json", ...(options.headers || {}) };
  if (state.token) headers.authorization = `Bearer ${state.token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.method && options.method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  const response = await fetch(path, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `HTTP ${response.status}`);
    error.code = payload?.error?.code;
    error.details = payload?.error?.details;
    if (error.code === "AUTH_REQUIRED" && connectionVersion === state.connectionVersion) { state.connectionError = error; renderConnection(); }
    throw error;
  }
  return payload;
}

async function connect() {
  const connectionVersion = ++state.connectionVersion;
  state.eventAbort?.abort(); state.eventAbort = null;
  state.goalEventAbort?.abort(); state.goalEventAbort = null;
  clearTimeout(state.refreshTimer);
  clearTimeout(state.approvalExpiryTimer);
  state.connectionError = "正在验证连接…";
  renderConnection();
  try {
    await api("/api/v1/health");
    if (!state.token) throw new Error(t("需要 API Token"));
    await refreshSystem();
    await Promise.all([loadGoals(), loadApprovals(), loadProcess()]);
    if (connectionVersion !== state.connectionVersion) return;
    state.connectionError = null;
    state.connectionVerifiedAt = new Date().toISOString();
    renderConnection();
    streamEvents();
  } catch (error) {
    if (connectionVersion !== state.connectionVersion) return;
    state.connectionError = state.token ? error : "需要 API Token";
    renderConnection();
    if (!state.token || error.code === "AUTH_REQUIRED") $("#token-dialog").showModal();
  }
}

async function mutate(path, body, headers = {}) {
  const value = await api(path, { method: "POST", body, headers });
  toast(t("操作已持久化"));
  return value;
}

function navigate(hash, replace = false) {
  if (replace) history.replaceState(null, "", hash);
  else if (location.hash !== hash) history.pushState(null, "", hash);
  applyRoute();
}

function renderGoalNavigation() {
  const nav = $("#goal-navigation");
  const focusedSection = nav.contains(document.activeElement) ? document.activeElement.dataset.goalSection : null;
  nav.replaceChildren(...goalSections.map((section, index) => {
    const link = element("a", { class: `section-link${section.id === state.goalSection ? " active" : ""}`, href: goalHref(state.selectedGoalId, section.id), "data-goal-section": section.id }, [element("span", { class: "section-number", text: String(index + 1).padStart(2, "0") }), element("span", { text: t(section.label) })]);
    if (section.id === "approvals") link.append(element("b", { class: "section-count", "data-goal-approval-count": "true", text: String(state.goals.find(goal => goal.id === state.selectedGoalId)?.pendingApprovalCount ?? 0) }));
    if (section.id === state.goalSection) link.setAttribute("aria-current", "page");
    return link;
  }));
  if (focusedSection) $(`[data-goal-section="${focusedSection}"]`, nav)?.focus({ preventScroll: true });
  // Mobile sections scroll horizontally. A different Goal/history entry must
  // reveal its active section without scrollIntoView moving the document.
  const active = $('[aria-current="page"]', nav);
  if (active && nav.scrollWidth > nav.clientWidth) {
    const bounds = nav.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.left < bounds.left) nav.scrollLeft -= bounds.left - item.left;
    else if (item.right > bounds.right) nav.scrollLeft += item.right - bounds.right;
  }
}

function renderGoalIdentity(goal) {
  const identifier = code(goal.id);
  identifier.title = goal.id;
  $("#goal-identity").replaceChildren(
    element("div", { class: "identity-title" }, [element("h1", { text: goal.title }), badge(goal.state)]),
    element("p", { text: t("目标版本 {revision} · Core Goal {core} · 状态文档 {goalState}", { revision: goal.revision, core: goal.activeCoreGoalRevision ?? "—", goalState: goal.latestGoalStateRevision ?? "—" }) }),
    identifier,
  );
  document.title = `${goal.title} · Pi Workbench`;
}

function applyRoute() {
  headerMenus.close();
  connectionControl.close();
  const route = parseRoute(location.hash);
  if (location.hash === "#approvals") history.replaceState(null, "", "#system");
  const goal = state.goals.find(item => item.id === route.goalId);
  const section = route.goalId ? route.section ?? defaultGoalSection(goal) : null;
  const changed = state.view !== route.view || state.selectedGoalId !== route.goalId || state.goalSection !== section;
  state.view = route.view;
  state.selectedGoalId = route.goalId;
  state.goalSection = section;
  $$(".nav-item[data-view]").forEach(item => {
    item.classList.toggle("active", item.dataset.view === route.view);
    if (item.dataset.view === route.view) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  $$(".view").forEach(item => item.classList.toggle("active", item.id === `view-${route.view}`));
  $("#goal-index").hidden = Boolean(route.goalId);
  $("#goal-workspace").hidden = !route.goalId;
  $("#main-content").classList.toggle("goal-open", Boolean(route.goalId));
  if (changed) {
    state.goalRenderVersion += 1;
    state.goalEventAbort?.abort();
    state.goalEventAbort = null;
    $("#goal-detail").replaceChildren(element("p", { class: "hint", text: t("正在加载…") }));
    $("#goal-detail").setAttribute("aria-busy", "false");
    $("#goal-identity").replaceChildren();
    if ($("#approval-rejection-dialog").open) $("#approval-rejection-dialog").close();
    state.rejectionApproval = null;
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  if (route.goalId) {
    renderGoalNavigation();
    if (goal) renderGoalIdentity(goal);
    if (state.token) renderGoal(route.goalId);
  } else {
    document.title = `${t(viewLabels[route.view])} · Pi Workbench`;
    if (!state.connectionError) {
      const refresh = { goals: loadGoals, process: async () => { await Promise.all([loadGoals(), loadProcess()]); }, system: async () => { await Promise.all([refreshSystem(), loadGoals(), loadApprovals()]); } }[route.view];
      refresh().catch(error => toast(error, true));
    }
  }
}

function selectGoal(goalId, section) {
  const goal = state.goals.find(item => item.id === goalId);
  navigate(goalHref(goalId, section ?? defaultGoalSection(goal)));
}

async function loadGoals() {
  const renderVersion = ++state.goalsRenderVersion;
  const payload = await api("/api/v1/goals");
  if (renderVersion !== state.goalsRenderVersion) return;
  state.goals = payload.items.filter(goal => !state.deletedGoals.has(goal.id));
  if (state.selectedGoalId && !state.goals.some(goal => goal.id === state.selectedGoalId)) clearDeletedGoal(state.selectedGoalId);
  const list = $("#goal-list");
  list.className = "goal-grid";
  list.replaceChildren();
  $("#goal-count").textContent = t("共 {count} 个目标 · 点击目标进入独立工作区", { count: state.goals.length });
  if (!state.goals.length) {
    list.className = "goal-grid empty-card";
    list.textContent = t("尚无 Goal。新建后，Supervisor 会先进行 Goal Design。");
  }
  for (const goal of state.goals) {
    const card = element("a", { class: "goal-card", href: goalHref(goal.id, defaultGoalSection(goal)), "data-goal-id": goal.id });
    card.append(element("div", { class: "row" }, [element("h3", { text: goal.title }), badge(goal.state)]));
    card.append(element("p", { class: "goal-summary", text: goal.initialPrompt.slice(0, 180) }));
    card.append(element("p", { class: "goal-path", text: goal.workspacePath }));
    const meta = element("div", { class: "goal-card-meta" }, [element("small", { text: t("rev {revision} · core {core}", { revision: goal.revision, core: goal.activeCoreGoalRevision ?? "—" }) })]);
    if (goal.pendingApprovalCount) meta.append(element("span", { class: "pending-count", text: t("{count} 项待审批", { count: goal.pendingApprovalCount }) }));
    card.append(meta);
    list.append(card);
  }
  renderApprovalSummary(); renderProcess();
  if (state.selectedGoalId) await renderGoal(state.selectedGoalId);
}

function clearDeletedGoal(goalId) {
  state.deletedGoals.add(goalId);
  state.goals = state.goals.filter(goal => goal.id !== goalId);
  state.approvals = state.approvals.filter(item => item.goalId !== goalId);
  if (state.process) state.process.history = state.process.history.filter(job => job.goalId !== goalId);
  state.designEdits.delete(goalId);
  state.steerEdits.delete(goalId);
  state.events = state.events.filter(event => event.goalId !== goalId);
  renderEvents();
  if (state.selectedGoalId !== goalId) return;
  navigate("#goals", true);
  toast(t("该目标已不存在，已返回目标列表。"));
}

function recordTable(headers, rows) {
  if (!rows.length) return element("p", { class: "empty-state compact-empty", text: t("暂无记录。") });
  const wrapper = element("div", { class: "table-scroll" });
  const table = element("table", { class: "records" });
  table.append(element("thead", {}, element("tr", {}, headers.map((header) => element("th", { text: header })))));
  const body = element("tbody");
  for (const row of rows) body.append(element("tr", {}, row.map((cell) => element("td", {}, cell instanceof Node ? cell : element("span", { text: cell ?? "—" })))));
  table.append(body);
  wrapper.append(table);
  return wrapper;
}

function showDetails(title, content) {
  $("#detail-title").textContent = title;
  $("#detail-content").textContent = content;
  $("#detail-dialog").showModal();
}

async function showCoreRevision(goalId, revision, editable = false) {
  const value = await api(`/api/v1/goals/${goalId}/core-goal/revisions/${revision}`);
  if (state.selectedGoalId !== goalId || state.goalSection !== "core") return;
  if (editable) {
    openCoreEditor(goalId, value.markdown);
  } else showDetails(t("Core Goal revision {revision}", { revision }), value.markdown);
}

async function saveDesignEdits(goalId, local) {
  if (!local.dirty) return local.baseRevision;
  const markdown = local.markdown;
  const saved = await mutate(`/api/v1/goals/${goalId}/design/draft`, { markdown }, { "if-match": `"${local.baseRevision}"` });
  local.baseRevision = saved.revision;
  local.dirty = local.markdown !== markdown;
  return saved.revision;
}

function goalDesignSection(goal, design) {
  const readOnly = goal.state !== "DESIGNING";
  let local = state.designEdits.get(goal.id);
  if (!local) { local = { markdown: design.draft.markdown, baseRevision: design.draft.revision, dirty: false, feedback: "" }; state.designEdits.set(goal.id, local); }
  if (readOnly || !local.dirty) { local.markdown = design.draft.markdown; local.baseRevision = design.draft.revision; local.dirty = false; }
  const controls = [];
  const syncControls = () => {
    const availability = goalDesignControls(design, local);
    for (const [button, action] of controls) button.disabled = availability[`${action}Disabled`];
  };
  const control = (button, action) => {
    button.dataset.designAction = action;
    controls.push([button, action]); syncControls();
    return button;
  };
  const performAction = async (action, callback) => {
    if (goalDesignControls(design, local)[`${action}Disabled`]) return;
    local.pendingAction = action; syncControls();
    try { await callback(); }
    catch (error) { toast(error, true); }
    finally {
      local.pendingAction = null;
      if (state.selectedGoalId === goal.id) await renderGoal(goal.id).catch(error => toast(error, true));
    }
  };
  const section = element("section", { class: "subsection design-box" });
  section.append(element("h2", { text: t(readOnly ? "Goal Design 历史与草稿" : "Goal Design · 与 AI 共同设计目标") }));
  section.append(element("p", { class: "hint", text: t(readOnly ? "设计阶段的草稿和对话在此保留为只读历史。研究阶段修改正式目标，请使用 Core Goal 新版本编辑。" : "先编辑或与 AI 多轮讨论 Core Goal。保存草稿不会开始执行；只有你确认完成设计后，才会保存正式版本并启动研究。") }));
  const statusNames = { QUEUED: "等待 AI 设计轮次", RUNNING: "AI 正在回复并修改草稿", STOPPING: "正在打断 AI，等待本轮退出", INTERRUPTED: "本轮 AI 已打断。草稿与对话已保留，重新发送后才会继续。", FAILED: "AI 设计失败，草稿与消息均已保留", READY: "可以继续讨论，或完成设计" };
  section.append(element("p", { class: `design-status${!readOnly && design.status === "FAILED" ? " error-text" : ""}`, text: t(readOnly ? "只读历史，不会再次调用设计 AI。" : statusNames[design.status]) }));
  if (!readOnly && design.error) {
    const problem = element("div", { class: "error-text" });
    problem.append(element("p", { text: design.error.code ? errorMessage(design.error) : t("请检查 Pi 模型和凭据后重试。") }));
    const details = element("details");
    details.append(element("summary", { text: t("诊断详情") }), element("pre", { text: `${design.error.code ?? "ERROR"}: ${design.error.message ?? ""}` }));
    problem.append(details);
    section.append(problem);
  }
  const layout = element("div", { class: "design-layout" });
  const draftPanel = element("div", { class: "design-draft" });
  const label = element("label", { text: t("当前 Core Goal Markdown · 草稿 revision {revision}", { revision: design.draft.revision }) });
  const draftInput = element("textarea", { rows: 18, value: local.markdown, readOnly, "data-design-field": "markdown" });
  // element() uses DOM properties; accessibility attributes need setAttribute.
  draftInput.setAttribute("aria-label", t("当前 Core Goal Markdown 草稿"));
  draftInput.addEventListener("input", () => { local.markdown = draftInput.value; local.dirty = true; });
  label.append(draftInput); draftPanel.append(label);
  const conflict = local.dirty && local.baseRevision !== design.draft.revision;
  if (conflict) draftPanel.append(element("p", { class: "error-text", text: t("AI 或另一个页面更新了草稿。你的未保存编辑仍在这里；不会被自动覆盖。请先加载最新草稿，再合并修改。") }));
  if (!readOnly) {
    const actions = element("div", { class: "button-row" });
    const save = element("button", { text: t("保存草稿"), class: "quiet" });
    save.addEventListener("click", async () => {
      save.disabled = true;
      try { await saveDesignEdits(goal.id, local); await renderGoal(goal.id); } catch (error) { toast(error, true); save.disabled = false; }
    });
    const reload = element("button", { text: t("加载最新草稿"), class: "quiet" });
    reload.addEventListener("click", async () => {
      if (local.dirty && !window.confirm(t("加载最新草稿会丢弃当前未保存的编辑。请先复制需要保留的内容。继续？"))) return;
      local.dirty = false; await renderGoal(goal.id);
    });
    const complete = control(element("button", { text: t("完成设计并开始研究"), class: "primary" }), "complete");
    complete.addEventListener("click", async () => {
      if (goalDesignControls(design, local).completeDisabled) return;
      if (!window.confirm(t("将当前草稿保存为不可变的正式 Core Goal 并激活。此后 AI 会开始研究、实施和验证。确认目标、范围和验收条件已明确？"))) return;
      await performAction("complete", async () => {
        const revision = await saveDesignEdits(goal.id, local);
        const current = await api(`/api/v1/goals/${goal.id}`);
        await mutate(`/api/v1/goals/${goal.id}/design/complete`, { expectedDraftRevision: revision }, { "if-match": `"${current.revision}"` });
        await loadGoals();
      });
    });
    actions.append(save, reload, complete); draftPanel.append(actions);
  }
  layout.append(draftPanel);
  const chatPanel = element("div", { class: "design-chat" });
  chatPanel.append(element("h3", { text: t("设计对话") }));
  const turns = [{ role: t("你 · 初始目标"), content: goal.initialPrompt, at: goal.createdAt }];
  for (const message of design.messages.filter((message) => message.type === "GOAL_FEEDBACK")) turns.push({ role: t("你"), content: message.content, at: message.createdAt, note: t(message.state === "PROCESSED" ? "AI 已处理" : readOnly ? "未处理（设计已结束，不再排队）" : design.status === "INTERRUPTED" ? "本轮已打断，等待你重新发送后再处理" : "等待下一轮 AI 处理") });
  for (const cycle of design.cycles) if (cycle.decision) turns.push({ role: "AI", content: cycle.decision.assistantMessage ?? cycle.decision.markdown, at: cycle.decision.createdAt ?? cycle.updatedAt, note: t(cycle.decision.markdown ? cycle.decision.draftApplied === false ? "候选已保留，但未覆盖你修改的草稿" : "已更新 Core Goal 草稿" : "本轮只反馈或提问，草稿保持不变"), suggestion: cycle.decision.draftApplied === false ? cycle.decision.markdown : null });
  turns.sort((left, right) => left.at.localeCompare(right.at));
  const history = element("div", { class: "chat-history", "data-chat-history": "true" });
  for (const turn of turns) {
    const bubble = element("article", { class: `chat-turn${turn.role === "AI" ? " assistant" : ""}` });
    bubble.append(element("strong", { text: turn.role }), element("pre", { text: turn.content ?? "" }));
    if (turn.note) bubble.append(element("small", { text: turn.note }));
    if (turn.suggestion && !readOnly) {
      const apply = element("button", { class: "quiet compact", text: t("采用此 AI 候选") });
      apply.addEventListener("click", async () => {
        if (!window.confirm(t("用此候选替换当前草稿？当前未保存编辑不会合并，请先复制需要保留的内容。"))) return;
        try {
          await mutate(`/api/v1/goals/${goal.id}/design/draft`, { markdown: turn.suggestion }, { "if-match": `"${design.draft.revision}"` });
          local.dirty = false; await renderGoal(goal.id);
        } catch (error) { toast(error, true); }
      });
      bubble.append(apply);
    }
    history.append(bubble);
  }
  chatPanel.append(history);
  if (!readOnly) {
    const form = element("form", { class: "inline-form" });
    const input = element("textarea", { rows: 4, value: local.feedback, placeholder: t("告诉 AI 要修改的范围、约束、验收条件，或回答它的问题"), required: true, "data-design-field": "feedback" });
    input.setAttribute("aria-label", t("给 Goal Design AI 发消息"));
    input.addEventListener("input", () => { local.feedback = input.value; });
    const send = control(element("button", { class: "primary", type: "submit", text: t("发送给 AI 并更新草稿") }), "send");
    const interrupt = control(element("button", { class: "danger", type: "button", text: t(design.status === "STOPPING" ? "正在打断 AI…" : "打断 AI 思考和编辑") }), "interrupt");
    interrupt.addEventListener("click", () => performAction("interrupt", () => mutate(`/api/v1/goals/${goal.id}/design/interrupt`, { jobId: design.activeJobId })));
    form.append(input, element("div", { class: "button-row" }, [send, interrupt]));
    form.append(element("p", { class: "hint", text: t("AI 回复前不能再次发送，但可以继续编辑输入。打断会保留草稿与对话，不自动重试，也不会开始研究。") }));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const content = input.value;
      await performAction("send", async () => {
        await saveDesignEdits(goal.id, local);
        await mutate(`/api/v1/goals/${goal.id}/messages`, { type: "GOAL_FEEDBACK", content });
        if (local.feedback === content) local.feedback = "";
      });
    });
    chatPanel.append(form);
    if (["FAILED", "INTERRUPTED"].includes(design.status)) {
      const retry = control(element("button", { class: "quiet", text: t("重试 AI 设计") }), "retry");
      retry.addEventListener("click", async () => {
        await performAction("retry", async () => { await saveDesignEdits(goal.id, local); await mutate(`/api/v1/goals/${goal.id}/messages`, { type: "GOAL_FEEDBACK", content: "请根据当前草稿和之前的反馈重试本轮设计。" }); });
      });
      chatPanel.append(retry);
    }
  }
  layout.append(chatPanel); section.append(layout);
  return section;
}

async function showWorkItem(workItemId) {
  const origin = location.hash;
  const item = await api(`/api/v1/work-items/${workItemId}`);
  const [handoff, contexts] = await Promise.all([
    api(`/api/v1/work-items/${workItemId}/handoff`).catch((error) => error.code === "HANDOFF_NOT_READY" ? null : Promise.reject(error)),
    api(`/api/v1/goals/${item.goalId}/contexts`),
  ]);
  const related = contexts.items.filter((context) => context.workItemId === workItemId);
  if (location.hash !== origin) return;
  const lines = [
    `ID: ${item.id}`,
    `${t("Role")}: ${enumLabel(item.role)}`,
    `${t("State")}: ${enumLabel(item.state)}`,
    `${t("Session")}: ${item.sessionId}`,
    `${t("Permission snapshot")}: ${item.permissionSnapshotId}`,
    `${t("Budget")}: ${JSON.stringify(item.budget)}`,
    "",
    t("BRIEF"),
    JSON.stringify(item.brief, null, 2),
    "",
    t("HANDOFF"),
    handoff ? JSON.stringify(handoff, null, 2) : t("尚未发布。"),
    "",
    t("CONTEXT REFS"),
    related.length ? related.map((context) => `${context.id} [${enumLabel(context.kind)}] ${context.title}\n${context.summary}\nsha256=${context.sha256}`).join("\n\n") : t("无。"),
  ];
  showDetails(`Work Item ${workItemId}`, lines.join("\n"));
}

async function renderGoal(goalId) {
  if (state.view !== "goals" || state.selectedGoalId !== goalId) return;
  const section = state.goalSection;
  const renderVersion = ++state.goalRenderVersion;
  const current = () => renderVersion === state.goalRenderVersion && goalId === state.selectedGoalId && section === state.goalSection && state.view === "goals";
  $("#goal-detail").setAttribute("aria-busy", "true");
  try { await renderGoalPanel(goalId, section, current); }
  catch (error) {
    if (!current()) return;
    const retry = element("button", { class: "quiet", text: t("重试加载") });
    retry.addEventListener("click", () => renderGoal(goalId));
    $("#goal-detail").replaceChildren(element("p", { class: "error-text", text: errorMessage(error) }), retry);
    toast(error, true);
  } finally { if (current()) $("#goal-detail").setAttribute("aria-busy", "false"); }
}

async function renderGoalPanel(goalId, section, current) {
  const summary = await api(`/api/v1/goals/${goalId}`).catch(error => {
    if (!current()) return null;
    if (error.code === "NOT_FOUND") { clearDeletedGoal(goalId); return null; }
    throw error;
  });
  if (!summary || !current()) return;
  if (!parseRoute(location.hash).section && !summary.cleanupPending) {
    navigate(goalHref(goalId, defaultGoalSection(summary)), true);
    return;
  }
  const paths = summary.cleanupPending ? {} : goalSectionPaths(goalId, section);
  if (!summary.cleanupPending && section === "status" && summary.latestGoalStateRevision) paths.goalState = `/api/v1/goals/${goalId}/goal-state`;
  const payload = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => [key, await api(path)])));
  const goal = summary;
  const { revisions = { items: [] }, directions = { items: [] }, workItems = { items: [] }, design, contexts = { items: [] }, system, messages = { items: [] }, cycles = { items: [] }, goalState, processes, approvals } = payload;
  if (!current()) return;
  if (section === "status" && goal.state === "WAITING_HUMAN" && !goal.stopReason) {
    const cycles = await api(`/api/v1/goals/${goalId}/cycles`);
    const cycle = cycles.items.filter((item) => ["ASK_HUMAN", "PROPOSE_SATISFIED", "PROPOSE_ABANDON"].includes(item.decision?.decision)).at(-1);
    if (cycle) goal.stopReason = { type: cycle.decision.decision, message: cycle.decision.humanRequest ?? "", cycleId: cycle.id, at: cycle.decision.committedAt ?? cycle.updatedAt };
  }
  const activeRevision = !summary.cleanupPending && section === "core" && goal.activeCoreGoalRevision ? await api(`/api/v1/goals/${goalId}/core-goal/revisions/${goal.activeCoreGoalRevision}`) : null;
  if (!current()) return;
  const targetPanel = $("#goal-detail");
  const focused = document.activeElement;
  const focus = targetPanel.contains(focused) && focused.matches("textarea[data-design-field],textarea[data-goal-steer]") ? { selector: focused.matches("[data-design-field]") ? `textarea[data-design-field="${focused.dataset.designField}"]` : "textarea[data-goal-steer]", start: focused.selectionStart, end: focused.selectionEnd, scrollTop: focused.scrollTop } : null;
  const chatScroll = $("[data-chat-history]", targetPanel)?.scrollTop;
  const panel = element("div", { class: "goal-section", "data-section": section, "data-goal-id": goalId });
  const definition = goalSections.find(item => item.id === section);
  panel.append(element("div", { class: "panel-heading" }, [element("h2", { text: t(definition.label) }), element("p", { text: t(definition.description) })]));
  const buttons = element("div", { class: "button-row" });
  if ((section === "status" || goal.cleanupPending) && canDeleteGoal(goal)) {
    const remove = element("button", { class: "danger", text: t("永久删除目标及文件"), "data-delete-goal": goal.id });
    remove.addEventListener("click", () => deleteGoalFromUi(goal, {
      confirm: message => window.confirm(message), request: api, t,
      setBusy: busy => { remove.disabled = busy; },
      onError: async error => { toast(error, true); await loadGoals(); },
      onDeleted: async () => {
        clearDeletedGoal(goal.id);
        await Promise.all([loadGoals(), loadApprovals(), loadProcess(), refreshSystem()]);
        toast(t("目标及其内部数据已删除；项目外文件未改动。"));
      },
    }));
    buttons.append(remove);
  }
  if (section === "core" && !["DESIGNING", "ABANDONED"].includes(goal.state)) {
    const coreButton = element("button", { text: t("编辑 Core Goal（保存新版本）") });
    coreButton.addEventListener("click", async () => {
      try {
        const revision = goal.activeCoreGoalRevision ?? revisions.items.at(-1)?.revision;
        const value = revision ? await api(`/api/v1/goals/${goal.id}/core-goal/revisions/${revision}`) : design.draft;
        if (state.selectedGoalId !== goal.id || state.goalSection !== "core") return;
        openCoreEditor(goal.id, value.markdown);
      } catch (error) { toast(error, true); }
    });
    buttons.append(coreButton);
  }
  const actionsByState = {
    DESIGNING: ["abandon"],
    ACTIVE: ["pause", "abort", "abandon"],
    WAITING_HUMAN: ["resume", "abort", "abandon"],
    PAUSED: ["resume", "abort", "abandon"],
    DORMANT: ["reopen", "abandon"],
    SATISFIED: ["reopen", "abandon"],
    NEEDS_REVIEW: ["reopen", "pause", "abandon"],
    ABANDONED: [],
  };
  const actions = section === "status" ? actionsByState[goal.state] ?? [] : [];
  const actionLabels = { pause: "暂停任务", resume: "恢复任务", abort: "中止并请求复核", abandon: "永久放弃 Goal", reopen: "重新开启" };
  for (const action of actions) {
    const button = element("button", { text: t(actionLabels[action]), class: action === "abandon" ? "danger" : "quiet" });
    button.disabled = state.controlBusy.has(goalId);
    button.addEventListener("click", async () => {
      if (state.controlBusy.has(goalId)) return;
      if (action === "abandon" && !window.confirm(t("永久放弃此 Goal？这不是完成设计或暂停。放弃后不可恢复执行，但已保存的草稿、对话和产物会保留，工作区仍归此 Goal 所有。未保存的编辑不会写入历史。"))) return;
      const body = { action, reason: action === "pause" ? "user-paused" : "Web UI control" };
      if (action === "resume" && goal.state === "WAITING_HUMAN" && goal.stopReason?.type !== "ASK_HUMAN") {
        if (!window.confirm(t(goal.stopReason ? "AI 建议结束这个 Goal。确定忽略本次建议、继续研究吗？" : "旧记录缺少停止原因。请确认已检查历史，再继续研究？"))) return;
        body.decision = "continue";
      }
      if (action === "resume") {
        const interrupted = workItems.items.find((item) => item.id === goal.activeWorkItemId && item.state === "NEEDS_REVIEW");
        if (interrupted) {
          if (!window.confirm(t("Work Item {id} 中断且没有 Handoff。请先查看该 Work Item 和恢复记录；确认你已人工复核其副作用，再恢复任务？", { id: interrupted.id }))) return;
          body.reviewedRecoveryWorkItemId = interrupted.id;
        }
      }
      state.controlBusy.add(goalId); button.disabled = true;
      try { await mutate(`/api/v1/goals/${goal.id}/control`, body, { "if-match": `\"${goal.revision}\"` }); }
      catch (error) { toast(error, true); }
      finally { state.controlBusy.delete(goalId); await loadGoals(); }
    });
    buttons.append(button);
  }
  if (buttons.childElementCount) panel.append(buttons);
  if (goal.cleanupPending) {
    panel.append(element("p", { class: "error-text", text: t("上次清理未完成，部分文件可能已删除。排除错误后，可再次点击删除继续清理；不要在原路径放入新项目。") }), code(goal.workspacePath));
    renderGoalIdentity(goal); targetPanel.replaceChildren(panel);
    return;
  }
  if (section === "status" && ["PAUSED", "WAITING_HUMAN"].includes(goal.state)) {
    const stopping = system.agentSlot.occupied && system.agentSlot.goalId === goal.id;
    const reason = goal.stopReason;
    const stop = element("section", { class: "subsection stop-panel" });
    stop.append(element("h2", { text: t(stopping ? "正在停止" : "任务已停止") }));
    stop.append(element("p", { text: goal.state === "PAUSED"
      ? reason?.message && !["user-paused", "Web UI control"].includes(reason.message) ? t("你主动暂停：{reason}", { reason: reason.message }) : t("你主动暂停了任务。")
      : reason?.type === "ASK_HUMAN" ? t("等待你回答：{question}", { question: reason.message || t("AI 提出了一个问题，请查看最新对话。") })
        : reason?.type === "PROPOSE_SATISFIED" ? t("AI 建议完成：{reason}", { reason: reason.message || t("请决定是否继续研究。") })
          : reason?.type === "PROPOSE_ABANDON" ? t("AI 建议放弃：{reason}", { reason: reason.message || t("请决定是否继续研究。") })
            : t("等待你处理 AI 的问题或建议。") }));
    if (system.processSlot.job?.goalId === goal.id && system.processSlot.occupied) stop.append(element("p", { text: t("注意：独立的 Managed Process {id} 仍在运行。", { id: system.processSlot.job.id }) }));
    panel.append(stop);
  }
  if (design?.workspaceConflict) panel.append(element("p", { class: "error-text", text: t("历史数据中的工作区与 Goal“{title}”重叠，不能开始研究。现有文件未移动；请在独立子目录创建新 Goal 并复制已确认的草稿。", { title: design.workspaceConflict.title }) }));
  if (section === "status") {
    if (goal.state === "ABANDONED") panel.append(element("p", { class: "hint", text: t("此目标已放弃，历史和项目文件仍保留。可点击“永久删除目标及文件”彻底清理，删除后该工作区路径可重新使用。") }));
    panel.append(element("dl", { class: "goal-facts" }, [
      element("dt", { text: t("State") }), element("dd", {}, badge(goal.state)),
      element("dt", { text: t("Workspace") }), element("dd", {}, code(goal.workspacePath)),
      element("dt", { text: t("当前工作项") }), element("dd", {}, goal.activeWorkItemId ? element("a", { class: "back-link", href: goalHref(goal.id, "work"), text: goal.activeWorkItemId }) : t("none")),
      element("dt", { text: t("待审批") }), element("dd", {}, element("a", { class: "back-link", href: goalHref(goal.id, "approvals"), text: String(goal.pendingApprovalCount) })),
    ]));
    if (goal.state === "DESIGNING") panel.append(element("p", {}, element("a", { class: "back-link", href: goalHref(goal.id, "core"), text: t("前往 Core Goal，讨论并完成目标设计 →") })));
  }

  if (goalState) {
    const stateSection = element("section", { class: "subsection" });
    stateSection.append(element("div", { class: "subhead" }, [element("h2", { text: t("Goal State") }), element("span", { text: t("revision {revision}", { revision: goalState.revision }) })]));
    stateSection.append(element("pre", { class: "markdown-preview", text: goalState.markdown }));
    panel.append(stateSection);
  }

  if (section === "core") {
    if (activeRevision) panel.append(element("section", { class: "subsection" }, [element("h3", { text: t("当前生效的 Core Goal · 版本 {revision}", { revision: activeRevision.revision }) }), element("pre", { class: "markdown-preview core-body", text: activeRevision.markdown })]));
    if (goal.state === "DESIGNING" || !activeRevision) panel.append(goalDesignSection(goal, design));
    else {
      const history = element("details", { class: "subsection", "data-disclosure": "design-history" });
      history.append(element("summary", { text: t("查看 Goal Design 对话与定稿历史") }), goalDesignSection(goal, design));
      panel.append(history);
    }
    const initial = element("details", { class: "subsection", "data-disclosure": "initial-goal" });
    initial.append(element("summary", { text: t("初始目标、背景与工作区") }), element("pre", { class: "markdown-preview", text: `${t("Initial prompt")}\n\n${goal.initialPrompt}\n\n${t("Background")}\n\n${goal.background || "—"}\n\n${t("Workspace")}\n\n${goal.workspacePath}` }));
    panel.append(initial);
  }

  if (section === "status" && goal.state !== "DESIGNING" && !["SATISFIED", "ABANDONED"].includes(goal.state)) {
    const steer = element("section", { class: "subsection design-box" });
    const answering = goal.state === "WAITING_HUMAN" && goal.stopReason?.type === "ASK_HUMAN";
    steer.append(element("h2", { text: t(answering ? "回答当前问题" : goal.activeWorkItemId ? "Steer 当前 Worker" : "给 Supervisor 留言") }));
    const form = element("form", { class: "inline-form" });
    const input = element("textarea", { rows: 3, value: state.steerEdits.get(goal.id) ?? "", placeholder: t(answering ? "请回答上方的 AI 问题，然后点击恢复任务" : "说明行为变更、约束或需要复核的事项"), required: true, "data-goal-steer": goal.id });
    input.addEventListener("input", () => state.steerEdits.set(goal.id, input.value));
    input.setAttribute("aria-label", t(answering ? "回答当前问题" : "给 Supervisor 留言"));
    const button = element("button", { class: "quiet", disabled: state.steerBusy.has(goal.id), text: t(answering ? "保存回答" : "持久化并投递") });
    form.append(input, button);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (state.steerBusy.has(goal.id)) return;
      const content = input.value;
      state.steerBusy.add(goal.id); button.disabled = true;
      try {
        await mutate(`/api/v1/goals/${goal.id}/messages`, { type: answering ? "GOAL_FEEDBACK" : goal.activeWorkItemId ? "STEER_CURRENT" : "GOAL_FEEDBACK", content, targetWorkItemId: answering ? null : goal.activeWorkItemId, ...(answering ? { replyToCycleId: goal.stopReason.cycleId } : {}) });
        if (state.steerEdits.get(goal.id) === content) state.steerEdits.delete(goal.id);
      } catch (error) { toast(error, true); }
      finally { state.steerBusy.delete(goal.id); await renderGoal(goal.id); }
    });
    steer.append(form);
    panel.append(steer);
  }

  if (section === "core") {
    const core = element("section", { class: "subsection" });
    core.append(element("div", { class: "subhead" }, [element("h2", { text: t("Core Goal revisions") }), element("span", { text: t("active: {revision}", { revision: goal.activeCoreGoalRevision ?? t("none") }) })]));
    core.append(recordTable([t("Revision"), t("Source"), "SHA-256", t("Action")], revisions.items.map((revision) => {
      const actions = element("div", { class: "table-actions" });
      const view = element("button", { text: t("查看"), class: "quiet compact" });
      view.addEventListener("click", () => showCoreRevision(goal.id, revision.revision));
      const edit = element("button", { text: t("基于此版编辑"), class: "quiet compact" });
      edit.addEventListener("click", () => showCoreRevision(goal.id, revision.revision, true));
      actions.append(view);
      if (goal.state !== "ABANDONED") actions.append(edit);
      if (revision.active) actions.append(badge("ACTIVE"));
      else if (goal.state !== "ABANDONED") {
        const activate = element("button", { text: t(goal.state === "DESIGNING" ? "激活此版并开始研究" : "激活"), class: "compact" });
        activate.addEventListener("click", async () => { await mutate(`/api/v1/goals/${goal.id}/core-goal/revisions/${revision.revision}/activate`, { expectedSha256: revision.sha256 }, { "if-match": `\"${goal.revision}\"` }); await loadGoals(); });
        actions.append(activate);
      }
      return [String(revision.revision), sourceLabel(revision.source), code(revision.sha256), actions];
    })));
    panel.append(core);
  }

  if (section === "directions") {
    const directionSection = element("section", { class: "subsection" });
    directionSection.append(element("h2", { text: t("Directions") }));
    directionSection.append(recordTable(["#", t("State"), t("Intent"), t("Failures"), t("Details")], directions.items.map((direction) => {
      const details = element("button", { class: "quiet compact", text: t("查看") });
      details.addEventListener("click", () => showDetails(`${t("Directions")} #${direction.sequence}`, JSON.stringify(direction, null, 2)));
      return [String(direction.sequence), badge(direction.status), direction.intent, `${direction.failureCount}/${direction.maxFailures}`, details];
    })));
    panel.append(directionSection);
    panel.append(cycleHistory(cycles.items.filter(cycle => cycle.draft?.direction || cycle.decision?.directionUpdate), t("方向修订历史")));
  }

  if (section === "work") {
    const workSection = element("section", { class: "subsection" });
    workSection.append(element("h2", { text: t("Work Items") }));
    workSection.append(recordTable([t("Role"), t("State"), t("Purpose"), t("Details")], workItems.items.map((item) => {
      const details = element("button", { class: "quiet compact", text: item.id });
      details.addEventListener("click", () => showWorkItem(item.id));
      return [enumLabel(item.role), badge(item.state), item.purpose, details];
    })));
    panel.append(workSection);

    const contextSection = element("section", { class: "subsection" });
    contextSection.append(element("h2", { text: t("Context Refs ({count})", { count: contexts.items.length }) }));
    contextSection.append(recordTable([t("Kind"), t("Title / summary"), t("Bytes"), "ID"], contexts.items.map((context) => {
      const open = element("button", { class: "quiet compact", text: context.id });
      open.addEventListener("click", async () => {
        const body = await api(`/api/v1/contexts/${context.id}/content?maxBytes=131072`);
        if (state.selectedGoalId !== goal.id || state.goalSection !== "work") return;
        showDetails(`${context.title} · ${context.id}`, `${context.summary}\nsha256=${context.sha256}\n\n${body.content}${body.truncated ? `\n\n${t("[truncated; nextOffset={offset}]", { offset: body.nextOffset })}` : ""}`);
      });
      return [enumLabel(context.kind), `${context.title}\n${context.summary}`, String(context.byteLength), open];
    })));
    panel.append(contextSection);
    panel.append(cycleHistory(cycles.items, t("Supervisor 规划与复核历史")));
  }

  if (section === "status") {
    const messageSection = element("section", { class: "subsection" });
    messageSection.append(element("h2", { text: t("User messages ({count})", { count: messages.items.length }) }));
    messageSection.append(recordTable([t("Type"), t("State"), t("Content"), t("Created")], messages.items.slice().reverse().map((message) => [enumLabel(message.type), badge(message.state), message.content, dateTime(message.createdAt)])));
    panel.append(messageSection);
  }
  if (section === "approvals") panel.append(goalApprovalSection(goal, approvals.items, expandedApprovalIds(targetPanel)));
  if (section === "logs") {
    const logs = element("section", { class: "subsection" });
    logs.append(element("h3", { text: t("目标事件日志") }), element("p", { class: "hint", text: t("显示此目标最近 200 条事件；点击事件查看原始详情。进程输出可分别读取 stdout 和 stderr。") }), element("p", { class: "hint", id: "goal-log-status" }), element("div", { class: "event-list", id: "goal-event-list" }));
    panel.append(logs, processLogTable(processes.items.filter(job => job.goalId === goal.id)));
  }
  const expanded = new Set($$("details[data-disclosure][open]", targetPanel).map(item => item.dataset.disclosure));
  for (const disclosure of $$("details[data-disclosure]", panel)) disclosure.open = expanded.has(disclosure.dataset.disclosure);
  renderGoalIdentity(goal);
  const approvalCount = $("[data-goal-approval-count]");
  if (approvalCount) approvalCount.textContent = String(section === "approvals" ? approvalsForGoal(approvals.items, goal.id).filter(item => item.status === "PENDING").length : goal.pendingApprovalCount);
  targetPanel.replaceChildren(panel);
  if (section === "logs") {
    renderGoalEvents();
    if (!state.goalEventAbort) streamGoalEvents(goal.id);
  }
  if (focus) {
    const target = $(focus.selector, panel);
    target?.focus({ preventScroll: true }); target?.setSelectionRange(focus.start, focus.end);
    if (target) target.scrollTop = focus.scrollTop;
  }
  if (chatScroll !== undefined && $("[data-chat-history]", panel)) $("[data-chat-history]", panel).scrollTop = chatScroll;
}

async function loadApprovals() {
  const renderVersion = ++state.approvalRenderVersion;
  const payload = await api("/api/v1/approvals");
  if (renderVersion !== state.approvalRenderVersion) return;
  clearTimeout(state.approvalExpiryTimer);
  const expiryDelay = nextApprovalExpiryDelay(payload.items);
  state.approvalExpiryTimer = expiryDelay === null ? null : setTimeout(() => loadApprovals().catch(error => toast(error, true)), expiryDelay);
  state.approvals = payload.items.filter(item => !state.deletedGoals.has(item.goalId));
  renderApprovalSummary();
  if (state.selectedGoalId && state.goalSection === "approvals") await renderGoal(state.selectedGoalId);
}

function goalGroupHeader(group, summary) {
  const identity = element("div", {}, [element("h2", {}, group.goal ? element("a", { class: "goal-title-link", href: goalHref(group.goalId, defaultGoalSection(group.goal)), text: group.goal.title }) : group.goalId ?? t("未关联目标"))]);
  if (group.goalId) identity.append(code(group.goalId));
  const header = element("header", { class: "group-heading" }, [identity, element("span", { class: "hint", text: summary })]);
  return header;
}

function renderApprovalSummary() {
  const pending = state.approvals.filter(item => item.status === "PENDING");
  $("#system-approval-count").textContent = String(pending.length);
  $("#system-approval-count").setAttribute("aria-label", t("待审批总数：{count}", { count: pending.length }));
  const count = $('[data-metric="pending-approvals"] strong');
  if (count) count.textContent = String(pending.length);
  const goalCount = $("[data-goal-approval-count]");
  if (goalCount) goalCount.textContent = String(state.goals.find(goal => goal.id === state.selectedGoalId)?.pendingApprovalCount ?? 0);
  const target = $("#pending-approval-goals");
  target.replaceChildren();
  if (!pending.length) { target.append(element("p", { class: "hint", text: t("当前没有待审批请求。") })); return; }
  for (const group of groupByGoal(pending, state.goals)) {
    target.append(element("a", { class: "pending-goal-link", href: goalHref(group.goalId, "approvals"), "data-pending-goal": group.goalId }, [element("span", { text: group.goal?.title ?? group.goalId }), element("b", { text: t("{count} 项待审批", { count: group.items.length }) })]));
  }
}

function goalApprovalSection(goal, records, expanded) {
  const items = approvalsForGoal(records, goal.id);
  const section = element("section", { class: "subsection", "data-approval-goal": goal.id });
  const refresh = element("button", { class: "quiet compact", text: t("刷新") });
  refresh.addEventListener("click", async () => {
    refresh.disabled = true;
    try { await Promise.all([loadApprovals(), loadGoals()]); }
    catch (error) { toast(error, true); }
    finally { refresh.disabled = false; }
  });
  section.append(element("div", { class: "subhead" }, [element("p", { class: "hint", text: t("{pending} 项待审批 · 共 {count} 项", { pending: items.filter(item => item.status === "PENDING").length, count: items.length }) }), refresh]), element("p", { class: "hint", text: t("批准只进入后续权限快照，绝不会补执行原调用。") }));
  const cards = element("div", { class: "stack approval-list", id: "approval-list" });
  if (!items.length) cards.append(element("p", { class: "empty-state", text: t("此目标暂无审批记录。") }));
  for (const approval of items) {
    if (state.rejectionApproval?.id === approval.id && approval.status === "PENDING") state.rejectionApproval = approval;
    cards.append(renderApprovalCard(approval, {
      element, badge, code, expanded: expanded.has(approval.id),
      onDecision: async (item, decision) => {
        if (state.selectedGoalId !== goal.id || state.goalSection !== "approvals" || item.goalId !== goal.id) return;
        if (decision === "deny-reason") {
          state.rejectionApproval = item;
          $("#approval-rejection-scope").textContent = `${item.goalId}\n${item.id}\n${JSON.stringify(item.requestedScope, null, 2)}`;
          $("#approval-rejection-form").reset();
          $("#approval-rejection-dialog").showModal();
          return;
        }
        const body = decision === "deny" ? { decision: "deny" } : { decision: "approve", grantMode: decision };
        try {
          await mutate(`/api/v1/approvals/${item.id}/decision`, body, { "if-match": `\"${item.revision}\"` });
          await Promise.all([loadApprovals(), loadGoals()]);
        } catch (error) { toast(error, true); }
      },
    }));
  }
  section.append(cards);
  return section;
}

async function loadProcess() {
  const renderVersion = ++state.processRenderVersion;
  const [slot, history] = await Promise.all([api("/api/v1/process"), api("/api/v1/process/jobs")]);
  if (renderVersion !== state.processRenderVersion) return;
  state.process = { slot, history: history.items.filter(job => !state.deletedGoals.has(job.goalId)) };
  renderProcess();
}

function renderProcess() {
  if (!state.process) return;
  const { slot, history } = state.process;
  const card = $("#process-card");
  card.replaceChildren();
  const active = slot.occupied ? slot.job : null;
  card.append(element("p", { class: "hint", text: t(slot.occupied ? "进程槽已占用；当前进程显示在所属目标下。" : "Managed Process Slot 当前为空。") }));
  if (slot.occupied && !active) card.append(element("p", { class: "error-text", text: t("进程槽身份信息缺失，需要人工复核；不能安全停止未知进程。") }));
  const jobs = active ? [active, ...history.filter(job => job.id !== active.id)] : history;
  const list = $("#process-history");
  list.replaceChildren();
  if (!jobs.length) { list.append(element("p", { class: "empty-state", text: t("暂无进程记录。") })); return; }
  for (const group of groupByGoal(jobs, state.goals)) {
    const section = element("section", { class: "goal-group", "data-process-goal": group.goalId ?? "" });
    section.append(goalGroupHeader(group, t("共 {count} 个进程", { count: group.items.length })));
    if (active && group.items.some(job => job.id === active.id)) {
      const running = element("article", { class: "process-active" });
      running.append(element("div", { class: "subhead" }, [element("h3", { text: active.purpose }), badge(active.state)]), code(active.id));
      const info = element("details");
      info.append(element("summary", { text: t("查看进程详情") }), element("pre", { class: "markdown-preview", text: JSON.stringify(active, null, 2) }));
      const actions = processLogActions(active);
      const stop = element("button", { text: t("停止进程组"), class: "danger" });
      stop.addEventListener("click", async () => {
        stop.disabled = true;
        try { await mutate("/api/v1/process/stop", { reason: "Stopped from Web UI" }, { "if-match": `\"${slot.revision}\"` }); await loadProcess(); }
        catch (error) { toast(error, true); stop.disabled = false; }
      });
      actions.append(stop); running.append(info, actions); section.append(running);
    }
    const past = group.items.filter(job => job.id !== active?.id);
    if (past.length) section.append(element("h3", { class: "history-title", text: t("进程历史") }), processRecords(past));
    list.append(section);
  }
}

function processLogActions(job) {
  const actions = element("div", { class: "table-actions" });
  for (const stream of ["stdout", "stderr"]) {
    const log = element("button", { class: "quiet compact", text: stream });
    log.addEventListener("click", async () => {
      const origin = location.hash;
      log.disabled = true;
      try {
        const value = await api(`/api/v1/process/log?processId=${encodeURIComponent(job.id)}&stream=${stream}&tailLines=300`);
        if (location.hash !== origin) return;
        showDetails(`${job.id} ${stream}`, `${value.content || t("(empty)")}${value.truncated ? `\n\n${t("[日志已截断，仅显示末尾内容]")}` : ""}`);
      } catch (error) { toast(error, true); }
      finally { log.disabled = false; }
    });
    actions.append(log);
  }
  return actions;
}

function processRecords(jobs) {
  return recordTable([t("State"), t("Purpose"), t("Runtime"), t("Details"), t("日志")], jobs.map((job) => {
    const details = element("button", { class: "quiet compact", text: job.id });
    details.addEventListener("click", async () => {
      const origin = location.hash;
      try {
        const value = await api(`/api/v1/process/jobs/${job.id}`);
        if (location.hash === origin) showDetails(`Managed Process ${job.id}`, JSON.stringify(value, null, 2));
      } catch (error) { toast(error, true); }
    });
    return [badge(job.state), job.purpose, job.runtimeSeconds === undefined ? "—" : `${job.runtimeSeconds}s`, details, processLogActions(job)];
  }));
}

function processLogTable(jobs) {
  return element("section", { class: "subsection" }, [element("h3", { text: t("受管进程输出") }), processRecords(jobs)]);
}

function cycleHistory(cycles, title) {
  return element("section", { class: "subsection" }, [element("h2", { text: title }), recordTable([t("Type"), t("State"), t("决定"), t("Created"), t("Details")], cycles.slice().reverse().map(cycle => {
    const details = element("button", { class: "quiet compact", text: t("查看") });
    details.addEventListener("click", () => showDetails(cycle.id, JSON.stringify(cycle, null, 2)));
    return [enumLabel(cycle.type), badge(cycle.state), cycle.decision ? enumLabel(cycle.decision.decision ?? cycle.decision.type) : cycle.failure?.reason ?? "—", dateTime(cycle.createdAt), details];
  }))]);
}

function renderGoalEvents() {
  const list = $("#goal-event-list");
  if (!list || state.view !== "goals" || state.goalSection !== "logs") return;
  $("#goal-log-status").textContent = t(state.goalLogStatus);
  const events = state.goalLogId === state.selectedGoalId ? state.goalEvents : [];
  list.replaceChildren(...events.map(event => {
    const details = element("button", { class: "quiet compact", text: t("查看") });
    details.addEventListener("click", () => showDetails(`${event.type} · ${event.id}`, JSON.stringify(event, null, 2)));
    return element("div", { class: "event goal-event" }, [element("time", { text: dateTime(event.timestamp) }), element("span", { text: hasTranslation(`event.${event.type}`) ? t(`event.${event.type}`) : event.type }), details]);
  }));
  if (!events.length) list.append(element("p", { class: "hint", text: t("暂无记录。") }));
}

async function streamGoalEvents(goalId) {
  const abort = new AbortController(); state.goalEventAbort = abort;
  if (state.goalLogId !== goalId) { state.goalEvents = []; state.goalLogId = goalId; }
  let lastEventId = "";
  while (!abort.signal.aborted) {
    state.goalLogStatus = "正在连接目标日志…"; renderGoalEvents();
    try {
      const headers = { authorization: `Bearer ${state.token}` };
      if (lastEventId) headers["last-event-id"] = lastEventId;
      const response = await fetch(`/api/v1/goals/${goalId}/events`, { headers, signal: abort.signal });
      if (abort.signal.aborted) return;
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      state.goalLogStatus = "目标日志实时连接中"; renderGoalEvents();
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      while (!abort.signal.aborted) {
        const { value, done } = await reader.read(); if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const data = frame.split("\n").find(line => line.startsWith("data: "))?.slice(6);
          if (!data || abort.signal.aborted) continue;
          const event = JSON.parse(data); lastEventId = event.id;
          if (event.goalId !== goalId || state.deletedGoals.has(goalId)) continue;
          state.goalEvents = [event, ...state.goalEvents.filter(item => item.id !== event.id)].sort((a, b) => b.id.localeCompare(a.id)).slice(0, 200);
        }
        if (!abort.signal.aborted) renderGoalEvents();
      }
    } catch { if (abort.signal.aborted) return; }
    if (abort.signal.aborted) return;
    state.goalLogStatus = "目标日志连接已中断，正在重连…"; renderGoalEvents();
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
}

async function refreshSystem() {
  const renderVersion = ++state.systemRenderVersion;
  const status = await api("/api/v1/status");
  if (renderVersion !== state.systemRenderVersion) return;
  $("#workspace-root").textContent = status.runtime.workspaceRoot;
  const grid = $("#system-grid");
  grid.replaceChildren();
  const metrics = [
    [t("Agent slot"), enumLabel(status.agentSlot.occupied ? status.agentSlot.role : "FREE")],
    [t("Process slot"), enumLabel(status.processSlot.occupied ? status.processSlot.job.state : "FREE")],
    [t("Queued Goals"), status.scheduler.queuedGoalCount],
    [t("Active Goals"), `${status.goals.active}/${status.goals.total}`],
    [t("待审批"), state.approvals.filter(item => item.status === "PENDING").length, "pending-approvals"],
    [t("Workbench"), status.runtime.version],
    [t("Pi contract"), status.runtime.piRequiredVersion],
    [t("Sandbox"), status.runtime.sandboxBackend],
    [t("Browser"), enumLabel(status.runtime.browserEnabled ? "ENABLED" : "DISABLED")],
  ];
  for (const [label, value, key] of metrics) {
    const metric = element("article", { class: "metric" }, [element("small", { text: label }), element("strong", { text: String(value) })]);
    if (key) metric.dataset.metric = key;
    grid.append(metric);
  }
  renderApprovalSummary();
}

function appendEvent(event) {
  state.events.unshift(event);
  state.events.length = Math.min(state.events.length, 100);
  renderEvents();
}

function renderEvents() {
  const list = $("#event-list");
  list.replaceChildren(...state.events.map((event) => element("div", { class: "event" }, [
    element("time", { text: time(event.timestamp) }),
    element("span", { text: hasTranslation(`event.${event.type}`) ? t(`event.${event.type}`) : event.type }),
    element("span", { class: "scope", text: event.goalId || t("system") }),
  ])));
}

async function streamEvents() {
  state.eventAbort?.abort();
  const abort = new AbortController(); state.eventAbort = abort;
  const connectionVersion = state.connectionVersion;
  while (!abort.signal.aborted && connectionVersion === state.connectionVersion) {
    try {
      const headers = { authorization: `Bearer ${state.token}` };
      if (state.lastEventId) headers["last-event-id"] = state.lastEventId;
      const response = await fetch("/api/v1/events", { headers, signal: abort.signal });
      if (!response.ok || !response.body) throw new Error(`event stream HTTP ${response.status}`);
      if (abort.signal.aborted || connectionVersion !== state.connectionVersion) break;
      if (state.connectionError !== null) {
        state.connectionError = null;
        state.connectionVerifiedAt = new Date().toISOString();
        renderConnection();
      }
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (abort.signal.aborted || connectionVersion !== state.connectionVersion) break;
        if (done) throw new Error(t("连接已中断，正在重连…"));
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const id = frame.split("\n").find((line) => line.startsWith("id: "))?.slice(4);
          const data = frame.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
          if (id) state.lastEventId = id;
          if (data) {
            const event = JSON.parse(data); appendEvent(event);
            if (event.type === "goal.deleted") clearDeletedGoal(event.data.deletedGoalId);
            if (/^(goal|goal_state|goal_design|direction|supervisor|scheduler|message|work_item|core_goal|approval|process|context)\./.test(event.type)) {
              clearTimeout(state.refreshTimer);
              state.refreshTimer = setTimeout(() => Promise.allSettled([loadGoals(), loadApprovals(), loadProcess(), refreshSystem()]), 100);
            }
          }
        }
      }
    } catch (error) {
      if (abort.signal.aborted || connectionVersion !== state.connectionVersion) break;
      state.connectionError = error;
      renderConnection();
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 1500));
    }
  }
}

document.addEventListener("click", event => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest("a[href^='#']");
  if (!link) return;
  event.preventDefault(); navigate(link.getAttribute("href"));
});
window.addEventListener("hashchange", applyRoute);
window.addEventListener("storage", event => {
  if (event.storageArea === localStorage && (event.key === "pi-work-theme" || event.key === null)) themeController.setPreference(event.newValue, { persist: false });
});
async function changeLocale(locale) {
  if (!["zh-CN", "en-US"].includes(locale) || getLocale() === locale) return;
  state.locale = locale;
  setLocale(state.locale);
  localStorage.setItem("pi-work-locale", state.locale);
  translateStatic();
  if (!state.selectedGoalId) document.title = `${t(viewLabels[state.view])} · Pi Workbench`;
  if (state.selectedGoalId) renderGoalNavigation();
  renderEvents();
  if (state.lastToastError && ($("#toast").matches(":popover-open") || $("#toast").classList.contains("show"))) toast(state.lastToastError, true);
  await Promise.allSettled([loadGoals(), loadApprovals(), loadProcess(), refreshSystem()]);
}
$("#token-form").addEventListener("submit", async (event) => {
  event.preventDefault(); state.token = $("#token-input").value.trim(); sessionStorage.setItem("pi-work-token", state.token); $("#token-dialog").close(); await connect();
});
$("#new-goal-button").addEventListener("click", () => $("#goal-dialog").showModal());
$("#goal-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const form = event.currentTarget; const data = Object.fromEntries(new FormData(form)); data.priority = Number(data.priority);
  try { const goal = await mutate("/api/v1/goals", data); form.reset(); $("#goal-dialog").close(); await loadGoals(); selectGoal(goal.id, "core"); } catch (error) { toast(error, true); }
});
$("#core-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget)); const goalId = data.goalId; delete data.goalId;
  try { await mutate(`/api/v1/goals/${goalId}/core-goal/revisions`, data); $("#core-dialog").close(); await renderGoal(goalId); } catch (error) { toast(error, true); }
});
$("#approval-rejection-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const item = state.rejectionApproval;
  if (!item || item.goalId !== state.selectedGoalId || state.goalSection !== "approvals") return;
  const form = event.currentTarget;
  const submit = $("button[type=submit]", form);
  submit.disabled = true;
  try {
    const rejectionReason = form.elements.rejectionReason.value.trim();
    if (!rejectionReason) throw new Error(t("请输入拒绝原因或希望 Agent 采用的替代方案。"));
    await mutate(`/api/v1/approvals/${item.id}/decision`, { decision: "deny", rejectionReason }, { "if-match": `\"${item.revision}\"` });
    $("#approval-rejection-dialog").close();
    state.rejectionApproval = null;
    form.reset();
    await Promise.all([loadApprovals(), loadGoals()]);
  } catch (error) { toast(error, true); }
  finally { submit.disabled = false; }
});
$$('[data-close]').forEach((button) => button.addEventListener("click", () => $(`#${button.dataset.close}`).close()));
$("#refresh-process").addEventListener("click", () => loadProcess().catch((error) => toast(error, true)));
$("#refresh-system").addEventListener("click", () => Promise.all([refreshSystem(), loadGoals(), loadApprovals()]).catch((error) => toast(error, true)));
window.addEventListener("unhandledrejection", (event) => toast(event.reason instanceof Error ? event.reason : String(event.reason), true));

applyRoute();
connect();
