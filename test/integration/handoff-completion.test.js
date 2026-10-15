import test from "node:test";
import assert from "node:assert/strict";
import { StateStore } from "../../src/store/state-store.js";
import { ContextManager } from "../../src/context/context-manager.js";
import { Scheduler } from "../../src/scheduler/scheduler.js";
import { PiWorkError } from "../../src/core/errors.js";
import { fixture, CORE_GOAL, brief, handoff } from "../helpers.js";

async function setup(t, execute) {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  t.after(() => fx.cleanup());
  const goal = await store.createGoal({ title: "Handoff boundary", initialPrompt: "test", workspacePath: fx.workspace });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  await store.finishJob((await store.takeNextJob()).id, "COMPLETED");
  const plan = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, plan.id);
  const direction = await store.stageDirection(goal.id, plan.id, { intent: "test" });
  await store.commitSupervisorDecision(goal.id, plan.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  const job = await store.takeNextJob();
  assert.equal(job.type, "WORKER_RUN");
  const fakePi = { async run(run) {
    await run.onSpawn({ pid: process.pid, processStartTime: null, client: fakePi });
    return execute({ run, store, goal, job, scheduler });
  }, async abort() {} };
  const scheduler = new Scheduler(fx.config, { store, pi: fakePi, contextManager: new ContextManager(fx.config, store), browser: { async closeRun() {} } });
  return { store, goal, job, scheduler };
}

test("only a fully committed Handoff for the exact Worker Run signals completion", async t => {
  let receipt;
  const { store, goal, job, scheduler } = await setup(t, async ({ run, store, goal, job }) => {
    const active = await store.activeAgentRun();
    for (const scope of [{ goalId: "other" }, { workItemId: "other" }, { runId: "other" }]) {
      store.emit("event", { type: "work_item.handoff_committed", goalId: goal.id, workItemId: job.workItemId, runId: active.id, data: {}, ...scope });
      assert.equal(run.handoffSignal.aborted, false);
    }
    await assert.rejects(store.publishHandoff(job.workItemId, handoff({ outcome: "invalid" })), { code: "VALIDATION_FAILED" });
    assert.equal(run.handoffSignal.aborted, false);
    const report = await store.publishHandoff(job.workItemId, handoff());
    assert.equal(run.handoffSignal.aborted, true);
    receipt = run.handoffSignal.reason;
    assert.equal(receipt.handoffId, report.id);
    assert.equal((await store.readHandoff(job.workItemId)).id, report.id);
    assert.equal((await store.readWorkItem(job.workItemId)).state, "HANDOFF_READY");
    assert.ok((await store.readQueue()).jobs.some(queued => queued.id === receipt.reviewJobId && queued.state === "PENDING"));
    await assert.rejects(store.consumeToolBudget(job.workItemId, active.id, "write"), { code: "REVISION_CONFLICT" });
    return { stats: { tokens: 2 }, acceptedHandoff: receipt, cleanupWarning: "mock cleanup timeout" };
  });
  const listeners = store.listenerCount("event");
  await scheduler.runWorker(job); await store.finishJob(job.id, "COMPLETED");
  assert.equal(store.listenerCount("event"), listeners);
  assert.equal(await store.activeAgentRun(), null);
  const events = await store.readEvents({ goalId: goal.id });
  assert.equal(events.filter(event => event.type === "work_item.handoff_committed").length, 1);
  assert.ok(events.find(event => event.type === "worker.cleanup_warning" && event.data.handoffId === receipt.handoffId));
  assert.equal((await store.readQueue()).jobs.filter(queued => queued.type === "SUPERVISOR_REVIEW" && queued.state === "PENDING").length, 1);
});

test("a model finishing without publication is not a completed Worker", async t => {
  const { store, job, scheduler } = await setup(t, async () => ({ assistantText: "I submitted everything" }));
  await assert.rejects(scheduler.runWorker(job), { code: "VALIDATION_FAILED" });
  assert.equal(await store.activeAgentRun(), null);
  assert.equal(store.listenerCount("event"), 0);
});

test("an enqueue failure cannot signal success; recovery preserves and queues the saved Handoff", async t => {
  let signaled;
  const failure = new PiWorkError("REVISION_CONFLICT", "mock queue write failed");
  const { store, goal, job, scheduler } = await setup(t, async ({ run, store, job }) => {
    const enqueue = store.enqueueJob.bind(store);
    t.mock.method(store, "enqueueJob", async input => {
      if (input.type === "SUPERVISOR_REVIEW") throw failure;
      return enqueue(input);
    });
    try { await store.publishHandoff(job.workItemId, handoff()); }
    finally { signaled = run.handoffSignal.aborted; store.enqueueJob.mock.restore(); }
  });
  await assert.rejects(scheduler.runWorker(job), error => error === failure);
  assert.equal(signaled, false);
  assert.equal((await store.readWorkItem(job.workItemId)).state, "HANDOFF_READY");
  assert.equal((await store.readEvents({ goalId: goal.id })).some(event => event.type === "work_item.handoff_committed"), false);
  await store.finishJob(job.id, "FAILED", { code: failure.code, message: failure.message });
  await scheduler.recoverJob(job, failure); await scheduler.recoverJob(job, failure);
  const queue = await store.readQueue();
  assert.equal(queue.jobs.find(queued => queued.id === job.id).state, "FAILED");
  assert.equal(queue.jobs.filter(queued => queued.type === "SUPERVISOR_REVIEW" && queued.state === "PENDING").length, 1);
  assert.equal(await store.activeAgentRun(), null);
});

test("ignoring a failed publish tool response cannot complete a file-only Handoff", async t => {
  const { store, job, scheduler } = await setup(t, async ({ run, store, job }) => {
    t.mock.method(store, "enqueueJob", async () => { throw new Error("mock enqueue failed"); });
    await assert.rejects(store.publishHandoff(job.workItemId, handoff()), /mock enqueue failed/);
    store.enqueueJob.mock.restore();
    assert.equal(run.handoffSignal.aborted, false);
    return { assistantText: "The report file exists, so I am done" };
  });
  await assert.rejects(scheduler.runWorker(job), { code: "VALIDATION_FAILED" });
  await scheduler.recoverJob(job, new Error("incomplete publication"));
  assert.equal((await store.readQueue()).jobs.filter(queued => queued.type === "SUPERVISOR_REVIEW" && queued.state === "PENDING").length, 1);
});

test("a saved Handoff cannot mask a genuine Pi Run error", async t => {
  const failure = new PiWorkError("BUDGET_EXHAUSTED", "real pre-commit turn limit");
  const { store, job, scheduler } = await setup(t, async ({ store, job }) => {
    await store.publishHandoff(job.workItemId, handoff());
    throw failure;
  });
  await assert.rejects(scheduler.runWorker(job), error => error === failure);
  await scheduler.recoverJob(job, failure);
  assert.equal((await store.readQueue()).jobs.filter(queued => queued.type === "SUPERVISOR_REVIEW" && queued.state === "PENDING").length, 1);
  assert.equal((await store.readWorkItem(job.workItemId)).state, "HANDOFF_READY");
});

for (const published of [false, true]) {
  test(`pausing ${published ? "after" : "before"} Handoff keeps the Goal stopped and preserves reviewability`, async t => {
    let entered; const started = new Promise(resolve => { entered = resolve; });
    const { store, goal, job, scheduler } = await setup(t, async ({ run, store, job }) => {
      if (published) await store.publishHandoff(job.workItemId, handoff());
      entered();
      await new Promise((resolve, reject) => run.signal.addEventListener("abort", () => reject(run.signal.reason), { once: true }));
    });
    const running = scheduler.runWorker(job);
    const rejected = assert.rejects(running, { code: "WORKER_INTERRUPTED" });
    await started;
    await store.controlGoal(goal.id, "pause", "user paused");
    assert.equal(await scheduler.abortGoal("other-goal"), false);
    assert.equal(await scheduler.abortGoal(goal.id), true);
    await rejected;
    await scheduler.recoverJob(job, new PiWorkError("WORKER_INTERRUPTED", "user paused"));
    assert.equal((await store.readGoal(goal.id)).state, "PAUSED");
    assert.equal((await store.readWorkItem(job.workItemId)).state, published ? "HANDOFF_READY" : "NEEDS_REVIEW");
    assert.equal(await store.takeNextJob(), null, "no automatic resumption after pause");
    assert.equal(await store.activeAgentRun(), null);
    assert.equal(store.listenerCount("event"), 0);
  });
}
