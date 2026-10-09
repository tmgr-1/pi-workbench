export const canDeleteGoal = goal => goal.state === "ABANDONED";

export async function deleteGoalFromUi(goal, { confirm, request, setBusy, onDeleted, onError, t }) {
  if (!canDeleteGoal(goal)) return false;
  if (!confirm(t("永久删除“{title}”？\n\n将删除整个项目目录（包括原有文件）：\n{workspace}\n\n同时删除该目标的对话、规划、会话、审批、日志、浏览器数据、后台任务产物和临时文件，并停止可确认归属的后台任务。\n\n项目外文件、其他目标和系统配置不会删除。此操作不可撤销。", { title: goal.title, workspace: goal.workspacePath }))) return false;
  setBusy(true);
  try {
    const result = await request(`/api/v1/goals/${goal.id}`, { method: "DELETE", body: { confirmGoalId: goal.id }, headers: { "if-match": `"${goal.revision}"` } });
    await onDeleted(result);
    return true;
  } catch (error) {
    await onError(error);
    return false;
  } finally { setBusy(false); }
}
