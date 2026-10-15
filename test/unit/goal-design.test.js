import test from "node:test";
import assert from "node:assert/strict";
import { rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { StateStore } from "../../src/store/state-store.js";
import { atomicJson, readJson } from "../../src/core/fs.js";
import { parseGoalDesignResponse } from "../../src/domain/goal-design.js";
import { fixture, CORE_GOAL } from "../helpers.js";

test("Goal Design separates conversational questions from full draft updates", () => {
  assert.equal(parseGoalDesignResponse("What should the acceptance criterion be?").markdown, null);
  assert.equal(parseGoalDesignResponse("# Core Goal candidate").markdown, null);
  assert.equal(parseGoalDesignResponse(CORE_GOAL).markdown, CORE_GOAL);
  assert.deepEqual(parseGoalDesignResponse('```json\n{"assistantMessage":"请确认范围", "markdown":null}\n```'), { assistantMessage: "请确认范围", markdown: null });
  assert.throws(() => parseGoalDesignResponse(""), /returned no text/);
  assert.throws(() => parseGoalDesignResponse('{"assistantMessage":'), /previous draft has been preserved/);
  assert.throws(() => parseGoalDesignResponse('{"assistantMessage":"ok", "markdown":""}'), /non-empty document/);
});

test("draft editing, migration, conflict protection, and explicit completion preserve user control", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Design", initialPrompt: "Build a local report", workspacePath: fx.workspace });
  const initial = (await store.readGoalDesign(goal.id)).draft;
  assert.match(initial.markdown, /Build a local report/);
  const manual = await store.saveGoalDesignDraft(goal.id, { markdown: CORE_GOAL }, initial.revision);
  assert.equal((await store.readGoal(goal.id)).state, "DESIGNING");
  const cycle = await store.createCycle(goal.id, "GOAL_DESIGN");
  await store.applyGoalDesignResponse(goal.id, cycle.id, { assistantMessage: "New candidate", markdown: `${CORE_GOAL}\nAI change` }, initial.revision);
  assert.equal((await store.readGoalDesignDraft(goal.id)).markdown, CORE_GOAL, "late AI must not overwrite a user's saved edit");
  assert.equal((await store.readCycle(goal.id, cycle.id)).decision.draftApplied, false);
  await assert.rejects(store.saveGoalDesignDraft(goal.id, { markdown: "stale" }, initial.revision), { code: "REVISION_CONFLICT" });
  await assert.rejects(store.completeGoalDesign(goal.id, initial.revision), { code: "REVISION_CONFLICT" });
  await store.completeGoalDesign(goal.id, manual.revision, goal.revision);
  assert.equal((await store.readGoal(goal.id)).state, "ACTIVE");
  assert.equal((await store.readActiveCoreGoal(goal.id)).content, CORE_GOAL);
  assert.equal((await store.readQueue()).jobs.find((job) => job.type === "GOAL_DESIGN").state, "CANCELED");
  await assert.rejects(store.saveGoalDesignDraft(goal.id, { markdown: "not designing" }, manual.revision), { code: "REVISION_CONFLICT" });
  await rm(join(store.goalDir(goal.id), "goal-design.json"));
  assert.equal((await store.readGoalDesignDraft(goal.id)).markdown, CORE_GOAL, "older data can initialize its draft from the saved charter");
});

test("starting research refuses an in-flight design job without activating a charter", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Design", initialPrompt: "test", workspacePath: fx.workspace });
  const job = await store.takeNextJob();
  await assert.rejects(store.completeGoalDesign(goal.id, 1), { code: "REVISION_CONFLICT" });
  assert.equal((await store.readGoal(goal.id)).state, "DESIGNING");
  assert.equal((await store.readGoal(goal.id)).activeCoreGoalRevision, null);
  assert.deepEqual((await store.listCoreGoalRevisions(goal.id)).items, [], "a known in-flight conflict must not create unused revisions");
  await store.finishJob(job.id, "FAILED", { message: "mock failure" });
  assert.equal((await store.readGoalDesign(goal.id)).status, "FAILED");
  await store.completeGoalDesign(goal.id, 1);
  assert.equal((await store.readGoal(goal.id)).state, "ACTIVE");
});

test("Goal Design accepts no additional message while queued, running or stopping", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "One round", initialPrompt: "test", workspacePath: fx.workspace });
  const send = () => store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Do not add to the queue" });
  const initialQueue = await store.readQueue();
  await assert.rejects(send(), { code: "GOAL_DESIGN_BUSY" });
  assert.deepEqual(await store.listMessages(goal.id), []);
  assert.deepEqual(await store.readQueue(), initialQueue);
  const job = await store.takeNextJob();
  const cycle = await store.startGoalDesignCycle(job.id, goal.id, []);
  await assert.rejects(send(), { code: "GOAL_DESIGN_BUSY" });
  const draft = await store.readGoalDesignDraft(goal.id);
  await store.requestGoalDesignInterrupt(goal.id, { jobId: job.id });
  assert.equal((await store.readGoalDesign(goal.id)).status, "STOPPING");
  await assert.rejects(send(), { code: "GOAL_DESIGN_BUSY" });
  await assert.rejects(store.applyGoalDesignResponse(goal.id, cycle.id, { assistantMessage: "late", markdown: "Never apply me" }, draft.revision, job.id), { code: "GOAL_DESIGN_INTERRUPTED" });
  assert.deepEqual(await store.readGoalDesignDraft(goal.id), draft);
  await store.cancelGoalDesignCycle(goal.id, cycle.id);
  await store.finishJob(job.id, "CANCELED");
  const design = await store.readGoalDesign(goal.id);
  assert.equal(design.status, "INTERRUPTED");
  assert.equal(design.error, null);
  assert.equal(design.activeJobId, null);
  assert.equal(design.cycles[0].state, "CANCELED");
  assert.equal((await store.readGoal(goal.id)).state, "DESIGNING");
  assert.equal(await store.takeNextJob(), null, "interruption never automatically retries");
  await send();
  assert.equal((await store.listMessages(goal.id)).length, 1);
  assert.equal((await store.readGoalDesign(goal.id)).status, "QUEUED");
});

test("queued interruption is scoped and stale requests cannot cancel a newer round", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Cancel queued", initialPrompt: "test", workspacePath: fx.workspace });
  const other = await store.createGoal({ title: "Other", initialPrompt: "test", workspaceSubpath: "other" });
  const original = (await store.readGoalDesign(goal.id)).activeJobId;
  const otherBefore = (await store.readQueue()).jobs.find(job => job.goalId === other.id);
  await assert.rejects(store.requestGoalDesignInterrupt(other.id, { jobId: original }), { code: "REVISION_CONFLICT" });
  await store.requestGoalDesignInterrupt(goal.id, { jobId: original });
  assert.equal((await store.readGoalDesign(goal.id)).status, "INTERRUPTED");
  assert.deepEqual((await store.readQueue()).jobs.find(job => job.goalId === other.id), otherBefore);
  await assert.rejects(store.startGoalDesignCycle(original, goal.id, []), { code: "GOAL_DESIGN_INTERRUPTED" });
  assert.deepEqual(await store.listCycles(goal.id), []);
  await store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "New round" });
  const next = await store.readGoalDesign(goal.id);
  assert.notEqual(next.activeJobId, original);
  await assert.rejects(store.requestGoalDesignInterrupt(goal.id, { jobId: original }), { code: "REVISION_CONFLICT" });
  assert.equal((await store.readGoalDesign(goal.id)).activeJobId, next.activeJobId);
  const requests = await Promise.allSettled(Array.from({ length: 4 }, () => store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "Repeated" })));
  assert.equal(requests.filter(result => result.status === "fulfilled").length, 0);
  assert.equal((await store.listMessages(goal.id)).length, 1);
  assert.equal((await store.readQueue()).jobs.filter(job => job.goalId === goal.id && job.state === "PENDING").length, 1);
});

test("a completed AI reply wins the interrupt race and cannot be relabeled canceled", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Finished reply", initialPrompt: "test", workspacePath: fx.workspace });
  const job = await store.takeNextJob();
  const cycle = await store.startGoalDesignCycle(job.id, goal.id, []);
  await store.applyGoalDesignResponse(goal.id, cycle.id, { assistantMessage: "Done", markdown: CORE_GOAL }, 1, job.id);
  await assert.rejects(store.requestGoalDesignInterrupt(goal.id, { jobId: job.id }), { code: "REVISION_CONFLICT" });
  assert.equal((await store.readCycle(goal.id, cycle.id)).state, "DECIDED");
  assert.equal((await store.readGoalDesignDraft(goal.id)).markdown, CORE_GOAL);
  await store.finishJob(job.id, "COMPLETED");
  assert.equal((await store.readGoalDesign(goal.id)).status, "READY");
});

test("workspace claims reject duplicates, aliases, overlaps, races, and abandoned reuse", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const input = { title: "Claim", initialPrompt: "test", workspacePath: fx.workspace };
  const results = await Promise.allSettled([store.createGoal(input), store.createGoal(input)]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.find((result) => result.status === "rejected").reason.code, "REVISION_CONFLICT");
  const goal = results.find((result) => result.status === "fulfilled").value;
  await symlink(fx.workspace, join(fx.config.paths.workspaceRoot, "alias"));
  await assert.rejects(store.createGoal({ ...input, workspacePath: join(fx.config.paths.workspaceRoot, "alias") }), { code: "REVISION_CONFLICT" });
  await assert.rejects(store.createGoal({ title: "Nested", initialPrompt: "test", workspaceSubpath: "workspace/nested" }), { code: "REVISION_CONFLICT" });
  await store.controlGoal(goal.id, "abandon");
  await assert.rejects(store.createGoal(input), { code: "REVISION_CONFLICT" });
  await assert.rejects(store.createMessage(goal.id, { type: "GOAL_FEEDBACK", content: "try again" }), { code: "REVISION_CONFLICT" });
  await assert.rejects(store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_EDITED" }), { code: "REVISION_CONFLICT" });
  assert.equal((await store.readQueue()).jobs[0].state, "CANCELED");
  assert.match((await store.readGoalDesignDraft(goal.id)).markdown, /test/);
});

test("legacy overlapping workspace records cannot activate or execute without moving user files", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const first = await store.createGoal({ title: "Historical Goal", initialPrompt: "test", workspacePath: fx.workspace });
  const second = await store.createGoal({ title: "Legacy duplicate", initialPrompt: "test", workspaceSubpath: "independent" });
  const secondPath = join(store.goalDir(second.id), "state.json");
  const legacy = await readJson(secondPath);
  legacy.workspace = first.workspacePath;
  await atomicJson(secondPath, legacy);
  const design = await store.readGoalDesign(second.id);
  assert.equal(design.workspaceConflict.goalId, first.id);
  await assert.rejects(store.completeGoalDesign(second.id, design.draft.revision), { code: "REVISION_CONFLICT" });
  await assert.rejects(store.assertExclusiveGoalWorkspace(first.id), { code: "REVISION_CONFLICT" });
  assert.equal((await store.readGoal(second.id)).activeCoreGoalRevision, null);
  assert.deepEqual((await store.listCoreGoalRevisions(second.id)).items, []);
  assert.equal((await store.readGoal(first.id)).workspacePath, fx.workspace);
  assert.equal((await store.readGoalDesignDraft(second.id)).markdown, design.draft.markdown);
});
