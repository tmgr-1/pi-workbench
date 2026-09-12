import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { StateStore } from "../../src/store/state-store.js";
import { HttpController } from "../../src/controller/http-server.js";
import { fixture, CORE_GOAL } from "../helpers.js";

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
  assert.match(Buffer.concat(openapi.chunks).toString("utf8"), /version: 0\.3\.0/);
  const ui = await invoke(controller, "GET", "/");
  assert.equal(ui.statusCode, 200);
  assert.match(ui.getHeader("content-security-policy"), /script-src 'self'/);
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
