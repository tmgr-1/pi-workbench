import test from "node:test";
import assert from "node:assert/strict";
import { goalDesignControls } from "../../src/web/goal-design-controls.js";

test("Goal Design send stays disabled through queue, generation, stopping and in-flight HTTP requests", () => {
  for (const status of ["QUEUED", "RUNNING", "STOPPING"]) {
    const controls = goalDesignControls({ status, activeJobId: "run_current" });
    assert.equal(controls.sendDisabled, true, status);
    assert.equal(controls.completeDisabled, true, status);
    assert.equal(controls.retryDisabled, true, status);
    assert.equal(controls.interruptDisabled, status === "STOPPING", status);
  }
  for (const status of ["READY", "FAILED", "INTERRUPTED"]) {
    const controls = goalDesignControls({ status, activeJobId: null });
    assert.equal(controls.sendDisabled, false, status);
    assert.equal(controls.completeDisabled, false, status);
    assert.equal(controls.interruptDisabled, true, status);
    for (const pendingAction of ["send", "interrupt", "retry", "complete"]) {
      const pending = goalDesignControls({ status, activeJobId: "run_current" }, { pendingAction });
      assert.ok(pending.sendDisabled && pending.interruptDisabled && pending.completeDisabled && pending.retryDisabled);
    }
  }
  assert.equal(goalDesignControls({ status: "READY", workspaceConflict: {} }).completeDisabled, true);
  assert.equal(goalDesignControls({ status: "RUNNING", activeJobId: null }).interruptDisabled, true);
});
