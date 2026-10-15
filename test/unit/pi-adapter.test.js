import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { PiAdapter } from "../../src/pi/pi-adapter.js";
import { RpcClient } from "../../src/pi/rpc-client.js";
import { fixture } from "../helpers.js";
import { PiWorkError } from "../../src/core/errors.js";

function assistant(stopReason, errorMessage) {
  return { type: "message_end", message: { role: "assistant", stopReason, errorMessage, usage: { totalTokens: 1 } } };
}

function mockRpc(t, events) {
  const commands = [];
  t.mock.method(RpcClient.prototype, "start", async function () {
    this.child = { pid: process.pid };
    return this;
  });
  t.mock.method(RpcClient.prototype, "command", async function (type, fields = {}) {
    commands.push({ type, ...fields });
    if (type === "get_state") return { model: { id: "mock" } };
    if (type === "get_last_assistant_text") return { text: "Recovered result" };
    if (type === "prompt") {
      setImmediate(() => {
        for (const event of events) {
          if (typeof event === "function") { event(this); continue; }
          this.emit("message", event);
          this.emit(event.type, event);
        }
      });
    }
    return {};
  });
  const stop = t.mock.method(RpcClient.prototype, "stop", async function () { this.closed = true; });
  return { commands, stop };
}

async function setup(t, role = "WORKER") {
  const fx = await fixture();
  t.after(() => fx.cleanup());
  const run = {
    role,
    cwd: fx.workspace,
    sessionDir: join(fx.root, "session"),
    sessionId: "test-session",
    name: "test-run",
    controllerUrl: "http://127.0.0.1:1",
    token: "test-run-token",
    prompt: "Test without contacting a model",
    timeoutMs: 1000,
    ...(role === "WORKER" ? { budget: fx.config.worker.defaultBudget } : {}),
  };
  return { config: fx.config, run };
}

for (const role of ["SUPERVISOR", "WORKER"]) {
  test(`${role} enables compaction and accepts a successful overflow retry`, async (t) => {
    const { config, run } = await setup(t, role);
    const { commands, stop } = mockRpc(t, [
      { type: "turn_start" },
      assistant("error", "context window exceeded"),
      { type: "agent_end" },
      { type: "compaction_start", reason: "overflow" },
      { type: "compaction_end", reason: "overflow", aborted: false, willRetry: true },
      { type: "turn_start" },
      assistant("stop"),
      { type: "agent_settled" },
    ]);
    const result = await new PiAdapter(config).run(run);
    assert.equal(result.assistantText, "Recovered result");
    assert.deepEqual(commands.find((command) => command.type === "set_auto_compaction"), { type: "set_auto_compaction", enabled: true });
    assert.ok(commands.findIndex((command) => command.type === "set_auto_compaction") < commands.findIndex((command) => command.type === "prompt"));
    assert.equal(stop.mock.callCount(), 1);
  });
}

test("Pi recovery does not hide the final failed attempt", async (t) => {
  const { config, run } = await setup(t);
  mockRpc(t, [
    assistant("error", "initial overflow"),
    assistant("toolUse"),
    assistant("error", "retry also failed"),
    { type: "agent_settled" },
  ]);
  await assert.rejects(new PiAdapter(config).run(run), { code: "INTERNAL_ERROR", message: "retry also failed" });
});

test("an aborted retry does not erase the original provider failure", async (t) => {
  const { config, run } = await setup(t);
  mockRpc(t, [assistant("error", "context window exceeded"), assistant("aborted"), { type: "agent_settled" }]);
  await assert.rejects(new PiAdapter(config).run(run), { code: "INTERNAL_ERROR", message: "context window exceeded" });
});

test("a successful response after a Worker budget abort does not clear the budget failure", async (t) => {
  const { config, run } = await setup(t);
  run.budget.maxTurns = 1;
  mockRpc(t, [{ type: "turn_start" }, { type: "turn_start" }, assistant("stop"), { type: "agent_settled" }]);
  await assert.rejects(new PiAdapter(config).run(run), { code: "BUDGET_EXHAUSTED" });
});

test("a host-committed Handoff at the last allowed turn ends work before closing events", async t => {
  const { config, run } = await setup(t);
  const handoff = new AbortController();
  const receipt = { handoffId: "handoff-test", reviewJobId: "review-test" };
  run.handoffSignal = handoff.signal;
  run.budget.maxTurns = 1;
  run.budget.tokenLimit = 1;
  let exhausted = 0; let rpc;
  run.onBudgetExhausted = () => { exhausted += 1; };
  run.onSpawn = ({ client }) => { rpc = client; };
  const { commands, stop } = mockRpc(t, [
    { type: "turn_start" }, assistant("toolUse"),
    () => handoff.abort(receipt),
    { type: "tool_execution_end", toolName: "handoff_submit", isError: false },
    { type: "turn_start" },
    { type: "message_update", usage: { totalTokens: 1000 } },
    assistant("error", "This operation was aborted"),
    { type: "agent_settled" },
  ]);
  const result = await new PiAdapter(config).run(run);
  assert.deepEqual(result.acceptedHandoff, receipt);
  assert.equal(result.cleanupWarning, null);
  assert.equal(exhausted, 0);
  assert.equal(commands.filter(command => command.type === "abort").length, 1);
  assert.equal(stop.mock.callCount(), 1);
  assert.equal(rpc.listenerCount("agent_settled"), 0);
  assert.equal(rpc.listenerCount("message"), 0);
});

test("model text or a tool-end event alone cannot create the host completion boundary", async t => {
  const { config, run } = await setup(t);
  run.budget.maxTurns = 1;
  mockRpc(t, [
    { type: "turn_start" }, assistant("stop"),
    { type: "tool_execution_end", toolName: "handoff_submit", result: { details: { publishedAt: "now" } }, isError: false },
    { type: "turn_start" }, { type: "agent_settled" },
  ]);
  await assert.rejects(new PiAdapter(config).run(run), { code: "BUDGET_EXHAUSTED" });
});

for (const cause of ["turn", "token", "provider"]) {
  test(`a late valid Handoff cannot erase a pre-commit ${cause} failure`, async t => {
    const { config, run } = await setup(t);
    const handoff = new AbortController();
    run.handoffSignal = handoff.signal;
    run.budget.maxTurns = 1;
    run.budget.tokenLimit = cause === "token" ? 0 : null;
    mockRpc(t, [
      { type: "turn_start" },
      ...(cause === "turn" ? [{ type: "turn_start" }] : [assistant(cause === "provider" ? "error" : "toolUse", "real provider error")]),
      () => handoff.abort({ handoffId: "late" }),
      assistant("stop"), { type: "agent_settled" },
    ]);
    await assert.rejects(new PiAdapter(config).run(run), { code: cause === "provider" ? "INTERNAL_ERROR" : "BUDGET_EXHAUSTED" });
  });
}

test("the Handoff completion signal does not change Supervisor failure handling", async t => {
  const { config, run } = await setup(t, "SUPERVISOR");
  const handoff = new AbortController();
  run.handoffSignal = handoff.signal;
  mockRpc(t, [() => handoff.abort({ handoffId: "not-worker" }), assistant("error", "Supervisor failed"), { type: "agent_settled" }]);
  await assert.rejects(new PiAdapter(config).run(run), { code: "INTERNAL_ERROR", message: "Supervisor failed" });
});

test("post-Handoff cleanup is bounded independently of the working timeout", async t => {
  const { config, run } = await setup(t);
  config.pi.stopGraceMs = 20;
  run.timeoutMs = 10;
  const handoff = new AbortController();
  run.handoffSignal = handoff.signal;
  let rpc;
  run.onSpawn = ({ client }) => { rpc = client; };
  const { commands, stop } = mockRpc(t, [() => handoff.abort({ handoffId: "complete-but-stuck" })]);
  const keepAlive = setTimeout(() => {}, 1000); t.after(() => clearTimeout(keepAlive));
  const result = await new PiAdapter(config).run(run);
  assert.equal(result.acceptedHandoff.handoffId, "complete-but-stuck");
  assert.match(result.cleanupWarning, /cleanup grace period/);
  assert.equal(commands.some(command => command.type === "get_session_stats"), false);
  assert.ok(stop.mock.calls[0].arguments[0] <= 1);
  assert.equal(rpc.listenerCount("agent_settled"), 0);
});

test("the working timeout before Handoff remains a real failure", async t => {
  const { config, run } = await setup(t);
  run.timeoutMs = 10;
  const handoff = new AbortController();
  run.handoffSignal = handoff.signal;
  mockRpc(t, []);
  const late = setTimeout(() => handoff.abort({ handoffId: "too-late" }), 60);
  t.after(() => clearTimeout(late));
  await assert.rejects(new PiAdapter(config).run(run), { code: "BUDGET_EXHAUSTED" });
});

test("a Handoff committed beyond the working deadline cannot win a delayed timer race", async t => {
  const { config, run } = await setup(t);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  run.timeoutMs = 50;
  const handoff = new AbortController();
  run.handoffSignal = handoff.signal;
  mockRpc(t, [() => { now = 51; handoff.abort({ handoffId: "past-deadline" }); }, { type: "agent_settled" }]);
  await assert.rejects(new PiAdapter(config).run(run), { code: "BUDGET_EXHAUSTED" });
});

test("failed optional statistics after Handoff cannot fail the completed work", async t => {
  const { config, run } = await setup(t);
  const handoff = new AbortController();
  run.handoffSignal = handoff.signal;
  mockRpc(t, [() => handoff.abort({ handoffId: "complete" }), { type: "agent_settled" }]);
  const command = RpcClient.prototype.command;
  t.mock.method(RpcClient.prototype, "command", async function (type, ...arguments_) {
    if (["get_session_stats", "get_last_assistant_text"].includes(type)) throw new Error("RPC closed during metadata query");
    return command.call(this, type, ...arguments_);
  });
  const result = await new PiAdapter(config).run(run);
  assert.equal(result.acceptedHandoff.handoffId, "complete");
  assert.equal(result.stats, null);
  assert.equal(result.assistantText, null);
});

test("an explicit stop wins even after an accepted Handoff", async t => {
  const { config, run } = await setup(t);
  const handoff = new AbortController(); const interrupted = new AbortController();
  const reason = new PiWorkError("WORKER_INTERRUPTED", "User paused the Goal");
  run.handoffSignal = handoff.signal; run.signal = interrupted.signal;
  const { commands, stop } = mockRpc(t, [() => handoff.abort({ handoffId: "complete" }), () => interrupted.abort(reason)]);
  await assert.rejects(new PiAdapter(config).run(run), error => error === reason);
  assert.equal(commands.some(command => command.type === "get_session_stats"), false);
  assert.equal(stop.mock.callCount(), 1);
});

test("either explicit compaction disable switch is respected", async (t) => {
  const { config, run } = await setup(t);
  const { commands } = mockRpc(t, [assistant("stop"), { type: "agent_settled" }]);
  config.pi.autoCompaction = false;
  await new PiAdapter(config).run(run);
  config.pi.autoCompaction = true;
  config.context.disablePiAutomaticCompaction = true;
  await new PiAdapter(config).run(run);
  assert.deepEqual(commands.filter((command) => command.type === "set_auto_compaction").map((command) => command.enabled), [false, false]);
});

test("a design interruption before prompt prevents the prompt and closes the Pi process", async t => {
  const { config, run } = await setup(t, "SUPERVISOR");
  const { commands, stop } = mockRpc(t, []);
  const controller = new AbortController();
  const reason = new PiWorkError("GOAL_DESIGN_INTERRUPTED", "User stopped design");
  run.signal = controller.signal;
  run.onSpawn = async () => controller.abort(reason);
  await assert.rejects(new PiAdapter(config).run(run), error => error === reason);
  assert.equal(commands.some(command => command.type === "prompt"), false);
  assert.equal(commands.filter(command => command.type === "abort").length, 1);
  assert.equal(stop.mock.callCount(), 1);
});

test("a design interruption while streaming does not wait for agent_settled or return partial text", async t => {
  const { config, run } = await setup(t, "SUPERVISOR");
  const { commands, stop } = mockRpc(t, []);
  const command = RpcClient.prototype.command;
  const controller = new AbortController();
  const reason = new PiWorkError("GOAL_DESIGN_INTERRUPTED", "User stopped streaming");
  let rpc;
  t.mock.method(RpcClient.prototype, "command", async function (type, fields) {
    const result = await command.call(this, type, fields);
    if (type === "prompt") controller.abort(reason);
    return result;
  });
  run.signal = controller.signal;
  run.onSpawn = async ({ client }) => { rpc = client; };
  await assert.rejects(new PiAdapter(config).run(run), error => error === reason);
  assert.equal(commands.filter(command => command.type === "abort").length, 1);
  assert.equal(stop.mock.callCount(), 1);
  assert.equal(rpc.listenerCount("agent_settled"), 0);
  assert.equal(commands.some(command => command.type === "get_last_assistant_text"), false);
});

test("a design interruption during Pi configuration prevents a later prompt", async t => {
  const { config, run } = await setup(t, "SUPERVISOR");
  const { commands, stop } = mockRpc(t, []);
  const command = RpcClient.prototype.command;
  const controller = new AbortController();
  const reason = new PiWorkError("GOAL_DESIGN_INTERRUPTED", "Stop before prompt");
  t.mock.method(RpcClient.prototype, "command", async function (type, fields) {
    if (type === "get_state") { controller.abort(reason); return new Promise(() => {}); }
    return command.call(this, type, fields);
  });
  run.signal = controller.signal;
  await assert.rejects(new PiAdapter(config).run(run), error => error === reason);
  assert.equal(commands.some(command => command.type === "prompt"), false);
  assert.equal(stop.mock.callCount(), 1);
});
