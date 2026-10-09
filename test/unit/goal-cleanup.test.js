import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fixture } from "../helpers.js";
import { StateStore } from "../../src/store/state-store.js";
import { GoalCleanup } from "../../src/store/goal-cleanup.js";
import { IdempotencyStore } from "../../src/store/idempotency.js";
import { ProcessManager } from "../../src/process/process-manager.js";
import { atomicJson, readJson, sha256 } from "../../src/core/fs.js";
import { inspectRemoval, removeInspected } from "../../src/core/safe-removal.js";

async function setup(t) {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const manager = new ProcessManager(fx.config, store, { async spawnManaged() { throw new Error("unexpected process"); } });
  const idempotency = new IdempotencyStore(fx.config.paths.stateDir);
  const cleanup = new GoalCleanup(fx.config, { store, processManager: manager, idempotency });
  t.after(async () => { await manager.close(); await fx.cleanup(); });
  const goal = await store.createGoal({ title: "Delete me", initialPrompt: "old saved project", workspacePath: fx.workspace });
  const other = await store.createGoal({ title: "Keep me", initialPrompt: "independent project", workspaceSubpath: "other" });
  return { fx, store, manager, idempotency, cleanup, goal, other };
}

test("old abandoned Goal cleanup removes owned data, records and caches, preserving other Goals and external files", async t => {
  const { fx, store, cleanup, goal, other, idempotency } = await setup(t);
  const external = join(fx.root, "external.txt");
  await writeFile(external, "outside approval writes are not ours to delete");
  await writeFile(join(fx.workspace, "source.txt"), "original project file");
  await symlink(external, join(fx.workspace, "external-link"));
  const run = "run_00000000000000OLD1";
  const proc = "process_00000000000000OLD1";
  await store.appendEvent("agent.lifecycle", { event: "old-run" }, { goalId: goal.id, runId: run });
  const context = await store.createContext(goal.id, { kind: "HANDOFF_DETAIL", title: "old record", summary: "owned", content: "private contents" });
  const locations = [join(fx.config.browser.profileRoot, goal.id, "work_00000000000000OLD1", run), join(fx.config.paths.stateDir, "tmp", run), join(fx.config.paths.stateDir, "tmp", proc), join(store.paths.process, "jobs", proc, "artifacts")];
  for (const path of locations) { await mkdir(path, { recursive: true }); await writeFile(join(path, "owned.bin"), "owned"); }
  await atomicJson(join(store.paths.process, "jobs", proc, "state.json"), { id: proc, goalId: goal.id, state: "EXITED", pid: null });
  await atomicJson(join(store.paths.process, "jobs", proc, "spec.json"), { id: proc, goalId: goal.id });
  await store.writeIndex("processes", proc, { goalId: goal.id, path: join(store.paths.process, "jobs", proc) });
  // Legacy cache records intentionally have no goalIds metadata.
  const oldCache = join(idempotency.root, `${sha256("legacy-request")}.json`);
  await atomicJson(oldCache, { fingerprint: "old", result: goal });
  const keepCache = join(idempotency.root, `${sha256("other-request")}.json`);
  await atomicJson(keepCache, { fingerprint: "other", result: { ...other, initialPrompt: goal.id, background: context.id } });
  const scopedCache = join(idempotency.root, `${sha256("scoped-other-request")}.json`);
  await atomicJson(scopedCache, { fingerprint: "other", goalIds: [other.id], result: { ...other, reference: { id: goal.id } } });
  const sharedCache = join(fx.config.paths.cacheDir, "doctor-pi", "keep.json");
  await atomicJson(sharedCache, { shared: true });
  const token = await store.token();
  const otherBefore = await readFile(join(store.goalDir(other.id), "state.json"), "utf8");
  const abandoned = await store.controlGoal(goal.id, "abandon");
  assert.deepEqual(await cleanup.delete(goal.id, abandoned.revision), { deleted: true, goalId: goal.id, externalFilesPreserved: true });
  for (const path of [fx.workspace, store.goalDir(goal.id), ...locations, oldCache, join(store.paths.indexes, "contexts", `${context.id}.json`), join(store.paths.indexes, "processes", `${proc}.json`)]) await assert.rejects(readFile(path), { code: "ENOENT" }, path);
  assert.equal(await readFile(external, "utf8"), "outside approval writes are not ours to delete");
  assert.equal(await store.token(), token);
  assert.equal(await readFile(join(store.goalDir(other.id), "state.json"), "utf8"), otherBefore);
  assert.equal((await readJson(keepCache)).result.id, other.id);
  assert.equal((await readJson(scopedCache)).result.id, other.id);
  assert.deepEqual(await readJson(sharedCache), { shared: true });
  assert.deepEqual((await store.listGoals()).map(item => item.id), [other.id]);
  assert.ok(!(await store.readQueue()).jobs.some(job => job.goalId === goal.id));
  assert.ok(!(await store.readEvents({ limit: Infinity })).some(event => event.goalId === goal.id));
  await assert.rejects(store.appendEvent("late.callback", {}, { goalId: goal.id }), { code: "NOT_FOUND" });
  await store.createGoal({ title: "Reuse path", initialPrompt: "new", workspaceSubpath: "workspace" });
});

test("every non-abandoned state is refused before any deletion or process stop", async t => {
  const { fx, store, cleanup, goal, manager } = await setup(t);
  manager.prepareGoalDeletion = async () => { throw new Error("must not stop"); };
  for (const state of ["DESIGNING", "ACTIVE", "PAUSED", "WAITING_HUMAN", "DORMANT", "SATISFIED", "NEEDS_REVIEW"]) {
    await store.updateGoal(goal.id, current => { current.state = state; });
    await assert.rejects(cleanup.delete(goal.id), error => error.code === "GOAL_NOT_ABANDONED" && error.message.includes("请先放弃该目标"));
  }
  assert.ok(await readFile(join(store.goalDir(goal.id), "state.json")));
  await writeFile(join(fx.workspace, "still-here"), "ok");
});

test("symlink substitution and overlapping legacy workspaces refuse cleanup without deleting data", async t => {
  const { fx, store, cleanup, goal, other } = await setup(t);
  await store.controlGoal(goal.id, "abandon");
  const moved = join(fx.config.paths.workspaceRoot, "original");
  await rename(fx.workspace, moved);
  await symlink(other.workspacePath, fx.workspace);
  await assert.rejects(cleanup.delete(goal.id), { code: "GOAL_DELETE_UNSAFE" });
  await rm(fx.workspace);
  await rename(moved, fx.workspace);
  await store.updateGoal(other.id, current => { current.workspace = fx.workspace; });
  await assert.rejects(cleanup.delete(goal.id), { code: "REVISION_CONFLICT" });
  assert.ok(await readFile(join(store.goalDir(goal.id), "state.json")));
});

test("missing workspace is supported, but replacement and mount-point targets are refused", async t => {
  const { fx, store, cleanup, goal } = await setup(t);
  const target = await inspectRemoval(fx.workspace, []);
  await rename(fx.workspace, join(fx.config.paths.workspaceRoot, "old"));
  await mkdir(fx.workspace);
  await writeFile(join(fx.workspace, "replacement"), "must stay");
  await assert.rejects(removeInspected(target), { code: "GOAL_DELETE_UNSAFE" });
  await assert.rejects(inspectRemoval(fx.workspace, [fx.workspace]), { code: "GOAL_DELETE_UNSAFE" });
  await assert.rejects(inspectRemoval(fx.workspace, [join(fx.workspace, "mounted")]), { code: "GOAL_DELETE_UNSAFE" });
  await rm(fx.workspace, { recursive: true });
  await store.controlGoal(goal.id, "abandon");
  await cleanup.delete(goal.id);
  await assert.rejects(store.readGoal(goal.id), { code: "NOT_FOUND" });
});

test("unfinished Agent jobs and foreign processes block deletion, without killing them", async t => {
  const { fx, store, cleanup, goal } = await setup(t);
  const job = await store.takeNextJob();
  await store.controlGoal(goal.id, "abandon");
  await assert.rejects(cleanup.delete(goal.id), { code: "GOAL_DELETE_BUSY" });
  await store.finishJob(job.id, "FAILED");
  const child = spawn("/bin/sleep", ["20"], { cwd: fx.workspace });
  await new Promise(resolve => child.once("spawn", resolve));
  try {
    await assert.rejects(cleanup.delete(goal.id), { code: "GOAL_DELETE_BUSY" });
    assert.equal(child.exitCode, null);
  } finally {
    child.kill("SIGTERM");
    await new Promise(resolve => child.once("exit", resolve));
  }
  await cleanup.delete(goal.id);
});

test("an interrupted cleanup keeps its journal and can safely resume after a service restart", async t => {
  const { fx, store, cleanup, goal, manager, idempotency } = await setup(t);
  await store.controlGoal(goal.id, "abandon");
  const original = cleanup.removeSharedRecords;
  cleanup.removeSharedRecords = async () => { throw new Error("simulated disk failure"); };
  await assert.rejects(cleanup.delete(goal.id), { code: "GOAL_DELETE_FAILED" });
  assert.equal((await store.readGoal(goal.id)).state, "ABANDONED");
  assert.ok(await readJson(store.deletionPath(goal.id)));
  await assert.rejects(readFile(fx.workspace), { code: "ENOENT" });
  const restarted = new GoalCleanup(fx.config, { store: new StateStore(fx.config), processManager: manager, idempotency });
  restarted.removeSharedRecords = original;
  assert.equal((await restarted.delete(goal.id)).deleted, true);
});

test("restart can finish cleanup even after the entire Goal record directory was removed", async t => {
  const { fx, store, cleanup, goal, manager, idempotency } = await setup(t);
  await store.controlGoal(goal.id, "abandon");
  const inventory = await cleanup.inventory(await store.readGoal(goal.id, { internal: true }));
  const raw = await store.readGoal(goal.id, { internal: true });
  const targets = await cleanup.preflight(raw, inventory);
  await atomicJson(store.deletionPath(goal.id), { schemaVersion: 1, goalId: goal.id, goal: raw, workspace: raw.workspace, inventory, targets });
  await rm(store.goalDir(goal.id), { recursive: true });
  const restartedStore = await new StateStore(fx.config).initialize();
  assert.equal((await restartedStore.readGoal(goal.id)).cleanupPending, true);
  assert.ok((await restartedStore.listGoals()).some(item => item.id === goal.id));
  await assert.rejects(store.appendEvent("late.callback", {}, { goalId: goal.id }), { code: "GOAL_DELETE_BUSY" });
  const restarted = new GoalCleanup(fx.config, { store: restartedStore, processManager: manager, idempotency });
  await restarted.delete(goal.id);
  await assert.rejects(readFile(store.deletionPath(goal.id)), { code: "ENOENT" });
  await assert.rejects(restartedStore.readGoal(goal.id), { code: "NOT_FOUND" });
});

test("retry cannot remove a new project placed at the deleted workspace path", async t => {
  const { fx, store, cleanup, goal } = await setup(t);
  await store.controlGoal(goal.id, "abandon");
  cleanup.removeSharedRecords = async () => { throw new Error("stop after workspace cleanup"); };
  await assert.rejects(cleanup.delete(goal.id), { code: "GOAL_DELETE_FAILED" });
  await mkdir(fx.workspace);
  await writeFile(join(fx.workspace, "new-project"), "keep this");
  await assert.rejects(cleanup.delete(goal.id), { code: "GOAL_DELETE_UNSAFE" });
  assert.equal(await readFile(join(fx.workspace, "new-project"), "utf8"), "keep this");
});

test("an active Managed Process belonging to another Goal is not stopped or removed", async t => {
  const { fx, store, cleanup, goal, other, manager } = await setup(t);
  const proc = "process_000000000000OTHER";
  const path = join(store.paths.process, "jobs", proc);
  await atomicJson(join(path, "state.json"), { id: proc, goalId: other.id, state: "RUNNING", pid: process.pid });
  await atomicJson(join(path, "spec.json"), { id: proc, goalId: other.id });
  await atomicJson(store.paths.processActive, { revision: 2, jobId: proc, state: "RUNNING" });
  manager.stop = () => assert.fail("must not stop another Goal");
  await store.controlGoal(goal.id, "abandon");
  await cleanup.delete(goal.id);
  assert.equal((await store.processSlot()).job.goalId, other.id);
  assert.equal((await readJson(join(path, "state.json"))).state, "RUNNING");
  assert.ok(await readFile(join(store.goalDir(other.id), "state.json")));
  assert.equal(await store.token(), (await readFile(fx.config.service.tokenFile, "utf8")).trim());
});
