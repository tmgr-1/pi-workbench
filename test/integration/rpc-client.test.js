import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { RpcClient } from "../../src/pi/rpc-client.js";

test("RPC client honors strict JSONL framing, correlates responses, and emits events", async (t) => {
  const client = new RpcClient("mock", []);
  client.child = new EventEmitter();
  client.child.stdin = {
    write(line, callback) {
      const command = JSON.parse(line);
      if (command.type === "hang") { callback?.(); return; }
      if (command.type === "event") client.consume(`${JSON.stringify({ type: "agent_settled", reason: "mock" })}\n`);
      if (command.type === "invalid") client.consume("not-json\n");
      const data = command.type === "event" ? { accepted: true } : command.type === "invalid" ? { recovered: true } : { echoed: command.type };
      const response = `${JSON.stringify({ type: "response", id: command.id, command: command.type, success: true, data })}\n`;
      const middle = Math.floor(response.length / 2);
      client.consume(response.slice(0, middle));
      queueMicrotask(() => client.consume(response.slice(middle)));
      callback?.();
    },
  };
  assert.deepEqual(await client.command("get_state"), { echoed: "get_state" });
  const event = client.waitForEvent("agent_settled", 500);
  assert.deepEqual(await client.command("event"), { accepted: true });
  assert.equal((await event).reason, "mock");
  const protocolError = new Promise((resolvePromise) => client.once("protocol_error", resolvePromise));
  assert.deepEqual(await client.command("invalid"), { recovered: true });
  assert.equal((await protocolError).code, "INTERNAL_ERROR");
  await assert.rejects(client.command("hang", {}, 20), /timed out/);
});

test("graceful RPC exit clears its deadline instead of keeping the Controller alive", async () => {
  const client = new RpcClient("fake", []);
  client.child = new EventEmitter();
  client.child.stdin = { end() { queueMicrotask(() => client.child.emit("exit", 0)); } };
  const pending = new Set();
  const originalSetTimeout = global.setTimeout; const originalClearTimeout = global.clearTimeout;
  global.setTimeout = (...args) => { const timer = originalSetTimeout(...args); pending.add(timer); return timer; };
  global.clearTimeout = (timer) => { pending.delete(timer); originalClearTimeout(timer); };
  try { await client.stop(60000); assert.equal(pending.size, 0); }
  finally { global.setTimeout = originalSetTimeout; global.clearTimeout = originalClearTimeout; for (const timer of pending) originalClearTimeout(timer); }
});

test("canceling a Pi event wait clears its listener and preserves the interruption reason", async () => {
  const client = new RpcClient("fake", []);
  const controller = new AbortController();
  const reason = new Error("stop waiting");
  const wait = client.waitForEvent("agent_settled", 60000, { signal: controller.signal });
  assert.equal(client.listenerCount("agent_settled"), 1);
  controller.abort(reason);
  await assert.rejects(wait, error => error === reason);
  assert.equal(client.listenerCount("agent_settled"), 0);
  await assert.rejects(client.waitForEvent("agent_settled", 60000, { signal: controller.signal }), error => error === reason);
  assert.equal(client.listenerCount("agent_settled"), 0);
});
