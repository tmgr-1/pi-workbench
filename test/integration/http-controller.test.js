import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { StateStore } from "../../src/store/state-store.js";
import { ProcessManager } from "../../src/process/process-manager.js";
import { HttpController } from "../../src/controller/http-server.js";
import { fixture, CORE_GOAL, brief } from "../helpers.js";

class MemoryResponse extends EventEmitter {
  constructor() { super(); this.statusCode = 200; this.headers = {}; this.chunks = []; this.headersSent = false; this.destroyed = false; }
  setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); }
  getHeader(name) { return this.headers[String(name).toLowerCase()]; }
  writeHead(status, headers = {}) { this.statusCode = status; this.headersSent = true; for (const [name, value] of Object.entries(headers)) this.setHeader(name, value); }
  write(chunk) { this.chunks.push(Buffer.from(chunk)); return true; }
  end(chunk) { if (chunk) this.write(chunk); this.emit("finish"); }
  json() { return JSON.parse(Buffer.concat(this.chunks).toString("utf8")); }
}

async function invoke(controller, method, url, options = {}) {
  const body = options.body === undefined ? null : Buffer.from(JSON.stringify(options.body));
  const request = Readable.from(body ? [body] : []);
  request.method = method;
  request.url = url;
  request.headers = Object.fromEntries(Object.entries(options.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  const response = new MemoryResponse();
  await controller.handle(request, response).catch((error) => controller.handleError(error, response));
  return response;
}

test("HTTP API authenticates, applies idempotency, ETags, controls, and static CSP", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const scheduler = { async stop() {}, async abortGoal() { return true; } };
  const processManager = {
    async initialize() {}, async close() {}, async log() { return {}; }, async start() { return {}; }, async stop() { return {}; }, async get() { return {}; }, async list() { return { items: [] }; },
  };
  const controller = new HttpController(fx.config, { store, scheduler, processManager, agentTools: { async execute() { return {}; } }, contextManager: {} });
  const token = await store.token();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  assert.equal((await invoke(controller, "GET", "/api/v1/health")).statusCode, 200);
  assert.equal((await invoke(controller, "GET", "/api/v1/status")).statusCode, 401);
  const status = await invoke(controller, "GET", "/api/v1/status", { headers });
  assert.equal(status.json().runtime.workspaceRoot, fx.config.paths.workspaceRoot);
  const relativeCreate = await invoke(controller, "POST", "/api/v1/goals", {
    headers: { ...headers, "idempotency-key": "relative-create-key" },
    body: { title: "Relative API Goal", initialPrompt: "Exercise creation", background: "", workspaceSubpath: "web/new-project", priority: 50 },
  });
  assert.equal(relativeCreate.statusCode, 201);
  assert.equal(relativeCreate.json().workspacePath, join(fx.config.paths.workspaceRoot, "web", "new-project"));
  const traversal = await invoke(controller, "POST", "/api/v1/goals", {
    headers: { ...headers, "idempotency-key": "traversal-create-key" },
    body: { title: "Traversal", initialPrompt: "Must fail", workspaceSubpath: "../escape" },
  });
  assert.equal(traversal.statusCode, 422);
  assert.equal(traversal.json().error.code, "VALIDATION_FAILED");
  const createBody = { title: "API Goal", initialPrompt: "Exercise API", background: "", workspacePath: fx.workspace, priority: 50 };
  const create = () => invoke(controller, "POST", "/api/v1/goals", { headers: { ...headers, "idempotency-key": "same-create-key" }, body: createBody });
  const first = await create(); const goal = first.json();
  assert.equal(first.statusCode, 201);
  assert.deepEqual((await create()).json(), goal);
  const conflict = await invoke(controller, "POST", "/api/v1/goals", { headers: { ...headers, "idempotency-key": "same-create-key" }, body: { ...createBody, title: "Different" } });
  assert.equal(conflict.statusCode, 409);

  const save = await invoke(controller, "POST", `/api/v1/goals/${goal.id}/core-goal/revisions`, { headers: { ...headers, "idempotency-key": "core-save-key" }, body: { markdown: CORE_GOAL, source: "USER_CREATED" } });
  const core = save.json(); assert.equal(save.statusCode, 201);
  const activate = await invoke(controller, "POST", `/api/v1/goals/${goal.id}/core-goal/revisions/1/activate`, { headers: { ...headers, "idempotency-key": "core-activate-key", "if-match": `"${goal.revision}"` }, body: { expectedSha256: core.sha256 } });
  assert.equal(activate.statusCode, 200);
  const getGoal = await invoke(controller, "GET", `/api/v1/goals/${goal.id}`, { headers });
  assert.match(getGoal.getHeader("etag"), /^"\d+"$/);
  assert.equal(getGoal.json().state, "ACTIVE");
  assert.deepEqual((await invoke(controller, "GET", `/api/v1/goals/${goal.id}/messages`, { headers })).json(), { items: [] });
  assert.ok(Array.isArray((await invoke(controller, "GET", `/api/v1/goals/${goal.id}/cycles`, { headers })).json().items));
  assert.deepEqual((await invoke(controller, "GET", "/api/v1/process/jobs", { headers })).json(), { items: [] });
  const openapi = await invoke(controller, "GET", "/api/v1/openapi.yaml");
  assert.equal(openapi.statusCode, 200);
  assert.match(Buffer.concat(openapi.chunks).toString("utf8"), /version: 0\.3\.1/);
  const ui = await invoke(controller, "GET", "/");
  assert.equal(ui.statusCode, 200);
  assert.match(ui.getHeader("content-security-policy"), /script-src 'self'/);
  assert.match(Buffer.concat(ui.chunks).toString("utf8"), /id="locale-button"/);
  const languageModule = await invoke(controller, "GET", "/ui/i18n.js");
  assert.equal(languageModule.statusCode, 200);
  assert.match(languageModule.getHeader("content-type"), /text\/javascript/);
  const icon = await invoke(controller, "GET", "/ui/favicon.svg");
  assert.equal(icon.statusCode, 200);
  assert.equal(icon.getHeader("content-type"), "image/svg+xml");
  assert.match(Buffer.concat(icon.chunks).toString("utf8"), /viewBox="0 0 64 64"/);
});

test("Goal Design API exposes editable drafts and explicit revision-checked completion", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const controller = new HttpController(fx.config, { store, scheduler: {}, processManager: {}, agentTools: {}, contextManager: {} });
  const goal = await store.createGoal({ title: "Design API", initialPrompt: "test", workspacePath: fx.workspace });
  const headers = { authorization: `Bearer ${await store.token()}`, "idempotency-key": "draft-update" };
  const design = await invoke(controller, "GET", `/api/v1/goals/${goal.id}/design`, { headers });
  assert.equal(design.json().draft.revision, 1);
  const missingMatch = await invoke(controller, "POST", `/api/v1/goals/${goal.id}/design/draft`, { headers, body: { markdown: CORE_GOAL } });
  assert.equal(missingMatch.statusCode, 422);
  const saved = await invoke(controller, "POST", `/api/v1/goals/${goal.id}/design/draft`, { headers: { ...headers, "idempotency-key": "save-correct", "if-match": '"1"' }, body: { markdown: CORE_GOAL } });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().revision, 2);
  const stale = await invoke(controller, "POST", `/api/v1/goals/${goal.id}/design/complete`, { headers: { ...headers, "idempotency-key": "complete-stale" }, body: { expectedDraftRevision: 1 } });
  assert.equal(stale.statusCode, 409);
  const complete = await invoke(controller, "POST", `/api/v1/goals/${goal.id}/design/complete`, { headers: { ...headers, "idempotency-key": "complete-ok", "if-match": '"1"' }, body: { expectedDraftRevision: 2 } });
  assert.equal(complete.statusCode, 200);
  assert.equal((await store.readGoal(goal.id)).state, "ACTIVE");
});

test("Goal Design API blocks repeated input and exposes scoped idempotent interruption", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const signals = [];
  const controller = new HttpController(fx.config, { store, scheduler: { interruptGoalDesign(...args) { signals.push(args); } }, processManager: {}, agentTools: {}, contextManager: {} });
  const goal = await store.createGoal({ title: "Design API interruption", initialPrompt: "test", workspacePath: fx.workspace });
  const headers = { authorization: `Bearer ${await store.token()}` };
  const designPath = `/api/v1/goals/${goal.id}/design`;
  const first = (await invoke(controller, "GET", designPath, { headers })).json();
  assert.equal(first.status, "QUEUED");
  assert.ok(first.activeJobId);
  const post = (path, body, key) => invoke(controller, "POST", path, { headers: { ...headers, "idempotency-key": key }, body });
  const blocked = await post(`/api/v1/goals/${goal.id}/messages`, { type: "GOAL_FEEDBACK", content: "Too soon" }, "busy-queued");
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.json().error.code, "GOAL_DESIGN_BUSY");
  assert.equal((await store.listMessages(goal.id)).length, 0);
  assert.equal((await invoke(controller, "POST", `${designPath}/interrupt`, { body: { jobId: first.activeJobId } })).statusCode, 401);
  assert.equal((await post(`${designPath}/interrupt`, {}, "missing-job")).statusCode, 422);
  const interrupted = await post(`${designPath}/interrupt`, { jobId: first.activeJobId }, "interrupt-first");
  assert.equal(interrupted.statusCode, 202);
  assert.deepEqual(interrupted.json().interruptedJobIds, [first.activeJobId]);
  assert.deepEqual((await post(`${designPath}/interrupt`, { jobId: first.activeJobId }, "interrupt-first")).json(), interrupted.json());
  assert.deepEqual(signals, [[goal.id, first.activeJobId]]);
  assert.equal((await invoke(controller, "GET", designPath, { headers })).json().status, "INTERRUPTED");
  assert.equal((await post(`/api/v1/goals/${goal.id}/messages`, { type: "GOAL_FEEDBACK", content: "Changed scope" }, "next-round")).statusCode, 202);
  const next = (await invoke(controller, "GET", designPath, { headers })).json();
  assert.notEqual(next.activeJobId, first.activeJobId);
  assert.equal((await post(`${designPath}/interrupt`, { jobId: first.activeJobId }, "stale-interrupt")).statusCode, 409);
  assert.equal((await store.readGoalDesign(goal.id)).activeJobId, next.activeJobId);
  await store.takeNextJob();
  assert.equal((await post(`${designPath}/interrupt`, { jobId: next.activeJobId }, "interrupt-running")).statusCode, 202);
  assert.equal((await invoke(controller, "GET", designPath, { headers })).json().status, "STOPPING");
  const stopping = await post(`/api/v1/goals/${goal.id}/messages`, { type: "GOAL_FEEDBACK", content: "Still too soon" }, "busy-stopping");
  assert.equal(stopping.statusCode, 409);
  assert.equal(stopping.json().error.code, "GOAL_DESIGN_BUSY");
  assert.equal((await store.listMessages(goal.id)).length, 1);
});

test("Approval API exposes once/Goal/reject/reject-because with exact revisions and no pending expiry", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const controller = new HttpController(fx.config, { store, scheduler: {}, processManager: {}, agentTools: {}, contextManager: {} });
  const goal = await store.createGoal({ title: "Approval API", initialPrompt: "test", workspacePath: fx.workspace });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  const cycle = await store.createCycle(goal.id, "PLAN", []); await store.markCoreGoalRead(goal.id, cycle.id);
  const direction = await store.stageDirection(goal.id, cycle.id, { intent: "approvals" });
  const item = await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "CREATE_WORK_ITEM", directionUpdate: null, goalStateMarkdown: null, workItemProposal: brief(direction.id), humanRequest: null });
  const headers = { authorization: `Bearer ${await store.token()}` };
  const choices = [
    { decision: "approve", grantMode: "once" }, { decision: "approve", grantMode: "goal" },
    { decision: "deny" }, { decision: "deny", rejectionReason: "Please use public evidence instead" },
  ];
  for (const [index, body] of choices.entries()) {
    const approval = await store.requestApproval({ goalId: goal.id, workItemId: item.workItemId, runId: "run_00000000000000APRV", type: "filesystem.read", reason: "exact evidence", requestedScope: { path: `/opt/approval-evidence-${index}`, access: "read", recursive: false } });
    const path = `/api/v1/approvals/${approval.id}/decision`;
    const post = (suffix, decisionBody, revision) => invoke(controller, "POST", path, { headers: { ...headers, "idempotency-key": `approval-${index}-${suffix}`, "if-match": `"${revision}"` }, body: decisionBody });
    assert.equal((await post("period", { decision: "approve", grantMode: "period" }, 1)).statusCode, 422);
    assert.equal((await post("stale", body, 9)).statusCode, 409);
    const result = await post("valid", body, 1);
    assert.equal(result.statusCode, 200);
    assert.equal(result.json().expiresAt, null);
    assert.equal(result.json().status, body.decision === "approve" ? "APPROVED" : "DENIED");
    assert.equal(result.json().grantMode, body.grantMode ?? null);
    assert.equal(result.json().rejectionReason, body.rejectionReason ?? null);
    assert.deepEqual((await post("valid", body, 1)).json(), result.json(), "idempotency returns the same decision");
    assert.equal((await post("second-decision", body, result.json().revision)).statusCode, 409);
  }
  const listed = await invoke(controller, "GET", `/api/v1/approvals?goalId=${goal.id}`, { headers });
  assert.equal(listed.json().items.length, 4);
  assert.equal((await store.readGoal(goal.id)).pendingApprovalCount, 0);
});

test("HTTP stop and resume require a current human answer and preserve the stop reason", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const controller = new HttpController(fx.config, { store, scheduler: { async abortGoal() { return true; } }, processManager: {}, agentTools: {}, contextManager: {} });
  const goal = await store.createGoal({ title: "Human gate", initialPrompt: "test", workspacePath: fx.workspace });
  const core = await store.createCoreGoalRevision(goal.id, { markdown: CORE_GOAL, source: "USER_CREATED" });
  await store.activateCoreGoalRevision(goal.id, core.revision, core.sha256, goal.revision);
  const cycle = await store.createCycle(goal.id, "PLAN", []);
  await store.markCoreGoalRead(goal.id, cycle.id);
  await store.commitSupervisorDecision(goal.id, cycle.id, { decision: "ASK_HUMAN", humanRequest: "Can we proceed?", directionUpdate: null, goalStateMarkdown: null, workItemProposal: null });
  const headers = { authorization: `Bearer ${await store.token()}` };
  const stopped = await invoke(controller, "GET", `/api/v1/goals/${goal.id}`, { headers });
  assert.equal(stopped.json().stopReason.message, "Can we proceed?");
  const post = (key, path, body, revision) => invoke(controller, "POST", path, { headers: { ...headers, "idempotency-key": key, ...(revision ? { "if-match": `"${revision}"` } : {}) }, body });
  const path = `/api/v1/goals/${goal.id}/control`;
  assert.equal((await post("pause-waiting", path, { action: "pause" }, stopped.json().revision)).statusCode, 409);
  const unanswered = await post("resume-unanswered", path, { action: "resume" }, stopped.json().revision);
  assert.equal(unanswered.statusCode, 409);
  assert.equal(unanswered.json().error.code, "HUMAN_ANSWER_REQUIRED");
  const answer = await post("answer-current", `/api/v1/goals/${goal.id}/messages`, { type: "GOAL_FEEDBACK", content: "Yes", replyToCycleId: cycle.id });
  assert.equal(answer.statusCode, 202);
  assert.equal(answer.json().replyToCycleId, cycle.id);
  const resumed = await post("resume-answered", path, { action: "resume" }, stopped.json().revision);
  assert.equal(resumed.statusCode, 200);
  assert.equal(resumed.json().state, "ACTIVE");
  assert.equal(resumed.json().stopReason, null);
});

test("SSE broadcast honors Goal and Work Item filters", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const controller = new HttpController(fx.config, { store, scheduler: null, processManager: { close() {} }, agentTools: {}, contextManager: {} });
  const writes = [];
  const response = { destroyed: false, write(value) { writes.push(value); } };
  controller.sse.set(response, { goalId: "goal_A", workItemId: "work_A" });
  controller.broadcast({ id: "1", type: "x", goalId: "goal_B", workItemId: "work_A" });
  controller.broadcast({ id: "2", type: "x", goalId: "goal_A", workItemId: "work_B" });
  controller.broadcast({ id: "3", type: "x", goalId: "goal_A", workItemId: "work_A" });
  assert.equal(writes.length, 1);
  assert.match(writes[0], /id: 3/);
});

test("permanent deletion requires abandonment, authentication, confirmation and revision, and is idempotent", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const manager = new ProcessManager(fx.config, store, {});
  const controller = new HttpController(fx.config, { store, scheduler: null, processManager: manager });
  const goal = await store.createGoal({ title: "Delete through API", initialPrompt: "test", workspacePath: fx.workspace });
  const path = `/api/v1/goals/${goal.id}`;
  const headers = { authorization: `Bearer ${await store.token()}`, "idempotency-key": "delete-request-key" };
  assert.equal((await invoke(controller, "DELETE", path)).statusCode, 401);
  const active = await invoke(controller, "DELETE", path, { headers, body: {} });
  assert.equal(active.statusCode, 409);
  assert.equal(active.json().error.code, "GOAL_NOT_ABANDONED");
  assert.match(active.json().error.message, /请先放弃该目标/);
  const abandoned = await store.controlGoal(goal.id, "abandon");
  assert.equal((await invoke(controller, "DELETE", path, { headers, body: {} })).statusCode, 422);
  const body = { confirmGoalId: goal.id };
  assert.equal((await invoke(controller, "DELETE", path, { headers, body })).statusCode, 422);
  assert.equal((await invoke(controller, "DELETE", path, { headers: { ...headers, "if-match": '"1"' }, body })).statusCode, 409);
  const request = () => invoke(controller, "DELETE", path, { headers: { ...headers, "if-match": `"${abandoned.revision}"` }, body });
  controller.agentRequests.set(goal.id, 1);
  assert.equal((await request()).json().error.code, "GOAL_DELETE_BUSY");
  controller.agentRequests.delete(goal.id);
  const prune = controller.goalCleanup.removeSharedRecords;
  controller.goalCleanup.removeSharedRecords = async () => { throw new Error("simulated cleanup interruption"); };
  assert.equal((await request()).json().error.code, "GOAL_DELETE_FAILED");
  assert.equal((await invoke(controller, "GET", path, { headers })).json().cleanupPending, true);
  assert.equal((await invoke(controller, "GET", `${path}/design`, { headers })).json().error.code, "GOAL_DELETE_BUSY");
  controller.goalCleanup.removeSharedRecords = prune;
  const first = await request();
  assert.equal(first.statusCode, 200, JSON.stringify(first.json()));
  assert.equal(first.json().deleted, true);
  assert.deepEqual((await request()).json(), first.json());
  assert.equal((await invoke(controller, "GET", path, { headers })).statusCode, 404);
  const script = await invoke(controller, "GET", "/ui/goal-deletion.js");
  assert.equal(script.statusCode, 200);
  assert.match(Buffer.concat(script.chunks).toString(), /method: "DELETE"/);
  const cors = await invoke(controller, "OPTIONS", path, { headers: { origin: "http://127.0.0.1:43117" } });
  assert.match(cors.getHeader("access-control-allow-methods"), /DELETE/);
});

test("HTTP shutdown stops accepting connections before ending SSE clients", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  const order = [];
  const controller = new HttpController(fx.config, {
    store,
    scheduler: { async stop() { order.push("scheduler.stop"); } },
    processManager: { async close() { order.push("process.close"); } },
    agentTools: {},
    contextManager: {},
  });
  controller.server = {
    close(callback) {
      order.push("server.close");
      queueMicrotask(() => callback());
    },
    closeAllConnections() { order.push("server.closeAllConnections"); },
  };
  controller.sse.set({ end() { order.push("sse.end"); } }, {});

  await controller.close();

  assert.deepEqual(order, ["server.close", "sse.end", "server.closeAllConnections", "scheduler.stop", "process.close", "server.closeAllConnections"]);
  assert.equal(controller.server, null);
  assert.equal(controller.closing, false);
});
