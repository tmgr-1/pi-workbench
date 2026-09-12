import test from "node:test";
import assert from "node:assert/strict";
import { StateStore } from "../../src/store/state-store.js";
import { ContextManager } from "../../src/context/context-manager.js";
import { Scheduler } from "../../src/scheduler/scheduler.js";
import { fixture, CORE_GOAL, brief, handoff } from "../helpers.js";

async function waitUntil(callback, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await callback();
    if (value) return value;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  throw new Error("condition timed out");
}

test("Scheduler runs Plan, Worker, and paired Review through the one Agent slot", async (t) => {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Scheduled", initialPrompt: "Run loop", background: "", workspacePath: fx.workspace, priority: 50 });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  let concurrent = 0; let maximumConcurrent = 0; let aborts = 0;
  const fakePi = {
    async run(run) {
      concurrent += 1; maximumConcurrent = Math.max(maximumConcurrent, concurrent);
      await run.onSpawn({ pid: process.pid, processStartTime: null, client: fakePi });
      const active = await store.activeAgentRun();
      if (run.role === "SUPERVISOR") {
        const cycle = await store.readCycle(active.goalId, active.cycleId);
        if (cycle.type === "PLAN") {
          await store.markCoreGoalRead(active.goalId, cycle.id);
          const direction = await store.stageDirection(active.goalId, cycle.id, { intent: "Produce the bounded result", expectedCodeChanges: "workspace" });
          await store.commitSupervisorDecision(active.goalId, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
        } else if (cycle.type === "REVIEW") {
          await store.markCoreGoalRead(active.goalId, cycle.id);
          const current = await store.readGoal(active.goalId);
          await store.commitSupervisorDecision(active.goalId, cycle.id, { decision: "NO_ACTION", directionUpdate: { directionId: current.activeDirectionId, result: "SUCCEEDED" }, goalStateMarkdown: "# Goal State\n\nReviewed.\n", workItemProposal: null, humanRequest: null });
        }
      } else {
        await store.publishHandoff(active.workItemId, handoff());
      }
      concurrent -= 1;
      return { assistantText: "mock", stats: { tokens: 1 }, state: {} };
    },
    async abort() { aborts += 1; return { aborted: true }; },
    async steer() { return { accepted: true }; },
  };
  const contextManager = new ContextManager(fx.config, store);
  const scheduler = new Scheduler(fx.config, { store, pi: fakePi, contextManager, browser: { async closeRun() {} } });
  t.after(async () => { await scheduler.stop({ abortCurrent: true }); await fx.cleanup(); });
  scheduler.start("http://127.0.0.1:1");
  const item = await waitUntil(async () => {
    const reviewed = (await store.listWorkItems(goal.id)).find((candidate) => candidate.state === "REVIEWED");
    return reviewed && !await store.activeAgentRun() && !scheduler.current ? reviewed : null;
  });
  assert.equal(item.outcome, "LOCAL_OBJECTIVE_REACHED");
  assert.equal(maximumConcurrent, 1);
  assert.equal(await store.activeAgentRun(), null);
  assert.equal(aborts, 0);
});

test("a successful Supervisor Cycle marks only its captured user messages processed", async (t) => {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Design", initialPrompt: "shape goal", background: "", workspacePath: fx.workspace, priority: 50 });
  const message = await store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Acceptance must be deterministic" });
  const fakePi = {
    async run(run) {
      await run.onSpawn({ pid: process.pid, processStartTime: null, client: fakePi });
      return { assistantText: "# Core Goal candidate", stats: {}, state: {} };
    },
    async abort() {},
  };
  const scheduler = new Scheduler(fx.config, { store, pi: fakePi, contextManager: new ContextManager(fx.config, store), browser: { async closeRun() {} } });
  t.after(async () => { await scheduler.stop(); await fx.cleanup(); });
  await scheduler.runSupervisor({ type: "GOAL_DESIGN", goalId: goal.id, workItemId: null, reason: `message:${message.id}` });
  assert.equal((await store.listMessages(goal.id))[0].state, "PROCESSED");
});
