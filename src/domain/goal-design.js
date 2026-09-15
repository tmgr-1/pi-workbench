import { invariant } from "../core/errors.js";

export function initialCoreGoal(goal) {
  return `# Core Goal\n\n## 原始目标\n\n${goal.initialPrompt}\n\n## 背景\n\n${goal.background || "待补充。"}\n\n## 范围\n\n待与 AI 共同明确。\n\n## 不在范围内\n\n待明确。\n\n## 期望产物\n\n待明确。\n\n## 成功与停止信号\n\n待明确可验证的验收条件和停止条件。\n\n## 必须询问用户的情况\n\n扩大范围、权限或存在不可逆副作用时，先询问用户。\n\n## 工作区约定\n\n仅在本 Goal 的工作区内推进；自然语言不能放宽硬权限。\n`;
}

// A clarification is a chat reply, not a replacement charter. Plain Markdown
// remains supported for models that ignore the structured response request.
export function parseGoalDesignResponse(text) {
  invariant(typeof text === "string" && text.trim(), "VALIDATION_FAILED", "Goal Design returned no text; check the Pi model, provider, and credentials, then retry");
  const trimmed = text.trim();
  const json = trimmed.replace(/^```(?:json)?\s*\n/i, "").replace(/\n```$/, "");
  if (json.startsWith("{")) {
    let value;
    try { value = JSON.parse(json); } catch { invariant(false, "VALIDATION_FAILED", "Goal Design returned invalid JSON; the previous draft has been preserved. Retry this round."); }
    invariant(value && typeof value.assistantMessage === "string" && value.assistantMessage.trim(), "VALIDATION_FAILED", "Goal Design response needs assistantMessage");
    invariant(value.markdown === null || typeof value.markdown === "string" && value.markdown.trim(), "VALIDATION_FAILED", "Goal Design markdown must be a non-empty document or null");
    return { assistantMessage: value.assistantMessage, markdown: value.markdown };
  }
  const markdown = /^#\s+Core Goal\b/im.test(trimmed) && /^##\s+/m.test(trimmed) ? text : null;
  return { assistantMessage: markdown ? "已根据你的目标和反馈更新 Core Goal 草稿，请检查内容后继续讨论或开始研究。" : text, markdown };
}
