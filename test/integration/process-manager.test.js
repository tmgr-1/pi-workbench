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
  const permission = { id: "permission_0000000000ABCD", workspace: fx.workspace, readableRoots: [fx.workspace], writableRoots: [], grants: [], network: { mode: "off", domains: [] }, allowManagedProcessStart: true, managedProcessConstraints: { maxHardTimeoutSeconds: 10, allowedExecutables: ["/bin/sh", "/bin/true"], networkMode: "none" } };
  const context = { role: "WORKER", goalId: goal.id, workItemId: null, runId: "run_00000000000000ABCD", permission };
  const first = await manager.start({ argv: ["/bin/sh", "-c", "printf ready; sleep 5"], cwd: fx.workspace, purpose: "hold slot", hardTimeoutSeconds: 10, environment: {} }, context);
  assert.equal(first.state, "RUNNING");
  const runningSlot = await store.processSlot();
  await assert.rejects(manager.stop("stale UI request", { actor: "USER", expectedRevision: runningSlot.revision - 1 }), { code: "REVISION_CONFLICT" });
  await assert.rejects(manager.start({ argv: ["/bin/true"], cwd: fx.workspace, purpose: "second", hardTimeoutSeconds: 2, environment: {} }, context), { code: "PROCESS_SLOT_OCCUPIED" });
  assert.equal((await manager.list()).items[0].id, first.id);
  await waitUntil(async () => (await manager.log({ processId: first.id })).content.includes("ready"));
  const stopped = await manager.stop("test cleanup", { actor: "SUPERVISOR", goalId: goal.id, expectedRevision: runningSlot.revision });
  assert.equal(stopped.state, "STOPPED");
  assert.equal((await store.processSlot()).occupied, false);
});

test("Managed Process freezes Brief command, timeout, and environment constraints", async (t) => {
  const fx = await fixture();
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Constraints", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 50 });
  const manager = new ProcessManager(fx.config, store, { async spawnManaged() { throw new Error("must not spawn"); } });
  t.after(() => fx.cleanup());
  const permission = { id: "permission_0000000000ABCD", workspace: fx.workspace, readableRoots: [fx.workspace], writableRoots: [], grants: [], network: { mode: "off", domains: [] }, allowManagedProcessStart: true, managedProcessConstraints: { maxHardTimeoutSeconds: 5, allowedExecutables: ["/bin/true"], networkMode: "none" } };
  const context = { role: "WORKER", goalId: goal.id, workItemId: null, runId: "run_00000000000000ABCD", permission };
  await assert.rejects(manager.start({ argv: ["/bin/sh"], cwd: fx.workspace, purpose: "wrong executable", hardTimeoutSeconds: 1, environment: {} }, context), { code: "PERMISSION_DENIED" });
  await assert.rejects(manager.start({ argv: ["/bin/true"], cwd: fx.workspace, purpose: "too long", hardTimeoutSeconds: 6, environment: {} }, context), { code: "PERMISSION_DENIED" });
  await assert.rejects(manager.start({ argv: ["/bin/true"], cwd: fx.workspace, purpose: "bad environment", hardTimeoutSeconds: 1, environment: { LD_PRELOAD: "x" } }, context), { code: "PERMISSION_DENIED" });
});

test("a recovered Managed Process is monitored and releases the slot after exit", async (t) => {
  const fx = await fixture();
  fx.config.managedProcess.heartbeatIntervalMs = 20;
  const store = await new StateStore(fx.config).initialize();
  const goal = await store.createGoal({ title: "Recovery", initialPrompt: "test", background: "", workspacePath: fx.workspace, priority: 50 });
  const sandbox = {
    async spawnManaged(command, options) {
      return spawn(command[0], command.slice(1), { cwd: options.cwd, env: { PATH: "/usr/bin:/bin" }, stdio: ["ignore", options.stdoutFd, options.stderrFd], detached: true });
    },
  };
  const firstManager = new ProcessManager(fx.config, store, sandbox);
  const permission = { id: "permission_0000000000ABCD", workspace: fx.workspace, readableRoots: [fx.workspace], writableRoots: [], grants: [], network: { mode: "off", domains: [] }, allowManagedProcessStart: true, managedProcessConstraints: { maxHardTimeoutSeconds: 5, allowedExecutables: ["/bin/sh"], networkMode: "none" } };
  const context = { role: "WORKER", goalId: goal.id, workItemId: null, runId: "run_00000000000000ABCD", permission };
  const job = await firstManager.start({ argv: ["/bin/sh", "-c", "sleep 0.4"], cwd: fx.workspace, purpose: "survive controller", hardTimeoutSeconds: 5, environment: {} }, context);
  const child = firstManager.children.get(job.id);
  child.removeAllListeners("exit");
  firstManager.cleanupTracking(job.id);

  const recoveredManager = new ProcessManager(fx.config, store, sandbox);
  assert.deepEqual(await recoveredManager.initialize(), { occupied: true, recovered: true, processId: job.id });
  t.after(async () => { await recoveredManager.close({ stopActive: true }).catch(() => {}); await fx.cleanup(); });
  await waitUntil(async () => !(await store.processSlot()).occupied);
  const final = await store.readProcess(job.id);
  assert.equal(final.state, "FAILED");
  assert.match(final.reason, /without an observable exit status/);
});
