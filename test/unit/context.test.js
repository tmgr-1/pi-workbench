import test from "node:test";
import assert from "node:assert/strict";
import { StateStore } from "../../src/store/state-store.js";
import { ContextManager, groupTurns } from "../../src/context/context-manager.js";
import { fixture, CORE_GOAL, brief } from "../helpers.js";

test("turn grouping never splits a user-led protocol turn", () => {
  const messages = [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "toolResult", content: "c" }, { role: "user", content: "d" }];
  assert.deepEqual(groupTurns(messages).map((group) => group.length), [3, 1]);
});

test("default context budget retains a turn larger than the former 170000-token budget", async () => {
  const manager = new ContextManager({ context: { hardInputBudgetTokens: 1_000_000, reserveOutputTokens: 128_000, objectizeToolOutputAfterBytes: 65_536 } }, {});
  manager.residentContext = async () => "resident";
  const messages = [{ role: "user", content: "x".repeat(720_000) }, { role: "user", content: "latest" }];
  const projected = await manager.project(messages, { runId: "run_00000000000000ABCD" });
  assert.equal(projected.length, 3);
  assert.equal(projected[1].content, messages[0].content);
});

test("Worker resident context excludes Core Goal body and objectizes large tool output", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  fx.config.context.objectizeToolOutputAfterBytes = 64;
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Context", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 50 });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: `${CORE_GOAL}\nSECRET_CORE_MARKER\n`, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  const cycle = await store.createCycle(goal.id, "PLAN", []); await store.markCoreGoalRead(goal.id, cycle.id);
  const direction = await store.stageDirection(goal.id, cycle.id, { intent: "context" });
  const decision = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  const item = await store.readWorkItem(decision.workItemId);
  const permission = await store.readPermissionSnapshot(goal.id, item.permissionSnapshotId);
  const manager = new ContextManager(fx.config, store);
  permission.network = { mode: "browser-only", domains: [] }; // immutable pre-upgrade snapshot
  const context = { role: "WORKER", goalId: goal.id, workItemId: item.id, sessionId: item.sessionId, runId: "run_00000000000000ABCD", permission };
  const resident = await manager.residentContext(context);
  assert.equal(resident.includes("SECRET_CORE_MARKER"), false);
  assert.match(resident, /Effective network policy: public/);
  assert.doesNotMatch(resident, /network=browser-only/);
  assert.equal(permission.network.mode, "browser-only", "context projection must not rewrite historical permission snapshots");
  const projected = await manager.project([{ role: "toolResult", toolName: "bash", content: [{ type: "text", text: "x".repeat(200) }] }], context);
  assert.match(JSON.stringify(projected), /上下文已卸载 ctx_/);
  assert.equal((await store.listContexts(goal.id)).length, 1);
});

test("Worker receives the complete Supervisor-maintained Goal State without a character cutoff", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Long state", initialPrompt: "test", workspacePath: fx.workspace });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  const original = await store.readGoalState(goal.id);
  await store.writeGoalState(goal.id, `# Goal State\n\n${"x".repeat(16_100)}\n\nIMPORTANT_TAIL_FACT`, original.revision);
  const cycle = await store.createCycle(goal.id, "PLAN", []); await store.markCoreGoalRead(goal.id, cycle.id);
  const direction = await store.stageDirection(goal.id, cycle.id, { intent: "context" });
  const decision = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  const item = await store.readWorkItem(decision.workItemId);
  const permission = await store.readPermissionSnapshot(goal.id, item.permissionSnapshotId);
  const manager = new ContextManager(fx.config, store);
  const resident = await manager.residentContext({ role: "WORKER", goalId: goal.id, workItemId: item.id, sessionId: item.sessionId, runId: "run_00000000000000ABCD", permission });
  assert.match(resident, /IMPORTANT_TAIL_FACT/);
});

test("pinned Context Refs are projected with provenance and can be released", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Pinned", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 50 });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  const cycle = await store.createCycle(goal.id, "PLAN", []);
  const permission = await store.createSupervisorPermission(goal.id);
  const ref = await store.createContext(goal.id, { kind: "RESEARCH", title: "Pinned evidence", summary: "evidence", content: "PINNED_MARKER", trustLevel: "untrusted-external" });
  const manager = new ContextManager(fx.config, store);
  const context = { role: "SUPERVISOR", goalId: goal.id, workItemId: null, cycleId: cycle.id, sessionId: null, runId: "run_00000000000000ABCD", permission };
  manager.pin(context.runId, ref.id);
  assert.match(JSON.stringify(await manager.project([], context)), /PINNED_MARKER/);
  manager.release(context.runId, ref.id);
  assert.doesNotMatch(JSON.stringify(await manager.project([], context)), /PINNED_MARKER/);
});

test("Supervisor resident context retains a delivered message until Review processes it", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Steer", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 50 });
  await store.finishJob((await store.takeNextJob()).id, "COMPLETED");
  const message = await store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Keep this visible in review" });
  await store.markMessage(goal.id, message.id, "DELIVERED");
  const cycle = await store.createCycle(goal.id, "GOAL_DESIGN", [message.id]);
  const permission = await store.createSupervisorPermission(goal.id);
  const manager = new ContextManager(fx.config, store);
  const context = { role: "SUPERVISOR", goalId: goal.id, workItemId: null, cycleId: cycle.id, sessionId: null, runId: "run_00000000000000ABCD", permission };
  assert.match(await manager.residentContext(context), /GOAL_FEEDBACK\/DELIVERED.*Keep this visible in review/);
});
