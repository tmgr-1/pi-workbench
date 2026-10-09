import test from "node:test";
import assert from "node:assert/strict";
import { canDeleteGoal, deleteGoalFromUi } from "../../src/web/goal-deletion.js";
import { t, setLocale } from "../../src/web/i18n.js";
import { GOAL_STATES } from "../../src/domain/constants.js";

test("UI only exposes deletion for ABANDONED and cancellation never sends a request", async () => {
  for (const state of GOAL_STATES) assert.equal(canDeleteGoal({ state }), state === "ABANDONED");
  const dependencies = { t, confirm: () => false, request: () => assert.fail("must not request"), setBusy: () => assert.fail("must not start") };
  assert.equal(await deleteGoalFromUi({ state: "ACTIVE" }, dependencies), false);
  assert.equal(await deleteGoalFromUi({ state: "ABANDONED" }, dependencies), false);
});

test("one confirmation explains scope and sends a revision-checked exact DELETE; failures do not clear the UI", async () => {
  setLocale("zh-CN");
  const goal = { id: "goal_00000000000000UI01", title: "Old project", state: "ABANDONED", workspacePath: "/tmp/example", revision: 7 };
  let deleted = false;
  const busy = [];
  const dependencies = {
    t, confirm: message => { assert.match(message, /整个项目目录/); assert.match(message, /\/tmp\/example/); assert.match(message, /项目外文件、其他目标和系统配置不会删除/); return true; },
    request: async (path, options) => {
      assert.equal(path, `/api/v1/goals/${goal.id}`);
      assert.deepEqual(options, { method: "DELETE", body: { confirmGoalId: goal.id }, headers: { "if-match": '"7"' } });
      return { deleted: true };
    },
    setBusy: value => busy.push(value), onDeleted: () => { deleted = true; }, onError: error => { throw error; },
  };
  assert.equal(await deleteGoalFromUi(goal, dependencies), true);
  assert.equal(deleted, true);
  assert.deepEqual(busy, [true, false]);
  deleted = false;
  const blocked = new Error("ownership uncertain");
  assert.equal(await deleteGoalFromUi(goal, { ...dependencies, request: async () => { throw blocked; }, onError: error => assert.equal(error, blocked) }), false);
  assert.equal(deleted, false);
});
