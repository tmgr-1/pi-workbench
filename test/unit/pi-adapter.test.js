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
