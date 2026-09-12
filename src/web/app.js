const state = {
  token: sessionStorage.getItem("pi-work-token") || "",
  goals: [],
  selectedGoalId: null,
  lastEventId: "",
  eventAbort: null,
  toastTimer: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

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

function badge(value) { return element("span", { class: `badge ${value}`, text: value }); }
function code(value) { return element("code", { text: value ?? "—" }); }

function toast(message, isError = false) {
  const target = $("#toast");
  target.textContent = message;
  target.className = `show${isError ? " error" : ""}`;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { target.className = ""; }, 4200);
}

async function api(path, options = {}) {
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
    throw error;
  }
  return payload;
}

async function connect() {
  try {
    await api("/api/v1/health");
    if (!state.token) throw new Error("需要 API Token");
    await refreshSystem();
    const connection = $("#connection");
    connection.textContent = "已连接";
    connection.className = "status-pill online";
    await Promise.all([loadGoals(), loadApprovals(), loadProcess()]);
    streamEvents();
  } catch (error) {
    const connection = $("#connection");
    connection.textContent = error.message;
    connection.className = "status-pill offline";
    if (!state.token || error.code === "AUTH_REQUIRED") $("#token-dialog").showModal();
  }
}

async function mutate(path, body) {
  const value = await api(path, { method: "POST", body });
  toast("操作已持久化");
  return value;
}

function showView(name) {
  $$(".nav-item[data-view]").forEach((item) => item.classList.toggle("active", item.dataset.view === name));
  $$(".view").forEach((item) => item.classList.toggle("active", item.id === `view-${name}`));
  location.hash = name;
}

async function loadGoals() {
  const payload = await api("/api/v1/goals");
  state.goals = payload.items;
  const list = $("#goal-list");
  list.className = "card-list";
  list.replaceChildren();
  if (!state.goals.length) {
    list.className = "card-list empty-card";
    list.textContent = "尚无 Goal。新建后，Supervisor 会先进行 Goal Design。";
    return;
  }
  for (const goal of state.goals) {
    const card = element("article", { class: `goal-card${goal.id === state.selectedGoalId ? " selected" : ""}`, tabIndex: 0 });
    card.append(element("div", { class: "row" }, [element("h3", { text: goal.title }), badge(goal.state)]));
    card.append(element("p", { text: goal.initialPrompt.slice(0, 140) }));
    card.append(element("p", { text: `rev ${goal.revision} · core ${goal.activeCoreGoalRevision ?? "—"}` }));
    card.addEventListener("click", () => selectGoal(goal.id));
    card.addEventListener("keydown", (event) => { if (event.key === "Enter") selectGoal(goal.id); });
    list.append(card);
  }
  if (state.selectedGoalId) await renderGoal(state.selectedGoalId);
}

async function selectGoal(goalId) {
  state.selectedGoalId = goalId;
  $$(".goal-card").forEach((card, index) => card.classList.toggle("selected", state.goals[index]?.id === goalId));
  await renderGoal(goalId);
}

function recordTable(headers, rows) {
  const table = element("table", { class: "records" });
  table.append(element("thead", {}, element("tr", {}, headers.map((header) => element("th", { text: header })))));
  const body = element("tbody");
  for (const row of rows) body.append(element("tr", {}, row.map((cell) => element("td", {}, cell instanceof Node ? cell : element("span", { text: cell ?? "—" })))));
  table.append(body);
  return table;
}

async function renderGoal(goalId) {
  const [goal, revisions, directions, workItems, cycles, messages] = await Promise.all([
    api(`/api/v1/goals/${goalId}`),
    api(`/api/v1/goals/${goalId}/core-goal/revisions`),
    api(`/api/v1/goals/${goalId}/directions`),
    api(`/api/v1/goals/${goalId}/work-items`),
    api(`/api/v1/goals/${goalId}/cycles?type=GOAL_DESIGN`),
    api(`/api/v1/goals/${goalId}/messages`),
  ]);
  const panel = $("#goal-detail");
  panel.replaceChildren();
  const header = element("div", { class: "detail-header" }, [
    element("div", { class: "detail-title" }, [element("h2", { text: goal.title }), element("p", { text: goal.id })]),
    badge(goal.state),
  ]);
  panel.append(header);
  const buttons = element("div", { class: "button-row" });
  const openCoreEditor = (markdown = "", source = "USER_EDITED") => {
    const form = $("#core-form");
    form.elements.goalId.value = goal.id;
    form.elements.markdown.value = markdown;
    form.elements.source.value = source;
    $("#core-dialog").showModal();
  };
  const coreButton = element("button", { text: "保存 Core Goal" });
  coreButton.addEventListener("click", () => openCoreEditor());
  buttons.append(coreButton);
  const actions = goal.state === "PAUSED" ? ["resume"] : goal.state === "ABANDONED" ? [] : ["pause", "abort", "abandon"];
  for (const action of actions) {
    const button = element("button", { text: action, class: action === "abandon" ? "danger" : "quiet" });
    button.addEventListener("click", async () => { await mutate(`/api/v1/goals/${goal.id}/control`, { action, reason: "Web UI control" }); await loadGoals(); });
    buttons.append(button);
  }
  panel.append(buttons);
  panel.append(element("div", { class: "markdown-preview", text: `Initial prompt\n\n${goal.initialPrompt}\n\nBackground\n\n${goal.background || "—"}\n\nWorkspace\n\n${goal.workspacePath}` }));

  if (goal.state === "DESIGNING") {
    const design = element("section", { class: "subsection design-box" });
    design.append(element("h2", { text: "Goal Design" }));
    const latest = [...cycles.items].reverse().find((cycle) => cycle.decision?.type === "CORE_GOAL_CANDIDATE");
    if (latest) {
      design.append(element("pre", { class: "markdown-preview", text: latest.decision.markdown || "Supervisor returned an empty candidate." }));
      const accept = element("button", { class: "primary", text: "以此候选创建 revision" });
      accept.addEventListener("click", () => openCoreEditor(latest.decision.markdown, "USER_ACCEPTED_SUPERVISOR_CANDIDATE"));
      design.append(accept);
    } else design.append(element("p", { text: "Supervisor 正在生成候选；事件流完成后会自动刷新。" }));
    const feedback = element("form", { class: "inline-form" });
    const feedbackInput = element("textarea", { name: "feedback", rows: 3, placeholder: "补充会改变执行行为的范围、限制或验收条件", required: true });
    const send = element("button", { class: "quiet", text: "发送给 Goal Design" });
    feedback.append(feedbackInput, send);
    feedback.addEventListener("submit", async (event) => {
      event.preventDefault();
      await mutate(`/api/v1/goals/${goal.id}/messages`, { type: "GOAL_FEEDBACK", content: feedbackInput.value });
      feedbackInput.value = "";
      await renderGoal(goal.id);
    });
    design.append(feedback);
    const prior = messages.items.filter((message) => message.type === "GOAL_FEEDBACK");
    if (prior.length) design.append(element("p", { class: "hint", text: `${prior.length} 条 Goal Design feedback 已持久化。` }));
    panel.append(design);
  }

  const core = element("section", { class: "subsection" });
  core.append(element("div", { class: "subhead" }, [element("h2", { text: "Core Goal revisions" }), element("span", { text: `active: ${goal.activeCoreGoalRevision ?? "none"}` })]));
  core.append(recordTable(["Revision", "Source", "SHA-256", "Action"], revisions.items.map((revision) => {
    const action = revision.active ? badge("ACTIVE") : element("button", { text: "激活", class: "quiet" });
    if (!revision.active) action.addEventListener("click", async () => { await mutate(`/api/v1/goals/${goal.id}/core-goal/revisions/${revision.revision}/activate`, { expectedSha256: revision.sha256 }); await loadGoals(); });
    return [String(revision.revision), revision.source, code(revision.sha256), action];
  })));
  panel.append(core);

  const directionSection = element("section", { class: "subsection" });
  directionSection.append(element("h2", { text: "Directions" }));
  directionSection.append(recordTable(["#", "State", "Intent", "Failures"], directions.items.map((direction) => [String(direction.sequence), badge(direction.status), direction.intent, `${direction.failureCount}/${direction.maxFailures}`])));
  panel.append(directionSection);

  const workSection = element("section", { class: "subsection" });
  workSection.append(element("h2", { text: "Work Items" }));
  workSection.append(recordTable(["Role", "State", "Purpose", "ID"], workItems.items.map((item) => [item.role, badge(item.state), item.purpose, code(item.id)])));
  panel.append(workSection);
}

async function loadApprovals() {
  const payload = await api("/api/v1/approvals");
  const pending = payload.items.filter((item) => item.status === "PENDING");
  $("#approval-count").textContent = String(pending.length);
  const list = $("#approval-list");
  list.replaceChildren();
  if (!payload.items.length) { list.append(element("div", { class: "empty-state", text: "没有 Approval。" })); return; }
  for (const approval of payload.items) {
    const card = element("article", { class: "approval-card" });
    card.append(element("div", { class: "row" }, [element("div", {}, [element("h3", { text: approval.type }), code(approval.id)]), badge(approval.status)]));
    card.append(element("p", { text: approval.reason }));
    card.append(element("pre", { text: JSON.stringify(approval.requestedScope, null, 2) }));
    if (approval.status === "PENDING") {
      const actions = element("div", { class: "button-row" });
      for (const decision of ["approve", "deny"]) {
        const button = element("button", { text: decision === "approve" ? "批准后续快照" : "拒绝", class: decision === "deny" ? "danger" : "primary" });
        button.addEventListener("click", async () => { await mutate(`/api/v1/approvals/${approval.id}/decision`, { decision, comment: "Web UI decision" }); await loadApprovals(); });
        actions.append(button);
      }
      card.append(actions);
    }
    list.append(card);
  }
}

async function loadProcess() {
  const slot = await api("/api/v1/process");
  const card = $("#process-card");
  card.replaceChildren();
  if (!slot.occupied) { card.append(element("div", { class: "empty-state", text: "Managed Process Slot 当前为空。" })); return; }
  card.append(element("div", { class: "detail-header" }, [element("div", {}, [element("h2", { text: slot.job.purpose }), code(slot.job.id)]), badge(slot.job.state)]));
  card.append(element("pre", { class: "markdown-preview", text: JSON.stringify(slot.job, null, 2) }));
  const actions = element("div", { class: "button-row" });
  const log = element("button", { text: "读取日志" });
  log.addEventListener("click", async () => { const value = await api("/api/v1/process/log?tailLines=300"); card.append(element("pre", { class: "markdown-preview", text: value.content || "(empty)" })); });
  const stop = element("button", { text: "停止进程组", class: "danger" });
  stop.addEventListener("click", async () => { await mutate("/api/v1/process/stop", { reason: "Stopped from Web UI" }); await loadProcess(); });
  actions.append(log, stop); card.append(actions);
}

async function refreshSystem() {
  const status = await api("/api/v1/status");
  const grid = $("#system-grid");
  grid.replaceChildren();
  const metrics = [
    ["Agent slot", status.agentSlot.occupied ? status.agentSlot.role : "FREE"],
    ["Process slot", status.processSlot.occupied ? status.processSlot.job.state : "FREE"],
    ["Queued Goals", status.scheduler.queuedGoalCount],
    ["Active Goals", `${status.goals.active}/${status.goals.total}`],
  ];
  for (const [label, value] of metrics) grid.append(element("article", { class: "metric" }, [element("small", { text: label }), element("strong", { text: String(value) })]));
}

function appendEvent(event) {
  const list = $("#event-list");
  const row = element("div", { class: "event" }, [
    element("time", { text: new Date(event.timestamp).toLocaleTimeString() }),
    element("span", { text: event.type }),
    element("span", { class: "scope", text: event.goalId || "system" }),
  ]);
  list.prepend(row);
  while (list.children.length > 100) list.lastElementChild.remove();
}

async function streamEvents() {
  state.eventAbort?.abort();
  const abort = new AbortController(); state.eventAbort = abort;
  while (!abort.signal.aborted) {
    try {
      const headers = { authorization: `Bearer ${state.token}` };
      if (state.lastEventId) headers["last-event-id"] = state.lastEventId;
      const response = await fetch("/api/v1/events", { headers, signal: abort.signal });
      if (!response.ok || !response.body) throw new Error(`event stream HTTP ${response.status}`);
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const id = frame.split("\n").find((line) => line.startsWith("id: "))?.slice(4);
          const data = frame.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
          if (id) state.lastEventId = id;
          if (data) {
            const event = JSON.parse(data); appendEvent(event);
            if (/^(goal|work_item|core_goal|approval|process)\./.test(event.type)) Promise.allSettled([loadGoals(), loadApprovals(), loadProcess(), refreshSystem()]);
          }
        }
      }
    } catch (error) {
      if (abort.signal.aborted) break;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 1500));
    }
  }
}

$$('.nav-item[data-view]').forEach((item) => item.addEventListener("click", () => showView(item.dataset.view)));
$("#token-button").addEventListener("click", () => $("#token-dialog").showModal());
$("#token-form").addEventListener("submit", async (event) => {
  event.preventDefault(); state.token = $("#token-input").value.trim(); sessionStorage.setItem("pi-work-token", state.token); $("#token-dialog").close(); await connect();
});
$("#new-goal-button").addEventListener("click", () => $("#goal-dialog").showModal());
$("#goal-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget)); data.priority = Number(data.priority);
  try { const goal = await mutate("/api/v1/goals", data); event.currentTarget.reset(); $("#goal-dialog").close(); state.selectedGoalId = goal.id; await loadGoals(); } catch (error) { toast(`${error.code || "ERROR"}: ${error.message}`, true); }
});
$("#core-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget)); const goalId = data.goalId; delete data.goalId;
  try { await mutate(`/api/v1/goals/${goalId}/core-goal/revisions`, data); $("#core-dialog").close(); await renderGoal(goalId); } catch (error) { toast(`${error.code || "ERROR"}: ${error.message}`, true); }
});
$$('[data-close]').forEach((button) => button.addEventListener("click", () => $(`#${button.dataset.close}`).close()));
$("#refresh-approvals").addEventListener("click", () => loadApprovals().catch((error) => toast(error.message, true)));
$("#refresh-process").addEventListener("click", () => loadProcess().catch((error) => toast(error.message, true)));
$("#refresh-system").addEventListener("click", () => refreshSystem().catch((error) => toast(error.message, true)));
window.addEventListener("unhandledrejection", (event) => toast(event.reason?.message || String(event.reason), true));

showView(location.hash.slice(1) || "goals");
connect();
