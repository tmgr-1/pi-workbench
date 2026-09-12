import test from "node:test";
import assert from "node:assert/strict";
import { StateStore } from "../../src/store/state-store.js";
import { sha256 } from "../../src/core/fs.js";
import { fixture, CORE_GOAL, brief, handoff } from "../helpers.js";

async function activeGoal(fx) {
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Test", initialPrompt: "Build a result", background: "", workspacePath: fx.workspace, priority: 50 });
  const revision = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, revision.revision, revision.sha256, goal.revision);
  return { store, goal: await store.readGoal(goal.id), revision };
}

test("Core Goal activation, read gate, Work Item, Handoff, and Review form a closed loop", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const { store, goal } = await activeGoal(fx);
  const cycle = await store.createCycle(goal.id, "PLAN", []);
  const staged = await store.stageDirection(goal.id, cycle.id, { intent: "Implement safely", expectedCodeChanges: "one file" });
  await assert.rejects(store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(staged.id), humanRequest: null }), { code: "CORE_GOAL_NOT_READ" });
  await store.markCoreGoalRead(goal.id, cycle.id);
  const decision = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: "# Goal State\n\nImplementation started.\n", workItemProposal: brief(staged.id), humanRequest: null });
  const item = await store.readWorkItem(decision.workItemId);
  assert.equal(item.state, "READY");
  await store.updateWorkItem(item.id, (current) => { current.state = "RUNNING"; current.runId = "run_00000000000000ABCD"; });
  const submitted = await store.publishHandoff(item.id, handoff());
  assert.equal(submitted.outcome, "LOCAL_OBJECTIVE_REACHED");
  const review = await store.createCycle(goal.id, "REVIEW", [item.id]);
  await store.markCoreGoalRead(goal.id, review.id);
  await store.commitSupervisorDecision(goal.id, review.id, { decision: "NO_ACTION", directionUpdate: { directionId: staged.id, result: "SUCCEEDED" }, goalStateMarkdown: "# Goal State\n\nVerified.\n", workItemProposal: null, humanRequest: null });
  assert.equal((await store.readWorkItem(item.id)).state, "REVIEWED");
  assert.equal((await store.readGoal(goal.id)).activeWorkItemId, null);
  assert.equal((await store.readDirection(goal.id, staged.id)).status, "SUCCEEDED");
});

test("Core Goal revision changes invalidate an in-flight Supervisor decision", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const { store, goal } = await activeGoal(fx);
  const cycle = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, cycle.id);
  await store.writeGoalState(goal.id, "# Goal State\n\nPRESERVE_ME\n");
  const next = await store.createCoreGoalRevision(goal.id, { markdown: `${CORE_GOAL}\nChanged.\n`, source: "USER_EDITED" });
  const current = await store.readGoal(goal.id);
  await store.activateCoreGoalRevision(goal.id, next.revision, next.sha256, current.revision);
  assert.match((await store.readGoalState(goal.id)).markdown, /PRESERVE_ME/);
  await assert.rejects(store.commitSupervisorDecision(goal.id, cycle.id, { decision: "NO_ACTION", directionUpdate: null, goalStateMarkdown: null, workItemProposal: null, humanRequest: null }), { code: "CORE_GOAL_REVISION_CHANGED" });
});

test("single Agent Run slot rejects a second owner", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const { store, goal } = await activeGoal(fx);
  const permission = await store.createSupervisorPermission(goal.id);
  const input = { role: "SUPERVISOR", goalId: goal.id, cycleId: null, sessionId: goal.supervisorSessionId, pid: process.pid, processStartTime: null, tokenHash: sha256("token"), permissionSnapshotId: permission.id };
  const run = await store.acquireAgentRun(input);
  await assert.rejects(store.acquireAgentRun(input), { code: "AGENT_SLOT_OCCUPIED" });
  assert.equal(await store.releaseAgentRun(run.id), true);
  assert.equal(await store.activeAgentRun(), null);
});

test("Work Item tool budget is an atomic hard counter", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const { store, goal } = await activeGoal(fx);
  const cycle = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, cycle.id);
  const direction = await store.stageDirection(goal.id, cycle.id, { intent: "bounded tools" });
  const decision = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id, { budgetHint: { maxToolCalls: 1 } }), humanRequest: null });
  const runId = "run_00000000000000ABCD";
  await store.updateWorkItem(decision.workItemId, (item) => { item.state = "RUNNING"; item.runId = runId; });
  assert.deepEqual(await store.consumeToolBudget(decision.workItemId, runId, "read"), { used: 1, limit: 1 });
  await assert.rejects(store.consumeToolBudget(decision.workItemId, runId, "bash"), { code: "BUDGET_EXHAUSTED" });
});

test("scheduler queue prevents one Goal from monopolizing consecutive non-review Runs", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  fx.config.scheduler.maxConsecutiveGoalRuns = 1;
  const store = await new StateStore(fx.config).initialize();
  const high = await store.createGoal({ title: "High", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 100 });
  const low = await store.createGoal({ title: "Low", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 1 });
  const first = await store.takeNextJob();
  assert.equal(first.goalId, high.id);
  await store.finishJob(first.id, "COMPLETED");
  await store.enqueueJob({ type: "GOAL_DESIGN", goalId: high.id, priority: 100, reason: "again" });
  const second = await store.takeNextJob();
  assert.equal(second.goalId, low.id);
});
