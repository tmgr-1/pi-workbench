import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { StateStore } from "../../src/store/state-store.js";
import { PermissionBroker } from "../../src/permissions/permission-broker.js";
import { fixture, CORE_GOAL, brief } from "../helpers.js";

test("path broker allows snapshot roots and denies traversal, special paths, and symlink escapes", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const broker = new PermissionBroker(fx.config, store);
  const inside = join(fx.workspace, "inside.txt"); await writeFile(inside, "ok");
  const outside = join(fx.root, "outside.txt"); await writeFile(outside, "secret");
  const outsideDirectory = join(fx.root, "outside-directory"); await mkdir(outsideDirectory);
  await symlink(outside, join(fx.workspace, "escape"));
  await symlink(outsideDirectory, join(fx.workspace, "escape-directory"));
  const snapshot = { workspace: fx.workspace, readableRoots: [fx.workspace], writableRoots: [fx.workspace], grants: [] };
  assert.equal((await broker.decidePath(snapshot, inside, "read")).decision, "ALLOW");
  assert.equal((await broker.decidePath(snapshot, relative(fx.workspace, outside), "read")).decision, "ASK");
  assert.equal((await broker.decidePath(snapshot, join(fx.workspace, "escape"), "read")).decision, "ASK");
  const escapedCreate = await broker.decidePath(snapshot, join(fx.workspace, "escape-directory", "new.txt"), "write");
  assert.equal(escapedCreate.decision, "ASK");
  assert.equal(escapedCreate.canonical, join(outsideDirectory, "new.txt"));
  assert.equal((await broker.decidePath(snapshot, "/proc/self/status", "read")).decision, "DENY");
});

test("an approved exact filesystem scope is present only in a future Work Item snapshot", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Approval", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 50 });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  const cycle = await store.createCycle(goal.id, "PLAN", []); await store.markCoreGoalRead(goal.id, cycle.id);
  const direction = await store.stageDirection(goal.id, cycle.id, { intent: "test" });
  const decision = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  const item = await store.readWorkItem(decision.workItemId);
  const outside = join(fx.root, "shared.txt"); await writeFile(outside, "shared");
  const approval = await store.requestApproval({ goalId: goal.id, workItemId: item.id, runId: "run_00000000000000ABCD", type: "filesystem.read", reason: "Read exact shared input", requestedScope: { path: outside, access: "read", recursive: false } });
  const decided = await store.decideApproval(approval.id, { decision: "approve", grantMode: "goal", comment: "okay" }, 1);
  assert.equal(decided.expiresAt, null);
  const original = await store.readPermissionSnapshot(goal.id, item.permissionSnapshotId);
  const future = await store.readPermissionSnapshot(goal.id, decided.resultPermissionSnapshotId);
  assert.equal(original.grants.length, 0);
  assert.equal(future.grants[0].approvalId, approval.id);
  const broker = new PermissionBroker(fx.config, store);
  const scoped = snapshot => ({ ...snapshot, readableRoots: [fx.workspace] });
  assert.equal((await broker.decidePath(scoped(original), outside, "read")).decision, "ASK", "the original snapshot is not widened");
  assert.equal((await broker.decidePath(scoped(future), outside, "read")).decision, "ALLOW");
  assert.notEqual((await broker.decidePath(future, join(outside, "child"), "read").catch((error) => error.code)), "ALLOW");
});

test("non-recursive grants authorize exactly one canonical path", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const broker = new PermissionBroker(fx.config, store);
  const outside = join(fx.root, "shared"); await mkdir(outside);
  const one = join(outside, "one.txt"); const two = join(outside, "two.txt");
  await writeFile(one, "one"); await writeFile(two, "two");
  const snapshot = { workspace: fx.workspace, readableRoots: [fx.workspace], writableRoots: [fx.workspace], grants: [{ type: "filesystem.read", requestedScope: { path: one, access: "read", recursive: false } }] };
  assert.equal((await broker.decidePath(snapshot, one, "read")).decision, "ALLOW");
  assert.equal((await broker.decidePath(snapshot, two, "read")).decision, "ASK");
});

test("Approval scopes are bounded and zero means unlimited human waiting", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  fx.config.permissions.approvals.defaultTtlMinutes = 0;
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Expiry", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 50 });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  const cycle = await store.createCycle(goal.id, "PLAN", []); await store.markCoreGoalRead(goal.id, cycle.id);
  const direction = await store.stageDirection(goal.id, cycle.id, { intent: "approval" });
  const decision = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  const item = await store.readWorkItem(decision.workItemId);
  await assert.rejects(store.requestApproval({ goalId: goal.id, workItemId: item.id, runId: "run_00000000000000ABCD", type: "network", reason: "too broad", requestedScope: { domain: "*.example.com", action: "fetch" } }), { code: "VALIDATION_FAILED" });
  const approval = await store.requestApproval({ goalId: goal.id, workItemId: item.id, runId: "run_00000000000000ABCD", type: "filesystem.read", reason: "exact", requestedScope: { path: join(fx.root, "one.txt"), access: "read", recursive: false } });
  assert.equal(approval.expiresAt, null);
  assert.equal((await store.listApprovals({ goalId: goal.id, state: "PENDING" })).length, 1);
  assert.equal((await store.readApproval(approval.id)).status, "PENDING");
  assert.equal((await store.decideApproval(approval.id, { decision: "deny" }, 1)).status, "DENIED");
  assert.equal((await store.readGoal(goal.id)).pendingApprovalCount, 0);
});
