// Chrome MCP QA: node test/manual/web-fixture.mjs, then open the printed URL.
// Real controller/store/process manager; no Scheduler, Pi, or paid model calls.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicJson } from "../../src/core/fs.js";
import { StateStore } from "../../src/store/state-store.js";
import { ProcessManager } from "../../src/process/process-manager.js";
import { HttpController } from "../../src/controller/http-server.js";
import { fixture, CORE_GOAL, brief, handoff } from "../helpers.js";

const settings = JSON.parse(await readFile(new URL("../browser-qa.config.json", import.meta.url), "utf8"));
const fx = await fixture({ port: settings.port });
fx.config.service.host = settings.host;
fx.config.managedProcess.stopGraceSeconds = 1;
const store = await new StateStore(fx.config).initialize();
const manager = new ProcessManager(fx.config, store, {
  async spawnManaged(argv, options) {
    return spawn(argv[0], argv.slice(1), { cwd: options.cwd, detached: true, stdio: ["ignore", options.stdoutFd, options.stderrFd] });
  },
});
const controller = new HttpController(fx.config, { store, processManager: manager, scheduler: { async stop() {}, async abortGoal() {}, interruptGoalDesign() {} }, agentTools: {}, contextManager: {} });
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await controller.close({ stopManagedProcess: true });
  await fx.cleanup();
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => close().catch(error => { console.error(error); process.exitCode = 1; }));

try {
  const address = await controller.start();
  async function workingGoal(title, workspaceSubpath) {
    const goal = await store.createGoal({ title, initialPrompt: `验证 ${title} 的独立导航、状态和数据。`, background: "Chrome MCP 隔离测试，不调用模型。", workspaceSubpath });
    const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
    await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
    const cycle = await store.createCycle(goal.id, "PLAN", []);
    await store.markCoreGoalRead(goal.id, cycle.id);
    const direction = await store.stageDirection(goal.id, cycle.id, { intent: `核对 ${title} 的前端展示`, expectedCodeChanges: "仅隔离测试目录" });
    const decision = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: "# 当前进展\n\n已规划前端验收，等待测试结果。", workItemProposal: brief(direction.id, { purpose: `${title} 的验收工作项` }), humanRequest: null });
    const item = await store.readWorkItem(decision.workItemId);
    await store.createContext(goal.id, { workItemId: item.id, kind: "DOCUMENT", title: `${title} 测试证据`, summary: "独立目标上下文", content: "Only this Goal's fixture evidence. <script>not executable</script>", source: { type: "manual-test" } });
    for (let index = 0; index < 4; index += 1) await store.requestApproval({ goalId: goal.id, workItemId: item.id, runId: "run_00000000000000WEBQA", type: "filesystem.read", reason: `${title} approval ${index + 1}`, requestedScope: { path: `/opt/web-fixture-${workspaceSubpath}-${index}`, access: "read", recursive: false } });
    // Represent a historical expiry; current human requests never expire.
    const old = await store.requestApproval({ goalId: goal.id, workItemId: item.id, runId: "run_00000000000000WEBQA", type: "filesystem.read", reason: `${title} historical expiry`, requestedScope: { path: `/opt/web-fixture-${workspaceSubpath}-expired`, access: "read", recursive: false } });
    const decided = await store.decideApproval(old.id, { decision: "deny" }, old.revision);
    await atomicJson(join(store.goalDir(goal.id), "approvals", `${old.id}.json`), { ...decided, status: "EXPIRED", expiresAt: "2020-01-01T00:00:00.000Z" });
    return { goal: await store.readGoal(goal.id), item };
  }
  const waiting = await workingGoal("研究样例 · 等待回答", "waiting");
  await store.updateWorkItem(waiting.item.id, item => { item.state = "RUNNING"; });
  await store.publishHandoff(waiting.item.id, handoff());
  const review = await store.createCycle(waiting.goal.id, "REVIEW", [waiting.item.id]);
  await store.markCoreGoalRead(waiting.goal.id, review.id);
  await store.commitSupervisorDecision(waiting.goal.id, review.id, { decision: "ASK_HUMAN", directionUpdate: { directionId: waiting.item.directionId, result: "CONTINUE" }, goalStateMarkdown: null, workItemProposal: null, humanRequest: "需要你确认：只使用公开资料继续研究，可以吗？" });
  await store.createCoreGoalRevision(waiting.goal.id, { markdown: `${CORE_GOAL}\n## Draft change\n\nSaved, not activated.\n`, source: "USER_EDITED" });
  const paused = await workingGoal("实现样例 · 已暂停", "paused");
  await store.controlGoal(paused.goal.id, "pause", "user-paused");
  const design = await store.createGoal({ title: "设计样例 · 尚未开始研究", initialPrompt: "讨论一个可以验证的目标。", workspaceSubpath: "design" });
  await store.requestGoalDesignInterrupt(design.id, { jobId: (await store.readGoalDesign(design.id)).activeJobId });
  const abandoned = await store.createGoal({ title: "清理样例 · 已放弃", initialPrompt: "安全删除测试。", workspaceSubpath: "abandoned" });
  await store.controlGoal(abandoned.id, "abandon", "manual fixture");
  async function startProcess(goal, purpose) {
    return manager.start({ argv: [process.execPath, "-e", "console.log('fixture stdout'); console.error('fixture stderr'); setInterval(() => {}, 1000)"], cwd: goal.workspacePath, purpose, hardTimeoutSeconds: 1800, environment: {} }, { role: "USER", goalId: goal.id, permission: { workspace: goal.workspacePath, readableRoots: [goal.workspacePath], writableRoots: [], grants: [] } });
  }
  await startProcess(paused.goal, "已完成的验收进程");
  await manager.stop("fixture history", { actor: "USER" });
  await startProcess(waiting.goal, "独立运行的验收进程");
  console.log(JSON.stringify({ url: address.url, token: await store.token(), temporaryRoot: fx.root, goals: { waiting: waiting.goal.id, paused: paused.goal.id, design: design.id, abandoned: abandoned.id } }, null, 2));
  console.log("No Pi/model calls. Ctrl+C safely stops this fixture and removes its temporary files.");
} catch (error) {
  await close();
  throw error;
}
