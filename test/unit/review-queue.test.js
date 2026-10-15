import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { StateStore } from "../../src/store/state-store.js";
import { atomicJson } from "../../src/core/fs.js";
import { ids } from "../../src/core/ids.js";
import { coalescePendingReviews, jobReasons } from "../../src/scheduler/review-notifications.js";
import { fixture, CORE_GOAL, brief, handoff } from "../helpers.js";

async function setup(t) {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Review batches", initialPrompt: "test", workspacePath: fx.workspace });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  await store.finishJob((await store.takeNextJob()).id, "COMPLETED");
  const plan = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, plan.id);
  const direction = await store.stageDirection(goal.id, plan.id, { intent: "test" });
  const decision = await store.commitSupervisorDecision(goal.id, plan.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  const item = await store.readWorkItem(decision.workItemId);
  const worker = await store.takeNextJob();
  await store.updateWorkItem(item.id, current => { current.state = "RUNNING"; });
  const report = await store.publishHandoff(item.id, handoff());
  await store.finishJob(worker.id, "COMPLETED");
  const enqueue = (reason, overrides = {}) => store.enqueueJob({ type: "SUPERVISOR_REVIEW", goalId: goal.id, workItemId: item.id, reason, priority: 50, ...overrides });
  const commit = async job => {
    const cycle = await store.createCycle(goal.id, "REVIEW", [item.id, ...jobReasons(job)]);
    await store.markCoreGoalRead(goal.id, cycle.id);
    await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "NO_ACTION", directionUpdate: null, goalStateMarkdown: null, workItemProposal: null, humanRequest: null });
    await store.finishJob(job.id, "COMPLETED");
    return cycle;
  };
  return { ...fx, store, goal, item, report, enqueue, commit };
}

test("pending Review batches keep scope, oldest readiness, highest priority and all legacy notification sources", () => {
  const job = { id: "a", type: "SUPERVISOR_REVIEW", state: "PENDING", goalId: "goal-a", workItemId: "work-a", reason: "approval:one", priority: 50, readySince: "2026-01-02T00:00:00Z" };
  const queue = { jobs: [job, { ...job, id: "b", reason: "handoff:report", priority: 90, readySince: "2026-01-01T00:00:00Z" }, { ...job, id: "c", goalId: "goal-b" }, { ...job, id: "d", workItemId: "work-b" }, { ...job, id: "e", type: "RECOVERY_REVIEW" }, { ...job, id: "f", state: "RUNNING" }] };
  const running = structuredClone(queue.jobs.at(-1));
  assert.equal(coalescePendingReviews(queue), true);
  assert.deepEqual(job.reasons, ["approval:one", "handoff:report"]);
  assert.equal(job.priority, 90);
  assert.equal(job.readySince, "2026-01-01T00:00:00Z");
  assert.equal(queue.jobs[1].state, "CANCELED");
  assert.equal(queue.jobs[1].details.mergedIntoJobId, job.id);
  assert.deepEqual(queue.jobs.at(-1), running);
  assert.equal(queue.jobs.filter(candidate => candidate.state === "PENDING").length, 4);
  assert.equal(coalescePendingReviews(queue), false, "normalization is idempotent");
});

test("concurrent notifications for one Work Item atomically join one pending Review", async t => {
  const fx = await setup(t);
  const jobs = await Promise.all(Array.from({ length: 8 }, (_, index) => fx.enqueue(`approval:${index % 3}`, { priority: 50 + index })));
  assert.equal(new Set(jobs.map(job => job.id)).size, 1);
  const pending = (await fx.store.readQueue()).jobs.filter(job => job.state === "PENDING");
  assert.equal(pending.length, 1);
  assert.deepEqual(new Set(pending[0].reasons), new Set([`handoff:${fx.report.id}`, "approval:0", "approval:1", "approval:2"]));
  assert.equal(pending[0].priority, 70, "the original handoff priority is not lowered");
});

test("upgrade coalesces old reason-only queue entries on dispatch without extra Cycles", async t => {
  const fx = await setup(t);
  const queue = await fx.store.readQueue();
  const original = queue.jobs.find(job => job.state === "PENDING");
  delete original.reasons;
  queue.jobs.push(...["approval:one", "approval:two"].map(reason => ({ ...original, id: ids.run(), reason, priority: 100 })));
  await atomicJson(fx.store.paths.queue, queue);
  const restarted = await new StateStore(fx.config).initialize();
  const before = await restarted.readGoal(fx.goal.id, { internal: true });
  const job = await restarted.takeNextJob();
  assert.equal(job.id, original.id);
  assert.equal(job.priority, 100);
  assert.deepEqual(new Set(job.reasons), new Set([original.reason, "approval:one", "approval:two"]));
  const current = await restarted.readQueue();
  assert.equal(current.jobs.filter(value => value.state === "CANCELED" && value.details?.mergedIntoJobId === original.id).length, 2);
  assert.equal((await restarted.readGoal(fx.goal.id, { internal: true })).autoCycleCount, before.autoCycleCount);
});

test("committed Review receipts skip stale notifications after restart without consuming a Cycle", async t => {
  const fx = await setup(t);
  await fx.enqueue("approval:one"); await fx.enqueue("approval:two");
  const job = await fx.store.takeNextJob();
  await fx.commit(job);
  const before = await fx.store.readGoal(fx.goal.id, { internal: true });
  await fx.enqueue("approval:one"); await fx.enqueue(`handoff:${fx.report.id}`);
  const restarted = await new StateStore(fx.config).initialize();
  assert.equal(await restarted.takeNextJob(), null);
  const after = await restarted.readGoal(fx.goal.id, { internal: true });
  assert.equal(after.autoCycleCount, before.autoCycleCount);
  assert.equal(after.autoCyclesToday, before.autoCyclesToday);
  assert.ok((await restarted.readQueue()).jobs.some(value => value.details?.reason === "review-notifications-already-handled"));
  await fx.enqueue("approval:new");
  assert.deepEqual((await restarted.takeNextJob()).reasons, ["approval:new"], "a new decision for an already-reviewed Work Item is not stale");
});

test("failed or unfinished Reviews never acknowledge their captured notifications", async t => {
  const fx = await setup(t);
  const job = await fx.store.takeNextJob();
  const cycle = await fx.store.createCycle(fx.goal.id, "REVIEW", [fx.item.id, ...job.reasons], { reviewNotificationRefs: job.reasons });
  await fx.store.failCycle(fx.goal.id, cycle.id, "mock provider failure");
  await fx.store.finishJob(job.id, "FAILED");
  await fx.enqueue(job.reason);
  const restarted = await new StateStore(fx.config).initialize();
  assert.deepEqual((await restarted.takeNextJob()).reasons, job.reasons);
});

test("unknown legacy coverage and deliberate manual requests remain reviewable", async t => {
  const fx = await setup(t);
  const first = await fx.store.takeNextJob();
  await fx.commit(first);
  await fx.enqueue("approval:not-recorded-by-legacy-cycle");
  const next = await fx.store.takeNextJob();
  assert.deepEqual(next.reasons, ["approval:not-recorded-by-legacy-cycle"]);
  await fx.commit(next);
  await fx.enqueue("manual-review");
  await fx.commit(await fx.store.takeNextJob());
  await fx.enqueue("manual-review");
  const manual = await fx.store.takeNextJob();
  assert.deepEqual(manual.reasons, ["manual-review"]);
  await fx.commit(manual);
  await fx.enqueue("process:same-process-new-state");
  await fx.commit(await fx.store.takeNextJob());
  await fx.enqueue("process:same-process-new-state");
  assert.deepEqual((await fx.store.takeNextJob()).reasons, ["process:same-process-new-state"], "a process ID alone cannot prove that a new state change was seen");
  assert.equal((await fx.store.readWorkItem(fx.item.id)).state, "REVIEWED");
});
