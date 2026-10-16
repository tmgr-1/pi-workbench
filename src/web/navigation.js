// Hash routes keep the shell static, support browser history, and survive reloads.
export const goalSections = Object.freeze([
  { id: "core", label: "Core Goal 与设计", description: "目标正文、编辑与设计对话。" },
  { id: "approvals", label: "Approvals", description: "仅处理此目标的审批申请与授权历史。" },
  { id: "status", label: "状态与留言", description: "当前状态、停止原因、任务控制与留言。" },
  { id: "directions", label: "方向修订", description: "Supervisor 的方向选择、修订与失败记录。" },
  { id: "work", label: "工作与历史", description: "工作项、交接报告、规划复核历史与上下文。" },
  { id: "logs", label: "日志", description: "仅查看此目标的事件与受管进程输出。" },
]);

export function parseRoute(hash) {
  const fallback = { view: "goals", goalId: null, section: null };
  const parts = String(hash).replace(/^#/, "").split("/");
  if (parts[0] === "approvals" && parts.length === 1) return { ...fallback, view: "system" };
  if (["process", "system"].includes(parts[0]) && parts.length === 1) return { ...fallback, view: parts[0] };
  if (parts[0] !== "goals" || !parts[1] || parts.length > 3) return fallback;
  let goalId;
  try { goalId = decodeURIComponent(parts[1]); } catch { return fallback; }
  // IDs, never paths or user content, are interpolated into API routes.
  if (!/^goal_[A-Za-z0-9]+$/.test(goalId)) return fallback;
  return { view: "goals", goalId, section: goalSections.some(item => item.id === parts[2]) ? parts[2] : null };
}

export function goalHref(goalId, section = "status") {
  return `#goals/${encodeURIComponent(goalId)}/${section}`;
}

export function defaultGoalSection(goal) { return goal?.state === "DESIGNING" ? "core" : "status"; }

export function approvalsForGoal(records, goalId) {
  if (!goalId) return [];
  return records.filter(item => item.goalId === goalId).sort((left, right) => Number(right.status === "PENDING") - Number(left.status === "PENDING"));
}

export function groupByGoal(records, goals) {
  const known = new Map(goals.map(goal => [goal.id, goal]));
  const groups = new Map();
  for (const record of records) {
    const goalId = record.goalId ?? null;
    if (!groups.has(goalId)) groups.set(goalId, { goalId, goal: known.get(goalId) ?? null, items: [] });
    groups.get(goalId).items.push(record);
  }
  return [...groups.values()];
}

// Fetch only the selected panel. Navigation must not depend on unrelated APIs.
export function goalSectionPaths(goalId, section) {
  const base = `/api/v1/goals/${encodeURIComponent(goalId)}`;
  const paths = {
    core: { revisions: `${base}/core-goal/revisions`, design: `${base}/design` },
    approvals: { approvals: `/api/v1/approvals?goalId=${encodeURIComponent(goalId)}` },
    status: { system: "/api/v1/status", workItems: `${base}/work-items`, messages: `${base}/messages` },
    directions: { directions: `${base}/directions`, cycles: `${base}/cycles` },
    work: { workItems: `${base}/work-items`, cycles: `${base}/cycles`, contexts: `${base}/contexts` },
    logs: { processes: "/api/v1/process/jobs" },
  };
  return paths[section] ?? paths.status;
}
