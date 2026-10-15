import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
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

for (const blocked of [false, true]) {
  test(blocked ? "Scheduler waits for its polling timer after queue lock contention" : "an idle Scheduler does not continuously reacquire the queue lock", async t => {
    const store = new EventEmitter();
    let polls = 0;
    const scheduler = new Scheduler({ scheduler: { pollIntervalMs: 60000 } }, { store });
    store.takeNextJob = async () => {
      // Bound the old busy loop so a regression fails instead of hanging tests.
      if (++polls >= 5) scheduler.running = false;
      if (blocked) throw new Error("State lock is occupied");
      return null;
    };
    t.after(() => scheduler.stop());
    scheduler.start("http://127.0.0.1:1");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(polls, 1);
    assert.equal(scheduler.pumping, false);
    assert.equal(scheduler.running, true);
  });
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
          assert.match(run.prompt, /Worker Handoff \(complete JSON\)/);
          assert.match(run.prompt, /READ_THE_ENTIRE_HANDOFF_TAIL/);
          assert.match(run.prompt, /goal_state_update/);
          await store.markCoreGoalRead(active.goalId, cycle.id);
          const current = await store.readGoal(active.goalId);
          await store.commitSupervisorDecision(active.goalId, cycle.id, { decision: "NO_ACTION", directionUpdate: { directionId: current.activeDirectionId, result: "SUCCEEDED" }, goalStateMarkdown: "# Goal State\n\nReviewed.\n", workItemProposal: null, humanRequest: null });
        }
      } else {
        await store.publishHandoff(active.workItemId, handoff({ resourcesToClean: ["READ_THE_ENTIRE_HANDOFF_TAIL"] }));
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

test("two approval decisions and a Handoff produce one Review, then the next Worker without redundant model calls", async t => {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Merged review", initialPrompt: "test", workspacePath: fx.workspace });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  const calls = []; const approvals = []; let direction; let workers = 0;
  const fakePi = { async run(run) {
    await run.onSpawn({ pid: process.pid, processStartTime: null, client: fakePi });
    const active = await store.activeAgentRun();
    if (run.role === "WORKER") {
      calls.push(`WORKER${++workers}`);
      if (workers === 1) for (const name of ["one", "two"]) {
        const approval = await store.requestApproval({ goalId: goal.id, workItemId: active.workItemId, runId: active.id, type: "filesystem.read", reason: name, requestedScope: { path: `${fx.root}/${name}`, access: "read", recursive: false } });
        await store.decideApproval(approval.id, { decision: "approve", grantMode: "goal" }, 1);
        approvals.push(approval.id);
      }
      const report = await store.publishHandoff(active.workItemId, handoff({ resourcesToClean: ["FULL_HANDOFF_TAIL"] }));
      if (workers === 1) {
        const batches = (await store.readQueue()).jobs.filter(job => job.state === "PENDING" && job.type === "SUPERVISOR_REVIEW");
        assert.equal(batches.length, 1);
        assert.deepEqual(new Set(batches[0].reasons), new Set([...approvals.map(id => `approval:${id}`), `handoff:${report.id}`]));
      }
    } else {
      const cycle = await store.readCycle(goal.id, active.cycleId);
      calls.push(cycle.type);
      await store.markCoreGoalRead(goal.id, cycle.id);
      if (cycle.type === "PLAN") direction = await store.stageDirection(goal.id, cycle.id, { intent: "test" });
      else {
        assert.match(run.prompt, /Worker Handoff \(complete JSON\)/);
        assert.match(run.prompt, /FULL_HANDOFF_TAIL/);
        if (workers === 1) for (const id of approvals) assert.ok(cycle.triggerRefs.includes(`approval:${id}`));
      }
      await store.commitSupervisorDecision(goal.id, cycle.id, { decision: workers < 2 ? "CREATE_WORK_ITEM" : "DORMANT_GOAL", directionUpdate: null, goalStateMarkdown: null, workItemProposal: workers < 2 ? brief(direction.id) : null, humanRequest: null });
    }
    return { assistantText: "mock", stats: {}, state: {} };
  } };
  const scheduler = new Scheduler(fx.config, { store, pi: fakePi, contextManager: new ContextManager(fx.config, store), browser: { async closeRun() {} } });
  t.after(async () => { await scheduler.stop(); await fx.cleanup(); });
  scheduler.start("http://127.0.0.1:1");
  await waitUntil(async () => (await store.readGoal(goal.id)).state === "DORMANT" && !scheduler.current && !await store.activeAgentRun() && !(await store.readQueue()).jobs.some(job => job.goalId === goal.id && job.state === "RUNNING"));
  assert.deepEqual(calls, ["PLAN", "WORKER1", "REVIEW", "WORKER2", "REVIEW"]);
  assert.equal((await store.readGoal(goal.id, { internal: true })).autoCycleCount, 3);
  assert.equal((await store.listWorkItems(goal.id)).filter(item => item.state === "REVIEWED").length, 2);
});

test("new decisions during a Review keep one follow-up batch; old replay is removed after restart even at the same timestamp", async t => {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Review race", initialPrompt: "test", workspacePath: fx.workspace });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  await store.finishJob((await store.takeNextJob()).id, "COMPLETED");
  const plan = await store.createCycle(goal.id, "PLAN", []); await store.markCoreGoalRead(goal.id, plan.id);
  const direction = await store.stageDirection(goal.id, plan.id, { intent: "test" });
  const decision = await store.commitSupervisorDecision(goal.id, plan.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  const worker = await store.takeNextJob();
  await store.updateWorkItem(decision.workItemId, item => { item.state = "RUNNING"; });
  const request = name => store.requestApproval({ goalId: goal.id, workItemId: decision.workItemId, runId: worker.id, type: "filesystem.read", reason: name, requestedScope: { path: `${fx.root}/${name}`, access: "read", recursive: false } });
  const first = await request("first"); const later = await request("later");
  await store.decideApproval(first.id, { decision: "approve", grantMode: "goal" }, 1);
  await store.publishHandoff(decision.workItemId, handoff()); await store.finishJob(worker.id, "COMPLETED");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let entered; const started = new Promise(resolve => { entered = resolve; });
  let release; const gate = new Promise(resolve => { release = resolve; });
  let rounds = 0;
  const fakePi = { async run(run) {
    await run.onSpawn({ pid: process.pid, processStartTime: null, client: fakePi });
    const active = await store.activeAgentRun();
    const cycle = await store.readCycle(goal.id, active.cycleId);
    if (++rounds === 1) { entered(); await gate; }
    else { assert.deepEqual(cycle.triggerRefs, [decision.workItemId, `approval:${later.id}`]); assert.match(run.prompt, /Worker Handoff \(complete JSON\)/); }
    await store.markCoreGoalRead(goal.id, cycle.id);
    await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "NO_ACTION", directionUpdate: null, goalStateMarkdown: null, workItemProposal: null, humanRequest: null });
    return { assistantText: "mock", stats: {}, state: {} };
  } };
  const services = { store, pi: fakePi, contextManager: new ContextManager(fx.config, store), browser: { async closeRun() {} } };
  const scheduler = new Scheduler(fx.config, services);
  t.after(async () => { release(); await scheduler.stop(); await fx.cleanup(); });
  const initial = await store.takeNextJob();
  const running = scheduler.runSupervisor(initial);
  await started;
  await store.decideApproval(later.id, { decision: "approve", grantMode: "goal" }, 1);
  await store.enqueueJob({ type: "SUPERVISOR_REVIEW", goalId: goal.id, workItemId: decision.workItemId, reason: `approval:${first.id}` });
  const during = await store.readQueue();
  assert.deepEqual(during.jobs.find(job => job.id === initial.id).reasons, initial.reasons, "running input is immutable");
  assert.equal(during.jobs.filter(job => job.state === "PENDING" && job.type === "SUPERVISOR_REVIEW").length, 1);
  release(); await running; await store.finishJob(initial.id, "COMPLETED");
  const restarted = await new StateStore(fx.config).initialize();
  const next = await restarted.takeNextJob();
  assert.deepEqual(next.reasons, [`approval:${later.id}`]);
  const scheduler2 = new Scheduler(fx.config, { ...services, store: restarted });
  await scheduler2.runSupervisor(next); await restarted.finishJob(next.id, "COMPLETED");
  assert.equal(await restarted.takeNextJob(), null);
  assert.equal(rounds, 2);
});

test("a successful Supervisor Cycle marks only its captured user messages processed", async (t) => {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Design", initialPrompt: "shape goal", background: "", workspacePath: fx.workspace, priority: 50 });
  await store.finishJob((await store.takeNextJob()).id, "COMPLETED");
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
  await scheduler.runSupervisor(await store.takeNextJob());
  assert.equal((await store.listMessages(goal.id))[0].state, "PROCESSED");
});

test("design rounds include current draft and feedback but reject more input until the reply finishes", async (t) => {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Chat", initialPrompt: "design a report", workspacePath: fx.workspace });
  await store.finishJob((await store.takeNextJob()).id, "COMPLETED");
  const first = await store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Must work offline" });
  assert.equal((await store.readQueue()).jobs.filter((job) => job.state === "PENDING").length, 1);
  let round = 0; let during;
  const fakePi = {
    async run(run) {
      assert.match(run.prompt, /Current editable Core Goal draft/);
      if (++round === 1) {
        assert.match(run.prompt, /Must work offline/);
        await assert.rejects(store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Include a checksum" }), { code: "GOAL_DESIGN_BUSY" });
        return { assistantText: JSON.stringify({ assistantMessage: "Added offline verification", markdown: `${CORE_GOAL}\nOffline verification required.` }) };
      }
      assert.match(run.prompt, /Offline verification required/);
      assert.match(run.prompt, /Include a checksum/);
      assert.match(run.prompt, /Added offline verification/);
      return { assistantText: JSON.stringify({ assistantMessage: "Which checksum format?", markdown: null }) };
    },
  };
  const scheduler = new Scheduler(fx.config, { store, pi: fakePi, contextManager: new ContextManager(fx.config, store), browser: { async closeRun() {} } });
  t.after(async () => { await scheduler.stop(); await fx.cleanup(); });
  const job = await store.takeNextJob();
  await scheduler.runSupervisor(job); await store.finishJob(job.id, "COMPLETED");
  during = await store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Include a checksum" });
  const draft = await store.readGoalDesignDraft(goal.id);
  const messages = await store.listMessages(goal.id);
  assert.equal(messages.find((message) => message.id === first.id).state, "PROCESSED");
  assert.equal(messages.find((message) => message.id === during.id).state, "PENDING");
  const next = await store.takeNextJob();
  await scheduler.runSupervisor(next); await store.finishJob(next.id, "COMPLETED");
  assert.equal((await store.readGoalDesignDraft(goal.id)).markdown, draft.markdown);
  assert.equal((await store.readGoalDesign(goal.id)).cycles.at(-1).decision.assistantMessage, "Which checksum format?");
  assert.equal((await store.readGoal(goal.id)).state, "DESIGNING");
});

test("failed design reports a terminal cycle and retains pending feedback for retry", async (t) => {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Failure", initialPrompt: "test", workspacePath: fx.workspace });
  await store.finishJob((await store.takeNextJob()).id, "COMPLETED");
  await store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Keep this input" });
  const scheduler = new Scheduler(fx.config, { store, pi: { async run() { throw new Error("mock provider unavailable"); } }, contextManager: new ContextManager(fx.config, store), browser: { async closeRun() {} } });
  t.after(async () => { await scheduler.stop(); await fx.cleanup(); });
  const job = await store.takeNextJob();
  await assert.rejects(scheduler.runSupervisor(job), /mock provider unavailable/);
  await store.finishJob(job.id, "FAILED", { message: "mock provider unavailable" });
  const design = await store.readGoalDesign(goal.id);
  assert.equal(design.status, "FAILED");
  assert.equal(design.cycles[0].state, "FAILED");
  assert.equal(design.messages[0].state, "PENDING");
  assert.match(design.draft.markdown, /test/);
  await store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Retry" });
  assert.equal((await store.readGoalDesign(goal.id)).status, "QUEUED");
});

async function verifyDesignInterruption(t, slowIdlePoll) {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Interrupt", initialPrompt: "test", workspacePath: fx.workspace });
  const original = await store.readGoalDesignDraft(goal.id);
  let started = false; let calls = 0;
  const fakePi = {
    async run(run) {
      calls += 1;
      await run.onSpawn({ pid: process.pid, processStartTime: null, client: fakePi });
      started = true;
      return new Promise((resolve, reject) => {
        if (run.signal.aborted) reject(run.signal.reason);
        else run.signal.addEventListener("abort", () => reject(run.signal.reason), { once: true });
      });
    },
    async abort() {},
  };
  const scheduler = new Scheduler(fx.config, { store, pi: fakePi, contextManager: new ContextManager(fx.config, store), browser: { async closeRun() {} } });
  let releaseIdlePoll;
  const idlePoll = new Promise(resolve => { releaseIdlePoll = resolve; });
  let interruptionFinished = false; let idlePollHeld = false;
  if (slowIdlePoll) {
    store.on("event", event => { if (event.type === "goal_design.interrupted") interruptionFinished = true; });
    const takeNextJob = store.takeNextJob.bind(store);
    t.mock.method(store, "takeNextJob", async () => {
      const job = await takeNextJob();
      if (interruptionFinished && !job) { idlePollHeld = true; await idlePoll; }
      return job;
    });
  }
  t.after(async () => { releaseIdlePoll(); await scheduler.stop({ abortCurrent: true }); await fx.cleanup(); });
  scheduler.start("http://127.0.0.1:1");
  await waitUntil(() => started);
  const jobId = (await store.readGoalDesign(goal.id)).activeJobId;
  await store.enqueueJob({ type: "GOAL_DESIGN", goalId: goal.id, reason: "legacy-extra-queued-input" });
  const result = await store.requestGoalDesignInterrupt(goal.id, { jobId });
  assert.equal(result.interruptedJobIds.length, 2);
  assert.equal(scheduler.interruptGoalDesign(goal.id, "run_000000000000000WRONG"), false);
  assert.equal(scheduler.interruptGoalDesign(goal.id, jobId), true);
  if (slowIdlePoll) {
    await waitUntil(() => idlePollHeld);
    assert.equal((await store.readGoalDesign(goal.id)).status, "INTERRUPTED");
    assert.equal(await store.activeAgentRun(), null);
    assert.equal(scheduler.current, null);
    assert.equal(scheduler.pumping, true, "an empty queue poll is not an active Agent Run");
  }
  // pumping includes ordinary empty-queue polls, not just Agent execution.
  // Wait for durable cancellation/slot release, never a gap between polls.
  await waitUntil(async () => (await store.readGoalDesign(goal.id)).status === "INTERRUPTED" && !scheduler.current && !await store.activeAgentRun());
  assert.equal(await store.activeAgentRun(), null);
  assert.equal((await store.readGoal(goal.id)).state, "DESIGNING");
  assert.deepEqual(await store.readGoalDesignDraft(goal.id), original);
  assert.ok((await store.readGoalDesign(goal.id)).cycles.every(cycle => cycle.state === "CANCELED"));
  assert.ok((await store.readQueue()).jobs.every(job => job.state === "CANCELED"));
  assert.equal((await store.readEvents({ goalId: goal.id })).some(event => event.type === "scheduler.job_failed"), false);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls, 1, "no automatic retry after cancellation");
}

for (const slowIdlePoll of [false, true]) {
  test(`interrupting a design round releases the Agent slot and cancels queued designs without automatic retry${slowIdlePoll ? " during a slow idle poll" : ""}`, t => verifyDesignInterruption(t, slowIdlePoll));
}

test("interruption before onSpawn blocks prompt startup and discards a late mock response", async t => {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Spawn race", initialPrompt: "test", workspacePath: fx.workspace });
  const original = await store.readGoalDesignDraft(goal.id);
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let proceed;
  const spawn = new Promise(resolve => { proceed = resolve; });
  let prompts = 0;
  const fakePi = { async run(run) {
    entered(); await spawn;
    await run.onSpawn({ pid: process.pid, processStartTime: null, client: fakePi });
    prompts += 1;
    return { assistantText: JSON.stringify({ assistantMessage: "late", markdown: "Do not apply" }) };
  }, async abort() {} };
  const scheduler = new Scheduler(fx.config, { store, pi: fakePi, contextManager: new ContextManager(fx.config, store), browser: { async closeRun() {} } });
  t.after(async () => { proceed(); await scheduler.stop(); await fx.cleanup(); });
  const job = await store.takeNextJob();
  const running = scheduler.runSupervisor(job);
  const failed = assert.rejects(running, { code: "GOAL_DESIGN_INTERRUPTED" });
  await started;
  await store.requestGoalDesignInterrupt(goal.id, { jobId: job.id });
  assert.equal(scheduler.interruptGoalDesign(goal.id, job.id), true);
  proceed(); await failed;
  assert.equal(prompts, 0);
  assert.equal(await store.activeAgentRun(), null);
  assert.deepEqual(await store.readGoalDesignDraft(goal.id), original);
  assert.equal((await store.listCycles(goal.id))[0].state, "CANCELED");
});

test("even a provider returning after interruption cannot publish a draft or mark input processed", async t => {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Late output", initialPrompt: "test", workspacePath: fx.workspace });
  await store.finishJob((await store.takeNextJob()).id, "COMPLETED");
  const message = await store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Preserve this input" });
  const original = await store.readGoalDesignDraft(goal.id);
  const job = await store.takeNextJob();
  const fakePi = { async run(run) {
    await run.onSpawn({ pid: process.pid, processStartTime: null, client: fakePi });
    await store.requestGoalDesignInterrupt(goal.id, { jobId: job.id });
    return { assistantText: JSON.stringify({ assistantMessage: "Too late", markdown: "Do not apply" }) };
  }, async abort() {} };
  const scheduler = new Scheduler(fx.config, { store, pi: fakePi, contextManager: new ContextManager(fx.config, store), browser: { async closeRun() {} } });
  t.after(async () => { await scheduler.stop(); await fx.cleanup(); });
  await assert.rejects(scheduler.runSupervisor(job), { code: "GOAL_DESIGN_INTERRUPTED" });
  assert.deepEqual(await store.readGoalDesignDraft(goal.id), original);
  assert.equal((await store.listMessages(goal.id)).find(item => item.id === message.id).state, "PENDING");
  assert.equal((await store.listCycles(goal.id))[0].state, "CANCELED");
});
