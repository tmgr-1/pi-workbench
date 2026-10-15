import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { StateStore } from "../../src/store/state-store.js";
import { ToolService } from "../../src/tools/tool-service.js";
import { ContextManager } from "../../src/context/context-manager.js";
import { BrowserAdapter } from "../../src/browser/browser-adapter.js";
import { authorizeGrant, approvalFingerprint } from "../../src/permissions/approval-grants.js";
import { atomicJson } from "../../src/core/fs.js";
import { fixture, CORE_GOAL, brief, handoff } from "../helpers.js";

async function setup(t) {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Approval policy", initialPrompt: "test", workspacePath: fx.workspace });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  let direction;
  async function nextWorker() {
    const cycle = await store.createCycle(goal.id, "PLAN", []);
    await store.markCoreGoalRead(goal.id, cycle.id);
    direction ??= await store.stageDirection(goal.id, cycle.id, { intent: "approval" });
    const decision = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
    return store.readWorkItem(decision.workItemId);
  }
  const first = await nextWorker();
  async function context(item, running = true) {
    const runId = "run_00000000000000APRV";
    if (running) await store.updateWorkItem(item.id, current => { current.state = "RUNNING"; current.runId = runId; });
    return { role: "WORKER", goalId: goal.id, workItemId: item.id, runId, sessionId: item.sessionId, permission: await store.readPermissionSnapshot(goal.id, item.permissionSnapshotId) };
  }
  const outside = join(fx.root, "shared.txt");
  await writeFile(outside, "approved evidence");
  const request = (item = first, overrides = {}) => store.requestApproval({ goalId: goal.id, workItemId: item.id, runId: "run_00000000000000APRV", type: "filesystem.read", reason: "Read shared evidence", requestedScope: { path: outside, access: "read", recursive: false }, ...overrides });
  const tools = new ToolService(fx.config, store, {});
  return { ...fx, store, goal, first, nextWorker, context, request, outside, tools };
}

function invocation(context, name = "test") {
  return { ...context, approvalUse: { id: randomUUID(), toolName: name, active: true, grants: new Map() } };
}

test("pending human approvals remain decidable after a year and default to one shot", async t => {
  const fx = await setup(t);
  const approval = await fx.request();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(365 * 24 * 60 * 60 * 1000);
  assert.equal((await fx.store.listApprovals({ goalId: fx.goal.id, state: "PENDING" })).length, 1);
  assert.equal((await fx.store.readApproval(approval.id)).expiresAt, null);
  const decided = await fx.store.decideApproval(approval.id, { decision: "approve" }, approval.revision);
  assert.equal(decided.grantMode, "once");
  assert.equal(decided.boundWorkItemId, null);
  assert.equal(decided.expiresAt, null);
  assert.equal((await fx.store.readGoal(fx.goal.id)).pendingApprovalCount, 0);
});

test("This time binds only the next new Worker, consumes durably, and permits a new request", async t => {
  const fx = await setup(t);
  const approval = await fx.request();
  const decided = await fx.store.decideApproval(approval.id, { decision: "approve", grantMode: "once" }, 1);
  assert.equal((await fx.store.readPermissionSnapshot(fx.goal.id, fx.first.permissionSnapshotId)).grants.length, 0);
  assert.equal((await fx.store.readPermissionSnapshot(fx.goal.id, decided.resultPermissionSnapshotId)).grants[0].boundWorkItemId, null, "the preview cannot execute a one-shot");
  const second = await fx.nextWorker();
  const ctx = await fx.context(second);
  const grant = ctx.permission.grants[0];
  assert.equal(grant.boundWorkItemId, second.id);
  const input = { path: relative(fx.workspace, fx.outside) };
  assert.equal((await fx.tools.execute("read", input, ctx)).content, "approved evidence");
  const used = await fx.store.readApproval(approval.id);
  assert.ok(used.consumedAt);
  assert.equal(used.consumedBy.workItemId, second.id);
  assert.equal(used.consumedBy.tool, "read");
  await assert.rejects(fx.tools.execute("read", input, ctx), { code: "APPROVAL_REQUIRED" });
  const repeated = await fx.request(second);
  assert.notEqual(repeated.id, approval.id);
  assert.equal(repeated.status, "PENDING");
  const restarted = await new StateStore(fx.config).initialize();
  assert.equal(await authorizeGrant(restarted, grant, invocation(ctx)), false, "old immutable snapshots cannot replay after restart");
  const third = await fx.nextWorker();
  assert.equal((await fx.store.readPermissionSnapshot(fx.goal.id, third.permissionSnapshotId)).grants.length, 0);
  assert.equal(await authorizeGrant(fx.store, grant, invocation({ ...ctx, workItemId: third.id })), false);
  assert.equal(await authorizeGrant(fx.store, grant, invocation({ ...ctx, goalId: "goal_0000000000000OTHER" })), false);
});

test("unused one-shot permission does not pass from its assigned Worker to later Workers", async t => {
  const fx = await setup(t);
  const approval = await fx.request();
  await fx.store.decideApproval(approval.id, { decision: "approve", grantMode: "once" }, 1);
  const second = await fx.nextWorker();
  assert.equal((await fx.store.readPermissionSnapshot(fx.goal.id, second.permissionSnapshotId)).grants[0].approvalId, approval.id);
  const third = await fx.nextWorker();
  assert.equal((await fx.store.readPermissionSnapshot(fx.goal.id, third.permissionSnapshotId)).grants.length, 0);
  assert.equal((await fx.store.readApproval(approval.id)).consumedAt, null);
});

test("an old Worker cannot execute new permissions or create redundant requests after approval", async t => {
  const fx = await setup(t); const old = await fx.context(fx.first);
  const approval = await fx.request();
  await fx.store.decideApproval(approval.id, { decision: "approve", grantMode: "once" }, 1);
  await assert.rejects(fx.tools.execute("read", { path: relative(fx.workspace, fx.outside) }, old), error => error.code === "APPROVAL_REQUIRED" && error.details.approvalId === approval.id);
  assert.equal((await fx.store.listApprovals({ goalId: fx.goal.id })).length, 1);
  assert.equal((await fx.store.readGoal(fx.goal.id)).pendingApprovalCount, 0);
  const next = await fx.nextWorker();
  assert.equal((await fx.store.readPermissionSnapshot(fx.goal.id, next.permissionSnapshotId)).grants[0].approvalId, approval.id);
});

test("browser URL probes do not consume permission and separate HTTP attempts cannot share a one-shot", async t => {
  const fx = await setup(t);
  const approval = await fx.request(fx.first, { type: "network.access", requestedScope: { origin: "http://lan.example:8000", addresses: ["192.168.1.2"] } });
  await fx.store.decideApproval(approval.id, { decision: "approve" }, 1);
  const next = await fx.nextWorker(); const parent = invocation(await fx.context(next), "browser_navigate");
  const grant = parent.permission.grants[0];
  assert.equal(await authorizeGrant(fx.store, grant, { ...parent, approvalProbe: true }), true);
  assert.equal((await fx.store.readApproval(approval.id)).consumedAt, null);
  const actual = invocation(parent, "browser.request"); actual.approvalUse.parent = parent.approvalUse;
  assert.equal(await authorizeGrant(fx.store, grant, actual), true);
  assert.equal(await authorizeGrant(fx.store, grant, { ...parent, approvalProbe: true }), true, "the final readonly URL check may verify the completed request");
  const repeated = invocation(parent, "browser.request"); repeated.approvalUse.parent = parent.approvalUse;
  assert.equal(await authorizeGrant(fx.store, grant, repeated), false, "another HTTP request cannot inherit the parent's cached probe");
  parent.approvalUse.active = false;
  assert.equal(await authorizeGrant(fx.store, grant, actual), false, "background traffic loses its invocation authorization");
});

test("equivalent pending requests deduplicate atomically across Workers and key ordering", async t => {
  const fx = await setup(t);
  fx.config.permissions.approvals.deduplicateEquivalentRequests = false; // Legacy switch cannot defeat the hard dedup invariant.
  const second = await fx.nextWorker();
  const scope = { access: "read", recursive: false, path: fx.outside };
  const approvals = await Promise.all(Array.from({ length: 8 }, (_, index) => fx.request(index % 2 ? fx.first : second, { requestedScope: index % 2 ? scope : { path: fx.outside, access: "read", recursive: false } })));
  assert.equal(new Set(approvals.map(approval => approval.id)).size, 1);
  assert.equal((await fx.store.readGoal(fx.goal.id)).pendingApprovalCount, 1);
  const approval = await fx.store.readApproval(approvals[0].id);
  assert.deepEqual(new Set(approval.requesterWorkItemIds), new Set([fx.first.id, second.id]));
  assert.equal(approvalFingerprint("web.download", { a: 1, b: 2 }), approvalFingerprint("web.download", { b: 2, a: 1 }));
  await fx.context(second);
  await fx.store.publishHandoff(second.id, handoff({ outcome: "BLOCKED_PERMISSION", pendingApprovalIds: [approval.id] }));
  assert.equal((await fx.store.readHandoff(second.id)).pendingApprovalIds[0], approval.id);
  const manager = new ContextManager(fx.config, fx.store);
  const resident = await manager.residentContext(await fx.context(fx.first));
  assert.ok(resident.includes(approval.id));
  assert.match(resident, /Do not submit an equivalent pending request/);
  assert.match(resident, /Read shared evidence/);
});

test("Handoff cannot reference another Goal's approval even when that request looks identical", async t => {
  const fx = await setup(t);
  const approval = await fx.request();
  const other = await fx.store.createGoal({ title: "Other", initialPrompt: "test", workspaceSubpath: "other" });
  const core = await fx.store.createCoreGoalRevision(other.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await fx.store.activateCoreGoalRevision(other.id, core.revision, core.sha256, other.revision);
  const cycle = await fx.store.createCycle(other.id, "PLAN", []); await fx.store.markCoreGoalRead(other.id, cycle.id);
  const direction = await fx.store.stageDirection(other.id, cycle.id, { intent: "other" });
  const decision = await fx.store.commitSupervisorDecision(other.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  await fx.store.updateWorkItem(decision.workItemId, item => { item.state = "RUNNING"; });
  await assert.rejects(fx.store.publishHandoff(decision.workItemId, handoff({ pendingApprovalIds: [approval.id] })), /another Goal/);
});

test("concurrent attempts consume a one-shot only once; duplicate checks in the winner share it", async t => {
  const fx = await setup(t);
  const approval = await fx.request(); await fx.store.decideApproval(approval.id, { decision: "approve" }, 1);
  const second = await fx.nextWorker(); const context = await fx.context(second); const grant = context.permission.grants[0];
  const first = invocation(context); const concurrent = invocation(context);
  const allowed = await Promise.all([authorizeGrant(fx.store, grant, first), authorizeGrant(fx.store, grant, concurrent)]);
  assert.equal(allowed.filter(Boolean).length, 1);
  const winner = allowed[0] ? first : concurrent;
  assert.equal(await authorizeGrant(fx.store, grant, winner), true);
  winner.approvalUse.active = false;
  assert.equal(await authorizeGrant(fx.store, grant, winner), false, "background calls cannot reuse a finished invocation");
});

test("a failed protected attempt consumes its one shot and is never silently retried", async t => {
  const fx = await setup(t);
  const approval = await fx.request(); await fx.store.decideApproval(approval.id, { decision: "approve" }, 1);
  const second = await fx.nextWorker(); const ctx = await fx.context(second);
  const input = { path: relative(fx.workspace, fx.outside), oldText: "unused" };
  fx.tools.handlers = () => ({ fail: async (_, context) => {
    await fx.tools.pathRequest(context, relative(fx.workspace, fx.outside), "read", "test");
    throw new Error("operation failed after authorization");
  } });
  await assert.rejects(fx.tools.execute("fail", input, ctx), /operation failed/);
  assert.ok((await fx.store.readApproval(approval.id)).consumedAt);
  await assert.rejects(fx.tools.execute("fail", input, ctx), { code: "APPROVAL_REQUIRED" });
});

test("Always in this Goal repeats exact scope in future Workers but cannot cross Goals or hard denies", async t => {
  const fx = await setup(t);
  const approval = await fx.request(); await fx.store.decideApproval(approval.id, { decision: "approve", grantMode: "goal" }, 1);
  const second = await fx.nextWorker(); const ctx = await fx.context(second);
  const input = { path: relative(fx.workspace, fx.outside) };
  for (let index = 0; index < 2; index++) assert.equal((await fx.tools.execute("read", input, ctx)).content, "approved evidence");
  const third = await fx.nextWorker(); const later = await fx.context(third);
  assert.equal((await fx.tools.execute("read", input, later)).content, "approved evidence");
  assert.equal(await authorizeGrant(fx.store, ctx.permission.grants[0], { ...ctx, goalId: "goal_0000000000000OTHER" }), false);
  assert.equal((await fx.tools.permissions.decidePath({ ...ctx.permission, readableRoots: [] }, "/proc/self/status", "read", ctx)).decision, "DENY");
  assert.equal((await fx.store.readApproval(approval.id)).consumedAt, null);
});

test("pre-upgrade pinned Git approvals survive restart and are usable despite a broader pending request", async t => {
  const fx = await setup(t);
  const requestedScope = { operation: "clone", repository: "https://example.org/repo.git", directory: join(fx.workspace, "upstream", "repo"), branch: "v1.2.3", commit: "a".repeat(40) };
  const approval = await fx.request(fx.first, { type: "git.transfer", requestedScope });
  await fx.store.decideApproval(approval.id, { decision: "approve", grantMode: "goal" }, 1);
  const pending = await fx.request(fx.first, { type: "git.transfer", requestedScope: { ...requestedScope, commit: null } });
  await fx.context(fx.first);
  await fx.store.publishHandoff(fx.first.id, handoff({ outcome: "BLOCKED_PERMISSION", pendingApprovalIds: [pending.id] }));
  const review = await fx.store.createCycle(fx.goal.id, "REVIEW", [fx.first.id]);
  await fx.store.markCoreGoalRead(fx.goal.id, review.id);
  await fx.store.commitSupervisorDecision(fx.goal.id, review.id, { decision: "ASK_HUMAN", humanRequest: "Approve the unpinned request because the old tool cannot accept commit", directionUpdate: null, goalStateMarkdown: "# Goal State\n\nOld tool cannot accept commit.\n", workItemProposal: null });
  const stopped = await fx.store.readGoal(fx.goal.id, { internal: true });
  const oldPath = join(fx.store.goalDir(fx.goal.id), "approvals", `${approval.id}.json`);
  const oldBytes = await readFile(oldPath, "utf8");
  const store = await new StateStore(fx.config).initialize();
  assert.equal((await store.readGoal(fx.goal.id)).state, "WAITING_HUMAN", "upgrade does not resume the Goal on its own");
  await assert.rejects(store.controlGoal(fx.goal.id, "resume", "test"), { code: "HUMAN_ANSWER_REQUIRED" });
  await store.createMessage(fx.goal.id, { type: "GOAL_FEEDBACK", content: "Reuse the existing approved commit pin; the tool now supports it.", replyToCycleId: review.id });
  assert.equal((await store.controlGoal(fx.goal.id, "resume", "upgraded Git tools")).state, "ACTIVE");
  const next = await fx.nextWorker();
  const context = await fx.context(next);
  const tools = new ToolService(fx.config, store, {});
  assert.equal(await tools.git.downloadCommit(requestedScope, {}, context), requestedScope.commit);
  assert.equal(await tools.network.hasGrant(context, "git.transfer", requestedScope), true);
  assert.equal(await tools.network.hasGrant(context, "git.transfer", { ...requestedScope, commit: null }), false);
  assert.equal((await store.readApproval(pending.id)).status, "PENDING", "compatibility does not invent a decision for the broader pending request");
  assert.equal(await readFile(oldPath, "utf8"), oldBytes);
  assert.deepEqual((await store.readPermissionSnapshot(fx.goal.id, fx.first.permissionSnapshotId)).grants, [], "an old Worker never receives new grants");
  const manager = new ContextManager(fx.config, store);
  assert.match(await manager.systemPrompt(context), /Earlier summaries saying Git tools cannot accept commit are obsolete/);
  assert.match(await manager.systemPrompt({ role: "SUPERVISOR" }), /Preserve an existing approved pin/);
  assert.ok((await store.readGoalState(fx.goal.id)).markdown.includes("Old tool cannot accept commit"), "historical Goal State is preserved, not silently rewritten");
  const continued = await store.readGoal(fx.goal.id, { internal: true });
  assert.equal(continued.coreGoal.sha256, stopped.coreGoal.sha256);
  assert.equal(continued.workspace, stopped.workspace);
  assert.equal((await store.readHandoff(fx.first.id)).outcome, "BLOCKED_PERMISSION");
  assert.equal((await store.listApprovals({ goalId: fx.goal.id })).length, 2, "no new approval was needed to use the old pin");
});

test("directory approval never widens to child files or traversal unless recursive is explicit", async t => {
  for (const [tool, recursive, nested] of [["find", false, true], ["grep", false, false], ["grep", false, true], ["grep", true, true]]) {
    await t.test(`${tool}, recursive=${recursive}, nested=${nested}`, async child => {
      const fx = await setup(child);
      const directory = join(fx.root, "shared-directory");
      const contentDirectory = nested ? join(directory, "nested") : directory;
      await mkdir(contentDirectory, { recursive: true });
      await writeFile(join(contentDirectory, "evidence.txt"), "EXACT_SCOPE_EVIDENCE");
      const approval = await fx.request(fx.first, { requestedScope: { path: directory, access: "read", recursive } });
      await fx.store.decideApproval(approval.id, { decision: "approve", grantMode: "once" }, 1);
      const next = await fx.nextWorker(); const ctx = await fx.context(next);
      const operation = () => fx.tools.execute(tool, { path: relative(fx.workspace, directory), pattern: "EXACT_SCOPE_EVIDENCE" }, ctx);
      if (recursive) {
        assert.equal((await operation()).matches[0].text, "EXACT_SCOPE_EVIDENCE");
        assert.ok((await fx.store.readApproval(approval.id)).consumedAt, "all checks share one explicitly recursive execution attempt");
      } else await assert.rejects(operation(), { code: "APPROVAL_REQUIRED" });
    });
  }
});

test("Reject because is delivered to Supervisor and new Workers and never creates a grant", async t => {
  const fx = await setup(t);
  const approval = await fx.request(); const reason = "Use PUBLIC_DOCUMENTATION instead; never upload the private repository.";
  const denied = await fx.store.decideApproval(approval.id, { decision: "deny", rejectionReason: reason }, 1);
  assert.equal(denied.rejectionReason, reason);
  assert.equal(denied.resultPermissionSnapshotId, undefined);
  assert.deepEqual(await fx.store.approvedGrants(fx.goal.id), []);
  const next = await fx.nextWorker(); const manager = new ContextManager(fx.config, fx.store);
  assert.ok((await manager.residentContext(await fx.context(next))).includes(reason));
  const cycle = await fx.store.createCycle(fx.goal.id, "REVIEW", [next.id]);
  const supervisor = { role: "SUPERVISOR", goalId: fx.goal.id, cycleId: cycle.id, workItemId: next.id, permission: await fx.store.createSupervisorPermission(fx.goal.id) };
  assert.ok((await manager.residentContext(supervisor)).includes(reason));
  assert.match(await manager.systemPrompt(supervisor), /Adapt the plan to rejection reasons/);
  await assert.rejects(fx.store.decideApproval(approval.id, { decision: "approve" }, denied.revision), { code: "REVISION_CONFLICT" });
});

test("approval decisions reject period/duration, mismatched modes and empty rejection reasons", async t => {
  const fx = await setup(t); const approval = await fx.request();
  for (const body of [
    { decision: "approve", grantMode: "period" }, { decision: "approve", durationMinutes: 60 },
    { decision: "deny", grantMode: "goal" }, { decision: "approve", rejectionReason: "no" },
    { decision: "deny", rejectionReason: "  " }, { decision: "deny", rejectionReason: "x".repeat(2001) },
  ]) await assert.rejects(fx.store.decideApproval(approval.id, body, 1), { code: "VALIDATION_FAILED" });
  assert.equal((await fx.store.readApproval(approval.id)).status, "PENDING");
});

test("upgrade removes only pending deadlines, preserves legacy grants/history, and is idempotent", async t => {
  const fx = await setup(t);
  const pending = await fx.request();
  const approved = await fx.request(fx.first, { requestedScope: { path: join(fx.root, "approved"), access: "read", recursive: false } });
  const expired = await fx.request(fx.first, { requestedScope: { path: join(fx.root, "expired"), access: "read", recursive: false } });
  const past = "2020-01-01T00:00:00.000Z";
  const future = new Date(Date.now() + 60000).toISOString();
  for (const record of [{ ...pending, expiresAt: past }, { ...approved, status: "APPROVED", expiresAt: future, grantMode: undefined }, { ...expired, status: "EXPIRED", expiresAt: past }]) {
    const index = await fx.store.readIndex("approvals", record.id); await atomicJson(index.path, record);
  }
  await fx.store.updateGoal(fx.goal.id, goal => { goal.pendingApprovalCount = 1; });
  const restarted = await new StateStore(fx.config).initialize();
  const migrated = await restarted.readApproval(pending.id);
  assert.equal(migrated.status, "PENDING"); assert.equal(migrated.expiresAt, null);
  assert.equal((await restarted.readApproval(approved.id)).expiresAt, future);
  assert.equal((await restarted.readApproval(approved.id)).grantMode, undefined);
  assert.equal((await restarted.readApproval(expired.id)).status, "EXPIRED");
  assert.equal((await restarted.readGoal(fx.goal.id)).pendingApprovalCount, 1);
  await new StateStore(fx.config).initialize();
  assert.deepEqual(await restarted.readApproval(pending.id), migrated);
  await assert.rejects(restarted.decideApproval(pending.id, { decision: "deny" }, 1), { code: "REVISION_CONFLICT" });
  assert.equal((await restarted.decideApproval(pending.id, { decision: "deny" }, migrated.revision)).status, "DENIED");
});

test("Web/Git and browser scopes support Goal grants and use the same durable one-shot guard", async t => {
  const fx = await setup(t);
  const types = [
    ["network.access", { origin: "http://lan.example:8000", addresses: ["192.168.1.2"] }],
    ["web.send", { origin: "https://public.example", urlSha256: "a".repeat(64), method: "POST", requestSha256: "b".repeat(64), reasons: ["sensitive-field", "external-system-change"] }],
    ["web.download", { origin: "https://public.example", urlSha256: "a".repeat(64), destination: join(fx.workspace, "file") }],
    ["git.transfer", { repository: "https://public.example/repo.git", operation: "clone", directory: join(fx.workspace, "clone"), branch: "main", commit: null }],
    ["git.push", { repository: "https://public.example/repo.git", operation: "push", directory: fx.workspace, branch: "main", commit: "c".repeat(40) }],
  ];
  for (const [type, requestedScope] of types) {
    const approval = await fx.request(fx.first, { type, requestedScope });
    await fx.store.decideApproval(approval.id, { decision: "approve", grantMode: "once" }, 1);
  }
  const second = await fx.nextWorker(); const ctx = await fx.context(second);
  fx.tools.handlers = () => ({ gate: async ({ type, requestedScope }, context) => {
    await fx.tools.network.requireGrant(context, type, requestedScope, "first check");
    await fx.tools.network.requireGrant(context, type, requestedScope, "same-operation check");
    return { ok: true };
  } });
  for (const [type, requestedScope] of types) {
    assert.equal((await fx.tools.execute("gate", { type, requestedScope }, ctx)).ok, true);
    await assert.rejects(fx.tools.execute("gate", { type, requestedScope }, ctx), { code: "APPROVAL_REQUIRED" });
  }
  const browser = new BrowserAdapter(fx.config, fx.store, {});
  browser.sessions.set(ctx.runId, { currentOrigin: "https://public.example" });
  const credential = await fx.request(fx.first, { type: "credential", requestedScope: { action: "external-change", selector: "#publish", url: "https://public.example" } });
  await fx.store.decideApproval(credential.id, { decision: "approve", grantMode: "goal" }, 1);
  const third = await fx.nextWorker(); const future = await fx.context(third);
  assert.equal(await browser.hasActionGrant("external-change", { selector: "#publish" }, future), true);
  assert.equal(await browser.hasActionGrant("external-change", { selector: "#delete" }, future), false);
  browser.sessions.get(ctx.runId).currentOrigin = "https://other.example";
  assert.equal(await browser.hasActionGrant("external-change", { selector: "#publish" }, future), false);
});
