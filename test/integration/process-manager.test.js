import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { StateStore } from "../../src/store/state-store.js";
import { ProcessManager } from "../../src/process/process-manager.js";
import { fixture } from "../helpers.js";

async function waitUntil(callback, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await callback(); if (result) return result;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
  }
  throw new Error("condition timed out");
}

test("Managed Process enforces one slot, captures logs, and terminates its PGID", async (t) => {
  const fx = await fixture();
  fx.config.managedProcess.stopGraceSeconds = 1;
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Process", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 50 });
  const sandbox = {
    async spawnManaged(command, options) {
      return spawn(command[0], command.slice(1), { cwd: options.cwd, env: { PATH: "/usr/bin:/bin" }, stdio: ["ignore", options.stdoutFd, options.stderrFd], detached: true });
    },
  };
  const manager = new ProcessManager(fx.config, store, sandbox);
  await manager.initialize();
  t.after(async () => { await manager.close({ stopActive: true }).catch(() => {}); await fx.cleanup(); });
  const permission = { id: "permission_0000000000ABCD", workspace: fx.workspace, readableRoots: [fx.workspace], writableRoots: [], grants: [], network: { mode: "off", domains: [] }, allowManagedProcessStart: true };
  const context = { role: "WORKER", goalId: goal.id, workItemId: null, runId: "run_00000000000000ABCD", permission };
  const first = await manager.start({ argv: ["/bin/sh", "-c", "printf ready; sleep 5"], cwd: fx.workspace, purpose: "hold slot", hardTimeoutSeconds: 10, environment: {} }, context);
  assert.equal(first.state, "RUNNING");
  await assert.rejects(manager.start({ argv: ["/bin/true"], cwd: fx.workspace, purpose: "second", hardTimeoutSeconds: 2, environment: {} }, context), { code: "PROCESS_SLOT_OCCUPIED" });
  await waitUntil(async () => (await manager.log({ processId: first.id })).content.includes("ready"));
  const stopped = await manager.stop("test cleanup", { actor: "SUPERVISOR" });
  assert.equal(stopped.state, "STOPPED");
  assert.equal((await store.processSlot()).occupied, false);
});
