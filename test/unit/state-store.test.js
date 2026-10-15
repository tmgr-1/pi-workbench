import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { StateStore } from "../../src/store/state-store.js";
import { loadConfig } from "../../src/core/config.js";
import { sha256 } from "../../src/core/fs.js";
import { fixture, CORE_GOAL, brief, handoff } from "../helpers.js";

const execFileAsync = promisify(execFile);

async function activeGoal(fx) {
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Test", initialPrompt: "Build a result", background: "", workspacePath: fx.workspace, priority: 50 });
  const revision = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, revision.revision, revision.sha256, goal.revision);
  return { store, goal: await store.readGoal(goal.id), revision };
}

test("Goal workspace subpaths are created without permitting path traversal", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const input = { title: "Workspace", initialPrompt: "test", background: "", priority: 50 };
  const created = await store.createGoal({ ...input, workspaceSubpath: "team/new-project" });
  const expected = join(fx.config.paths.workspaceRoot, "team", "new-project");
  assert.equal(created.workspacePath, expected);
  assert.equal((await stat(expected)).isDirectory(), true);

  for (const workspaceSubpath of ["../escape", "team/../escape", "team//escape", "team/./escape", ".", fx.workspace, "team\\escape"]) {
    await assert.rejects(store.createGoal({ ...input, workspaceSubpath }), { code: "VALIDATION_FAILED" });
  }
  await assert.rejects(store.createGoal(input), { code: "VALIDATION_FAILED" });
  await assert.rejects(store.createGoal({ ...input, workspacePath: fx.workspace, workspaceSubpath: "duplicate" }), { code: "VALIDATION_FAILED" });

  const outside = join(fx.root, "outside");
  await mkdir(outside);
  await symlink(outside, join(fx.config.paths.workspaceRoot, "outside-link"), "dir");
  await assert.rejects(store.createGoal({ ...input, workspaceSubpath: "outside-link/must-not-exist" }), { code: "PERMISSION_DENIED" });
  await assert.rejects(stat(join(outside, "must-not-exist")), { code: "ENOENT" });
});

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

test("a human question stops dispatch and requires an answer to that cycle before resume", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const { store, goal } = await activeGoal(fx);
  const cycle = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, cycle.id);
  await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "ASK_HUMAN", humanRequest: "May I expand the scope?", directionUpdate: null, goalStateMarkdown: null, workItemProposal: null });
  const stopped = await store.readGoal(goal.id);
  assert.equal(stopped.state, "WAITING_HUMAN");
  assert.deepEqual(stopped.stopReason, { type: "ASK_HUMAN", message: "May I expand the scope?", cycleId: cycle.id, at: stopped.stopReason.at });
  await assert.rejects(store.controlGoal(goal.id, "pause", "not allowed"), { code: "REVISION_CONFLICT" });
  await store.enqueueJob({ type: "RECOVERY_REVIEW", goalId: goal.id, priority: 200, reason: "test-recovery" });
  assert.equal(await store.takeNextJob(), null);
  const pendingBefore = (await store.readQueue()).jobs.filter((job) => job.state === "PENDING").length;
  await assert.rejects(store.controlGoal(goal.id, "resume", "test"), { code: "HUMAN_ANSWER_REQUIRED" });
  assert.equal((await store.readQueue()).jobs.filter((job) => job.state === "PENDING").length, pendingBefore);
  await store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "An unrelated note" });
  await assert.rejects(store.controlGoal(goal.id, "resume", "test"), { code: "HUMAN_ANSWER_REQUIRED" });
  await store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Yes, within the test workspace", replyToCycleId: cycle.id });
  const permission = await store.createSupervisorPermission(goal.id);
  const run = await store.acquireAgentRun({ role: "SUPERVISOR", goalId: goal.id, cycleId: null, sessionId: goal.supervisorSessionId, pid: process.pid, processStartTime: null, tokenHash: sha256("token"), permissionSnapshotId: permission.id });
  await assert.rejects(store.controlGoal(goal.id, "resume", "test"), { code: "AGENT_SLOT_OCCUPIED" });
  await store.releaseAgentRun(run.id);
  const resumed = await store.controlGoal(goal.id, "resume", "test");
  assert.equal(resumed.state, "ACTIVE");
  assert.equal(resumed.stopReason, null);
});

test("pause reason survives reload; recovery acknowledgement is explicit and normal processes do not block resume", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const { store, goal } = await activeGoal(fx);
  const cycle = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, cycle.id);
  const direction = await store.stageDirection(goal.id, cycle.id, { intent: "Work that may be interrupted" });
  const decision = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  await store.updateWorkItem(decision.workItemId, (item) => { item.state = "NEEDS_REVIEW"; });
  await store.controlGoal(goal.id, "pause", "check side effects");
  assert.equal((await store.readGoal(goal.id)).stopReason.message, "check side effects");
  await store.enqueueJob({ type: "RECOVERY_REVIEW", goalId: goal.id, workItemId: decision.workItemId, priority: 200, reason: "test-paused-recovery" });
  assert.equal(await store.takeNextJob(), null);
  const originalProcessSlot = store.processSlot.bind(store);
  store.processSlot = async () => ({ occupied: true, job: { goalId: goal.id, state: "NEEDS_REVIEW" } });
  await assert.rejects(store.controlGoal(goal.id, "resume", "test", undefined, { reviewedRecoveryWorkItemId: decision.workItemId }), { code: "PROCESS_SLOT_NEEDS_REVIEW" });
  store.processSlot = async () => ({ occupied: true, job: { goalId: goal.id, state: "RUNNING" } });
  await assert.rejects(store.controlGoal(goal.id, "resume", "test"), { code: "RECOVERY_REVIEW_REQUIRED" });
  const resumed = await store.controlGoal(goal.id, "resume", "test", undefined, { reviewedRecoveryWorkItemId: decision.workItemId });
  assert.equal(resumed.state, "ACTIVE");
  store.processSlot = originalProcessSlot;
});

test("a completion proposal requires an explicit continue decision", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const { store, goal } = await activeGoal(fx);
  const cycle = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, cycle.id);
  await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "PROPOSE_SATISFIED", humanRequest: "The result looks complete", directionUpdate: null, goalStateMarkdown: null, workItemProposal: null });
  await assert.rejects(store.controlGoal(goal.id, "resume", "test"), { code: "HUMAN_DECISION_REQUIRED" });
  assert.equal((await store.controlGoal(goal.id, "resume", "test", undefined, { decision: "continue" })).state, "ACTIVE");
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

test("an existing Goal uses updated budgets for future Workers without rewriting past Work Items or counters", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const defaults = await loadConfig();
  fx.config.worker.defaultBudget = { tokenLimit: null, timeLimitSeconds: 1800, maxTurns: 15, maxToolCalls: 100 };
  fx.config.supervisor.maxAutoCyclesPerDay = 20;
  const { store, goal } = await activeGoal(fx);
  const plan = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, plan.id);
  const direction = await store.stageDirection(goal.id, plan.id, { intent: "existing project" });
  const first = await store.commitSupervisorDecision(goal.id, plan.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  const originalBudget = (await store.readWorkItem(first.workItemId)).budget;
  await store.updateWorkItem(first.workItemId, item => { item.state = "RUNNING"; });
  await store.publishHandoff(first.workItemId, handoff());
  const stopped = await store.controlGoal(goal.id, "pause", "upgrade budgets");
  fx.config.worker.defaultBudget = defaults.worker.defaultBudget;
  fx.config.supervisor.maxAutoCyclesPerDay = defaults.supervisor.maxAutoCyclesPerDay;
  const restarted = await new StateStore(fx.config).initialize();
  assert.equal((await restarted.readGoal(goal.id)).state, "PAUSED");
  await restarted.controlGoal(goal.id, "resume", "budget update");
  const review = await restarted.createCycle(goal.id, "REVIEW", [first.workItemId]);
  await restarted.markCoreGoalRead(goal.id, review.id);
  const next = await restarted.commitSupervisorDecision(goal.id, review.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  assert.deepEqual((await restarted.readWorkItem(next.workItemId)).budget, defaults.worker.defaultBudget);
  assert.deepEqual((await restarted.readWorkItem(first.workItemId)).budget, originalBudget);
  assert.equal((await restarted.readGoal(goal.id)).workspacePath, stopped.workspacePath);
  assert.equal((await restarted.readGoal(goal.id, { internal: true })).autoCycleCount, 2, "existing cycle count is not reset");
});

test("Work Item inherits no token cap by default and can opt into a finite cap", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const { store, goal } = await activeGoal(fx);
  const cycle = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, cycle.id);
  const direction = await store.stageDirection(goal.id, cycle.id, { intent: "uncapped work" });
  const decision = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  assert.equal((await store.readWorkItem(decision.workItemId)).budget.tokenLimit, null);

  const hinted = await fixture(); t.after(() => hinted.cleanup());
  const hintedGoal = await activeGoal(hinted);
  const hintedCycle = await hintedGoal.store.createCycle(hintedGoal.goal.id, "PLAN", []);
  await hintedGoal.store.markCoreGoalRead(hintedGoal.goal.id, hintedCycle.id);
  const hintedDirection = await hintedGoal.store.stageDirection(hintedGoal.goal.id, hintedCycle.id, { intent: "hinted work" });
  const hintedDecision = await hintedGoal.store.commitSupervisorDecision(hintedGoal.goal.id, hintedCycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(hintedDirection.id, { budgetHint: { tokenLimit: 12_000 } }), humanRequest: null });
  assert.equal((await hintedGoal.store.readWorkItem(hintedDecision.workItemId)).budget.tokenLimit, 12_000);

  const next = await fixture(); t.after(() => next.cleanup());
  next.config.worker.defaultBudget.tokenLimit = 20_000;
  const limited = await activeGoal(next);
  const limitedCycle = await limited.store.createCycle(limited.goal.id, "PLAN", []);
  await limited.store.markCoreGoalRead(limited.goal.id, limitedCycle.id);
  const limitedDirection = await limited.store.stageDirection(limited.goal.id, limitedCycle.id, { intent: "limited work" });
  const limitedDecision = await limited.store.commitSupervisorDecision(limited.goal.id, limitedCycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(limitedDirection.id, { budgetHint: { tokenLimit: 30_000 } }), humanRequest: null });
  assert.equal((await limited.store.readWorkItem(limitedDecision.workItemId)).budget.tokenLimit, 20_000);
});

test("scheduler queue prevents one Goal from monopolizing consecutive non-review Runs", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  fx.config.scheduler.maxConsecutiveGoalRuns = 1;
  const store = await new StateStore(fx.config).initialize();
  const high = await store.createGoal({ title: "High", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 100 });
  const low = await store.createGoal({ title: "Low", initialPrompt: "test", background: "", workspaceSubpath: "low", priority: 1 });
  const first = await store.takeNextJob();
  assert.equal(first.goalId, high.id);
  await store.finishJob(first.id, "COMPLETED");
  await store.enqueueJob({ type: "GOAL_DESIGN", goalId: high.id, priority: 100, reason: "again" });
  const second = await store.takeNextJob();
  assert.equal(second.goalId, low.id);
});

test("an exhausted code Direction permits exactly one MAINTAINER recovery and then closes", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  fx.config.direction.maxFailures = 1;
  await execFileAsync("git", ["init", fx.workspace]);
  await writeFile(`${fx.workspace}/baseline.txt`, "baseline\n");
  await execFileAsync("git", ["-C", fx.workspace, "add", "baseline.txt"]);
  await execFileAsync("git", ["-C", fx.workspace, "-c", "user.name=Pi Workbench Test", "-c", "user.email=test@example.invalid", "commit", "-m", "baseline"]);
  const { store, goal } = await activeGoal(fx);
  const plan = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, plan.id);
  const direction = await store.stageDirection(goal.id, plan.id, { intent: "Try a code change", expectedCodeChanges: "baseline.txt" });
  const first = await store.commitSupervisorDecision(goal.id, plan.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  await store.updateWorkItem(first.workItemId, (item) => { item.state = "RUNNING"; item.runId = "run_00000000000000FAIL"; });
  await store.publishHandoff(first.workItemId, handoff({ outcome: "APPROACH_EXHAUSTED" }));

  const failedReview = await store.createCycle(goal.id, "REVIEW", [first.workItemId]);
  await store.markCoreGoalRead(goal.id, failedReview.id);
  const recoveryBrief = brief(direction.id, { role: "MAINTAINER", purpose: "Restore the recorded Git baseline" });
  const recoveryDecision = await store.commitSupervisorDecision(goal.id, failedReview.id, { decision: "CREATE_WORK_ITEM", directionUpdate: { directionId: direction.id, result: "ATTEMPT_FAILED" }, goalStateMarkdown: null, workItemProposal: recoveryBrief, humanRequest: null });
  const exhausted = await store.readDirection(goal.id, direction.id);
  assert.equal(exhausted.recoveryRequired, true);
  assert.equal(exhausted.recoveryWorkItemId, recoveryDecision.workItemId);

  const duplicate = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, duplicate.id);
  await assert.rejects(store.commitSupervisorDecision(goal.id, duplicate.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: recoveryBrief, humanRequest: null }), /one recovery Work Item/);

  await store.updateWorkItem(recoveryDecision.workItemId, (item) => { item.state = "RUNNING"; item.runId = "run_00000000000RECOVER"; });
  await store.publishHandoff(recoveryDecision.workItemId, handoff({ outcome: "LOCAL_OBJECTIVE_REACHED" }));
  const recoveryReview = await store.createCycle(goal.id, "REVIEW", [recoveryDecision.workItemId]);
  await store.markCoreGoalRead(goal.id, recoveryReview.id);
  await store.commitSupervisorDecision(goal.id, recoveryReview.id, { decision: "NO_ACTION", directionUpdate: { directionId: direction.id, result: "ABANDON" }, goalStateMarkdown: null, workItemProposal: null, humanRequest: null });
  const closed = await store.readDirection(goal.id, direction.id);
  assert.equal(closed.status, "ABANDONED");
  assert.equal(closed.recoveryCompleted, true);
});
