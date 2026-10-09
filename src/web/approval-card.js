import { dateTime, enumLabel, t } from "./i18n.js";

export function nextApprovalExpiryDelay(items, currentTime = Date.now()) {
  const deadlines = items.filter(item => item.status === "APPROVED").map(item => Date.parse(item.expiresAt)).filter(value => Number.isFinite(value) && value > currentTime);
  if (!deadlines.length) return null;
  // Avoid a busy loop on clock skew/stale responses and the setTimeout overflow limit.
  return Math.min(2_147_483_647, Math.max(1000, Math.min(...deadlines) - currentTime));
}

export function expandedApprovalIds(list) {
  return new Set([...list.querySelectorAll("details.approval-card[open]")].map(card => card.dataset.approvalId));
}

export function renderApprovalCard(approval, { element, badge, code, onDecision, expanded = false }) {
  const expired = approval.status === "EXPIRED";
  const card = element(expired ? "details" : "article", { class: `approval-card${expired ? " expired" : ""}`, "data-approval-id": approval.id });
  const row = element("div", { class: "row" }, [element("div", {}, [element("h3", { text: enumLabel(approval.type) }), code(approval.id)]), badge(approval.status)]);
  if (expired) {
    card.open = expanded;
    card.append(element("summary", { class: "approval-summary" }, row));
  } else card.append(row);
  card.append(element("p", { text: approval.reason }));
  if (approval.goalId) card.append(element("p", { text: t("所属 Goal：{id}", { id: approval.goalId }) }));
  card.append(element("pre", { text: JSON.stringify(approval.requestedScope, null, 2) }));
  if (approval.expiresAt && approval.status !== "PENDING") card.append(element("p", { class: "approval-expiry", text: t("有效期至：{date}", { date: dateTime(approval.expiresAt) }) }));
  if (expired) card.append(element("p", { class: "hint", text: t("该请求已过期，不能再批准。如仍需执行，请让任务重新发起审批。") }));
  if (approval.status === "APPROVED") {
    if (approval.grantMode === "goal") card.append(element("p", { class: "hint", text: t("当前 Goal 内持续有效，仅限上述申请范围。") }));
    if (approval.grantMode === "once") card.append(element("p", { class: "hint", text: approval.consumedAt
      ? t("一次执行机会已使用：{date}。再次尝试需要重新申请。", { date: dateTime(approval.consumedAt) })
      : approval.boundWorkItemId ? t("仅 Worker {id} 可尝试一次；不会传给后续 Worker。", { id: approval.boundWorkItemId }) : t("等待绑定批准后新建的下一个 Worker，仅可尝试一次。") }));
    if (!approval.grantMode && approval.expiresAt && Date.parse(approval.expiresAt) <= Date.now()) card.append(element("p", { class: "hint", text: t("旧版授权已失效，记录仅供历史查看。再次尝试需要重新申请。") }));
  }
  const guidance = approval.rejectionReason || approval.decisionComment;
  if (guidance) card.append(element("p", { class: "approval-guidance", text: t("你的说明（会提供给 Agent）：{reason}", { reason: guidance }) }));
  if (approval.status === "PENDING") {
    card.append(element("p", { class: "hint", text: t("审批无限等待。批准只用于后续 Worker，不补执行旧调用；两种批准均只限上述范围。") }));
    const actions = element("div", { class: "button-row" });
    for (const [decision, label] of [["once", "仅下个 Worker 执行一次"], ["goal", "当前 Goal 内始终允许"], ["deny", "拒绝"], ["deny-reason", "拒绝并说明原因…"]]) {
      const button = element("button", { text: t(label), type: "button", class: decision.startsWith("deny") ? "danger" : decision === "once" ? "primary" : "quiet" });
      button.addEventListener("click", async () => {
        button.disabled = true;
        try { await onDecision(approval, decision); } finally { button.disabled = false; }
      });
      actions.append(button);
    }
    card.append(actions);
  }
  return card;
}
