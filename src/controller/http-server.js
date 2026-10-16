import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { ids } from "../core/ids.js";
import { PiWorkError, invariant, toErrorResponse } from "../core/errors.js";
import { sha256 } from "../core/fs.js";
import { IdempotencyStore } from "../store/idempotency.js";
import { GoalCleanup } from "../store/goal-cleanup.js";
import { rejectUnknownKeys, string } from "../domain/validation.js";
import { localServiceUrl } from "../core/service-address.js";

const MEDIA_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".yaml": "application/yaml; charset=utf-8",
});

function route(pattern, pathname) {
  const keys = [];
  const expression = new RegExp(`^${pattern.replace(/:[A-Za-z]+/g, (part) => { keys.push(part.slice(1)); return "([^/]+)"; })}$`);
  const match = pathname.match(expression);
  if (!match) return null;
  return Object.fromEntries(keys.map((key, index) => [key, decodeURIComponent(match[index + 1])]));
}

function parseIfMatch(request) {
  const raw = request.headers["if-match"];
  if (!raw) return undefined;
  const value = Number(String(raw).replace(/^W\//, "").replaceAll('"', ""));
  if (!Number.isInteger(value) || value < 1) throw new PiWorkError("VALIDATION_FAILED", "If-Match must contain a positive integer revision");
  return value;
}

function sendJson(response, status, value, headers = {}) {
  const body = `${JSON.stringify(value)}\n`;
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store", ...headers });
  response.end(body);
}

async function bodyJson(request, maximum) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maximum) throw new PiWorkError("VALIDATION_FAILED", "Request body exceeds configured limit", { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    throw new PiWorkError("VALIDATION_FAILED", "Request body is not valid JSON", { cause: error });
  }
}

function tokenMatches(expected, candidate) {
  if (!candidate) return false;
  const left = Buffer.from(sha256(expected));
  const right = Buffer.from(sha256(candidate));
  return left.length === right.length && timingSafeEqual(left, right);
}

export class HttpController {
  constructor(config, services) {
    this.config = config;
    this.store = services.store;
    this.apiToken = services.apiToken;
    this.scheduler = services.scheduler;
    this.processManager = services.processManager;
    this.agentTools = services.agentTools;
    this.contextManager = services.contextManager;
    this.idempotency = new IdempotencyStore(config.paths.stateDir);
    this.agentRequests = new Map();
    this.goalCleanup = new GoalCleanup(config, { ...services, idempotency: this.idempotency, hasPendingTools: goalId => (this.agentRequests.get(goalId) ?? 0) > 0 });
    this.publicRequests = Promise.resolve();
    this.server = null;
    this.closing = false;
    this.closePromise = null;
    this.sse = new Map();
    this.boundEvent = (event) => this.broadcast(event);
  }

  async start() {
    if (this.server) return this.address();
    this.closing = false;
    await this.store.initialize();
    await this.processManager.initialize();
    this.server = createServer((request, response) => this.handle(request, response).catch((error) => this.handleError(error, response)));
    this.server.requestTimeout = 0;
    this.server.headersTimeout = 30_000;
    await new Promise((resolvePromise, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.config.service.port, this.config.service.host, () => {
        this.server.off("error", reject);
        resolvePromise();
      });
    });
    this.store.on("event", this.boundEvent);
    return this.address();
  }

  address() {
    const address = this.server?.address();
    const port = typeof address === "object" && address ? address.port : this.config.service.port;
    return { host: this.config.service.host, port, url: localServiceUrl(this.config.service.host, port) };
  }

  async close(options = {}) {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    const server = this.server;
    const serverClosed = server ? new Promise((resolvePromise, reject) => {
      server.close((error) => error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolvePromise());
    }) : Promise.resolve();
    this.closePromise = (async () => {
      try {
        this.store.off("event", this.boundEvent);
        for (const client of this.sse.keys()) client.end();
        this.sse.clear();
        server?.closeAllConnections?.();
        await this.scheduler?.stop({ abortCurrent: options.abortCurrent ?? false });
        await this.processManager.close({ stopActive: options.stopManagedProcess ?? false });
      } finally {
        for (const client of this.sse.keys()) client.end();
        this.sse.clear();
        server?.closeAllConnections?.();
        try {
          await serverClosed;
        } finally {
          if (this.server === server) this.server = null;
          this.closing = false;
          this.closePromise = null;
        }
      }
    })();
    return this.closePromise;
  }

  async authenticatePublic(request) {
    const header = request.headers.authorization ?? "";
    const candidate = header.startsWith("Bearer ") ? header.slice(7) : "";
    const expected = this.apiToken ?? await this.store.token();
    if (!tokenMatches(expected, candidate)) throw new PiWorkError("AUTH_REQUIRED", "A valid local bearer token is required");
  }

  async runContext(request) {
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const run = await this.store.activeAgentRun();
    if (!run || !tokenMatches(run.tokenHash, sha256(token))) throw new PiWorkError("AUTH_REQUIRED", "A valid active Agent Run token is required");
    const permission = await this.store.readPermissionSnapshot(run.goalId, run.permissionSnapshotId);
    return {
      role: run.role,
      goalId: run.goalId,
      workItemId: run.workItemId,
      cycleId: run.cycleId,
      runId: run.id,
      sessionId: run.sessionId,
      permission,
    };
  }

  cors(request, response) {
    const origin = request.headers.origin;
    if (!origin) return;
    const allowed = new Set([`http://127.0.0.1:${this.address().port}`, `http://localhost:${this.address().port}`]);
    if (allowed.has(origin)) {
      response.setHeader("access-control-allow-origin", origin);
      response.setHeader("vary", "Origin");
      response.setHeader("access-control-allow-headers", "authorization,content-type,idempotency-key,if-match,last-event-id");
      response.setHeader("access-control-allow-methods", "GET,POST,DELETE,OPTIONS");
    }
  }

  async handle(request, response) {
    const requestId = ids.request();
    response.setHeader("x-request-id", requestId);
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("content-security-policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    this.cors(request, response);
    if (request.method === "OPTIONS") { response.writeHead(204); response.end(); return; }
    const url = new URL(request.url, this.address().url);
    if (url.pathname.startsWith("/internal/v1/")) return this.internal(request, response, url, requestId);
    if (url.pathname === "/" || url.pathname.startsWith("/ui/")) return this.staticAsset(response, url.pathname);
    if (request.method === "GET" && url.pathname === "/api/v1/health") return sendJson(response, 200, { status: "ok", version: "0.3.1" });
    if (request.method === "GET" && url.pathname === "/api/v1/openapi.yaml") return this.openApi(response);
    await this.authenticatePublic(request);
    // Public reads can materialize legacy records. Drain them before cleanup
    // and keep subsequent requests out until shared indexes/caches are consistent.
    // Agent tools use a separate route; unrelated Goals continue running.
    const operation = this.publicRequests.then(() => this.publicApi(request, response, url, requestId));
    this.publicRequests = operation.catch(() => {});
    return operation;
  }

  async staticAsset(response, pathname) {
    const relative = pathname === "/" ? "index.html" : pathname.slice("/ui/".length);
    if (!/^[A-Za-z0-9._/-]+$/.test(relative) || relative.includes("..")) throw new PiWorkError("NOT_FOUND", "Asset not found");
    const candidates = [join(this.config.meta.projectRoot, "src", "web", relative), join(this.config.meta.projectRoot, "dist", "web", relative)];
    for (const path of candidates) {
      try {
        const body = await readFile(path);
        response.writeHead(200, { "content-type": MEDIA_TYPES[extname(path)] ?? "application/octet-stream", "content-length": body.length, "cache-control": "no-cache" });
        response.end(body);
        return;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    throw new PiWorkError("NOT_FOUND", "Asset not found");
  }

  async openApi(response) {
    const candidates = [
      join(this.config.meta.projectRoot, "openapi", "openapi.yaml"),
      join(this.config.meta.projectRoot, "dist", "openapi", "openapi.yaml"),
      join(this.config.meta.projectRoot, "design", "openapi", "openapi.yaml"),
    ];
    for (const path of candidates) {
      try {
        const body = await readFile(path);
        response.writeHead(200, { "content-type": "application/yaml; charset=utf-8", "content-length": body.length });
        response.end(body);
        return;
      } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    throw new PiWorkError("NOT_FOUND", "OpenAPI document is not installed");
  }

  async mutate(request, body, operation) {
    const key = request.headers["idempotency-key"];
    if (!key) throw new PiWorkError("VALIDATION_FAILED", "Idempotency-Key is required for this operation");
    return this.idempotency.withResult ? this.idempotency.withResult(key, { method: request.method, url: request.url, body }, operation) : this.idempotency.execute(key, { method: request.method, url: request.url, body }, operation);
  }

  async publicApi(request, response, url) {
    const method = request.method;
    let params;
    const nestedGoal = url.pathname.match(/^\/api\/v1\/goals\/(goal_[0-9A-Z]{10,64})\//)?.[1];
    if (nestedGoal) invariant(!(await this.store.readGoal(nestedGoal)).cleanupPending, "GOAL_DELETE_BUSY", "This Goal is partly deleted; use permanent deletion to finish cleanup");
    if (method === "GET" && url.pathname === "/api/v1/status") return sendJson(response, 200, await this.store.systemStatus());
    if (method === "GET" && url.pathname === "/api/v1/events") return this.eventStream(request, response, {});
    if (url.pathname === "/api/v1/goals" && method === "GET") return sendJson(response, 200, { items: await this.store.listGoals({ state: url.searchParams.get("state") ?? undefined }) });
    if (url.pathname === "/api/v1/goals" && method === "POST") {
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      const goal = await this.mutate(request, body, () => this.store.createGoal(body));
      return sendJson(response, 201, goal, { etag: `"${goal.revision}"` });
    }
    if ((params = route("/api/v1/goals/:goalId", url.pathname)) && method === "GET") {
      const goal = await this.store.readGoal(params.goalId);
      return sendJson(response, 200, goal, { etag: `"${goal.revision}"` });
    }
    if ((params = route("/api/v1/goals/:goalId", url.pathname)) && method === "DELETE") {
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      const result = await this.mutate(request, body, async () => {
        await this.goalCleanup.assertAbandoned(params.goalId);
        rejectUnknownKeys(body, ["confirmGoalId"], "Goal deletion request");
        invariant(body.confirmGoalId === params.goalId, "VALIDATION_FAILED", "Confirm the exact Goal ID before deleting its files");
        const revision = parseIfMatch(request);
        invariant(revision !== undefined, "VALIDATION_FAILED", "If-Match is required for permanent Goal deletion");
        return this.goalCleanup.delete(params.goalId, revision);
      });
      return sendJson(response, 200, result);
    }
    if ((params = route("/api/v1/goals/:goalId/design", url.pathname)) && method === "GET") return sendJson(response, 200, await this.store.readGoalDesign(params.goalId));
    if ((params = route("/api/v1/goals/:goalId/design/draft", url.pathname)) && method === "POST") {
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      return sendJson(response, 200, await this.mutate(request, body, () => this.store.saveGoalDesignDraft(params.goalId, body, parseIfMatch(request))));
    }
    if ((params = route("/api/v1/goals/:goalId/design/interrupt", url.pathname)) && method === "POST") {
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      const result = await this.mutate(request, body, async () => {
        const interrupted = await this.store.requestGoalDesignInterrupt(params.goalId, body);
        this.scheduler?.interruptGoalDesign(params.goalId, interrupted.jobId);
        return interrupted;
      });
      return sendJson(response, 202, result);
    }
    if ((params = route("/api/v1/goals/:goalId/design/complete", url.pathname)) && method === "POST") {
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      rejectUnknownKeys(body, ["expectedDraftRevision"], "complete Goal Design request");
      return sendJson(response, 200, await this.mutate(request, body, () => this.store.completeGoalDesign(params.goalId, body.expectedDraftRevision, parseIfMatch(request))));
    }
    if ((params = route("/api/v1/goals/:goalId/messages", url.pathname)) && method === "POST") {
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      return sendJson(response, 202, await this.mutate(request, body, () => this.store.createMessage(params.goalId, body)));
    }
    if ((params = route("/api/v1/goals/:goalId/messages", url.pathname)) && method === "GET") return sendJson(response, 200, { items: await this.store.listMessages(params.goalId, url.searchParams.get("state") ?? undefined) });
    if ((params = route("/api/v1/goals/:goalId/cycles", url.pathname)) && method === "GET") return sendJson(response, 200, { items: await this.store.listCycles(params.goalId, { type: url.searchParams.get("type") ?? undefined }) });
    if ((params = route("/api/v1/goals/:goalId/control", url.pathname)) && method === "POST") {
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      rejectUnknownKeys(body, ["action", "reason", "decision", "reviewedRecoveryWorkItemId"], "Goal control request");
      const goal = await this.mutate(request, body, async () => {
        const result = await this.store.controlGoal(params.goalId, body.action, body.reason, parseIfMatch(request), { decision: body.decision, reviewedRecoveryWorkItemId: body.reviewedRecoveryWorkItemId });
        if (["pause", "abort", "abandon"].includes(body.action)) await this.scheduler?.abortGoal(params.goalId).catch(() => false);
        return result;
      });
      return sendJson(response, 200, goal, { etag: `"${goal.revision}"` });
    }
    if ((params = route("/api/v1/goals/:goalId/core-goal/revisions", url.pathname))) {
      if (method === "GET") return sendJson(response, 200, await this.store.listCoreGoalRevisions(params.goalId));
      if (method === "POST") {
        const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
        return sendJson(response, 201, await this.mutate(request, body, () => this.store.createCoreGoalRevision(params.goalId, body)));
      }
    }
    if ((params = route("/api/v1/goals/:goalId/core-goal/revisions/:revision/activate", url.pathname)) && method === "POST") {
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      rejectUnknownKeys(body, ["expectedSha256"], "Core Goal activation request");
      const result = await this.mutate(request, body, () => this.store.activateCoreGoalRevision(params.goalId, Number(params.revision), body.expectedSha256, parseIfMatch(request)));
      return sendJson(response, 200, result);
    }
    if ((params = route("/api/v1/goals/:goalId/core-goal/revisions/:revision", url.pathname)) && method === "GET") return sendJson(response, 200, await this.store.readCoreGoalRevision(params.goalId, Number(params.revision)));
    if ((params = route("/api/v1/goals/:goalId/goal-state", url.pathname)) && method === "GET") return sendJson(response, 200, await this.store.readGoalState(params.goalId));
    if ((params = route("/api/v1/goals/:goalId/directions", url.pathname)) && method === "GET") return sendJson(response, 200, { items: await this.store.listDirections(params.goalId) });
    if ((params = route("/api/v1/goals/:goalId/work-items", url.pathname)) && method === "GET") return sendJson(response, 200, { items: await this.store.listWorkItems(params.goalId) });
    if ((params = route("/api/v1/goals/:goalId/events", url.pathname)) && method === "GET") return this.eventStream(request, response, { goalId: params.goalId });
    if ((params = route("/api/v1/work-items/:workItemId", url.pathname)) && method === "GET") return sendJson(response, 200, await this.store.readWorkItem(params.workItemId));
    if ((params = route("/api/v1/work-items/:workItemId/handoff", url.pathname)) && method === "GET") return sendJson(response, 200, await this.store.readHandoff(params.workItemId));
    if ((params = route("/api/v1/work-items/:workItemId/events", url.pathname)) && method === "GET") {
      const item = await this.store.readWorkItem(params.workItemId);
      return this.eventStream(request, response, { goalId: item.goalId, workItemId: item.id });
    }
    if ((params = route("/api/v1/goals/:goalId/contexts", url.pathname)) && method === "GET") return sendJson(response, 200, { items: await this.store.listContexts(params.goalId, { kind: url.searchParams.get("kind") ?? undefined }) });
    if ((params = route("/api/v1/contexts/:contextId/content", url.pathname)) && method === "GET") return sendJson(response, 200, await this.store.readContextContent(params.contextId, Number(url.searchParams.get("offset") ?? 0), Number(url.searchParams.get("maxBytes") ?? 65536)));
    if ((params = route("/api/v1/contexts/:contextId", url.pathname)) && method === "GET") return sendJson(response, 200, await this.store.readContext(params.contextId));
    if (url.pathname === "/api/v1/approvals" && method === "GET") return sendJson(response, 200, { items: await this.store.listApprovals({ state: url.searchParams.get("state") ?? undefined, goalId: url.searchParams.get("goalId") ?? undefined }) });
    if ((params = route("/api/v1/approvals/:approvalId/decision", url.pathname)) && method === "POST") {
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      return sendJson(response, 200, await this.mutate(request, body, () => this.store.decideApproval(params.approvalId, body, parseIfMatch(request))));
    }
    if ((params = route("/api/v1/approvals/:approvalId", url.pathname)) && method === "GET") {
      const approval = await this.store.readApproval(params.approvalId);
      return sendJson(response, 200, approval, { etag: `"${approval.revision}"` });
    }
    if (url.pathname === "/api/v1/process" && method === "GET") {
      const slot = await this.store.processSlot();
      return sendJson(response, 200, slot, { etag: `"${slot.revision}"` });
    }
    if (url.pathname === "/api/v1/process/start" && method === "POST") {
      if (!this.config.service.userProcessStartEnabled) throw new PiWorkError("PERMISSION_DENIED", "User Process start endpoint is disabled");
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      const result = await this.mutate(request, body, async () => {
        const goal = await this.store.readGoal(body.goalId, { internal: true });
        const permission = this.store.buildPermissionSnapshot(goal, ids.permission());
        permission.role = "USER";
        permission.allowManagedProcessStart = true;
        permission.readableRoots = [goal.workspace];
        return this.processManager.start(body, { role: "USER", goalId: goal.id, workItemId: null, runId: null, permission });
      });
      return sendJson(response, 201, result);
    }
    if (url.pathname === "/api/v1/process/log" && method === "GET") return sendJson(response, 200, await this.processManager.log(Object.fromEntries(url.searchParams)));
    if (url.pathname === "/api/v1/process/jobs" && method === "GET") return sendJson(response, 200, await this.processManager.list());
    if (url.pathname === "/api/v1/process/stop" && method === "POST") {
      const body = await bodyJson(request, this.config.service.requestBodyMaxBytes);
      rejectUnknownKeys(body, ["reason"], "Process stop request");
      const reason = string(body.reason, "reason", { max: 2000 });
      return sendJson(response, 200, await this.mutate(request, body, () => this.processManager.stop(reason, { actor: "USER", expectedRevision: parseIfMatch(request) })));
    }
    if ((params = route("/api/v1/process/jobs/:processId", url.pathname)) && method === "GET") return sendJson(response, 200, await this.processManager.get(params.processId));
    throw new PiWorkError("NOT_FOUND", "API route not found");
  }

  async internal(request, response, url) {
    if (request.method !== "POST") throw new PiWorkError("NOT_FOUND", "Internal route not found");
    const context = await this.runContext(request);
    this.agentRequests.set(context.goalId, (this.agentRequests.get(context.goalId) ?? 0) + 1);
    try { return await this.internalForRun(request, response, url, context); }
    finally {
      const remaining = this.agentRequests.get(context.goalId) - 1;
      if (remaining) this.agentRequests.set(context.goalId, remaining);
      else this.agentRequests.delete(context.goalId);
    }
  }

  async internalForRun(request, response, url, context) {
    invariant((await this.store.readGoal(context.goalId)).state !== "ABANDONED", "PERMISSION_DENIED", "An abandoned Goal cannot issue new Agent requests");
    const body = await bodyJson(request, Math.max(this.config.service.requestBodyMaxBytes, this.config.context.objectizeToolOutputAfterBytes * 4));
    let params;
    if ((params = route("/internal/v1/tools/:toolName", url.pathname))) {
      const abort = new AbortController();
      const onAborted = () => abort.abort();
      request.once("aborted", onAborted);
      response.once("close", onAborted);
      let result;
      try {
        result = await this.agentTools.execute(params.toolName, body.input ?? {}, { ...context, toolCallId: body.toolCallId, signal: abort.signal });
      } finally {
        request.off("aborted", onAborted);
        response.off("close", onAborted);
      }
      return sendJson(response, 200, result);
    }
    if (url.pathname === "/internal/v1/system-prompt") return sendJson(response, 200, { systemPrompt: await this.contextManager.systemPrompt(context) });
    if (url.pathname === "/internal/v1/context") return sendJson(response, 200, { messages: await this.contextManager.project(body.messages, context) });
    if (url.pathname === "/internal/v1/lifecycle") {
      await this.store.appendEvent("agent.lifecycle", { event: body.event }, context);
      return sendJson(response, 200, { accepted: true });
    }
    throw new PiWorkError("NOT_FOUND", "Internal route not found");
  }

  async eventStream(request, response, filter) {
    if (this.closing) throw new PiWorkError("INTERNAL_ERROR", "Controller is shutting down", { status: 503, retryable: true });
    const afterId = request.headers["last-event-id"] ?? "";
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    response.write(": pi-work events\n\n");
    for (const event of await this.store.readEvents({ ...filter, afterId })) this.writeEvent(response, event);
    if (this.closing) {
      response.end();
      return null;
    }
    const client = { response, filter };
    this.sse.set(response, filter);
    const keepAlive = setInterval(() => response.write(": keep-alive\n\n"), 15000);
    keepAlive.unref();
    request.on("close", () => { clearInterval(keepAlive); this.sse.delete(response); });
    return client;
  }

  writeEvent(response, event) {
    response.write(`event: ${event.type}\nid: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  broadcast(event) {
    for (const [response, filter] of this.sse) {
      if (response.destroyed) { this.sse.delete(response); continue; }
      if (filter.goalId && event.goalId !== filter.goalId) continue;
      if (filter.workItemId && event.workItemId !== filter.workItemId) continue;
      this.writeEvent(response, event);
    }
  }

  handleError(error, response) {
    if (response.headersSent) { response.end(); return; }
    const requestId = response.getHeader("x-request-id") ?? ids.request();
    if (!(error instanceof PiWorkError)) {
      process.stderr.write(`[pi-work] ${requestId} INTERNAL_ERROR: ${error?.stack ?? error}\n`);
    }
    const { status, body } = toErrorResponse(error, requestId);
    sendJson(response, status, body);
  }
}

export { bodyJson, parseIfMatch, route, sendJson, tokenMatches };
