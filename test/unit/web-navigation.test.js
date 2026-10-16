import test from "node:test";
import assert from "node:assert/strict";
import { approvalsForGoal, defaultGoalSection, goalHref, goalSectionPaths, goalSections, groupByGoal, parseRoute } from "../../src/web/navigation.js";

test("primary routes and Goal section deep links round-trip without mixing views", () => {
  for (const view of ["goals", "process", "system"]) assert.deepEqual(parseRoute(`#${view}`), { view, goalId: null, section: null });
  assert.deepEqual(parseRoute("#approvals"), { view: "system", goalId: null, section: null }, "old global approval links lead to the system summary");
  assert.deepEqual(goalSections.map(item => item.id), ["core", "approvals", "status", "directions", "work", "logs"]);
  for (const { id } of goalSections) assert.deepEqual(parseRoute(goalHref("goal_A12", id)), { view: "goals", goalId: "goal_A12", section: id });
  assert.deepEqual(parseRoute("#goals/goal_A12"), { view: "goals", goalId: "goal_A12", section: null });
  assert.deepEqual(parseRoute("#goals/goal_A12/unknown"), { view: "goals", goalId: "goal_A12", section: null });
});

test("malformed fragments cannot become API paths or hide all views", () => {
  for (const hash of ["", "#unknown", "#goals/../logs", "#goals/%2Fetc%2Fpasswd", "#goals/goal_A%2Fmessages", "#goals/%E0%A4%A", "#process/goal_A", "#goals/goal_A/logs/extra"]) {
    assert.deepEqual(parseRoute(hash), { view: "goals", goalId: null, section: null }, hash);
  }
});

test("design opens Core Goal; all other states open status without overriding explicit sections", () => {
  assert.equal(defaultGoalSection({ state: "DESIGNING" }), "core");
  for (const state of ["ACTIVE", "WAITING_HUMAN", "PAUSED", "ABANDONED", "SATISFIED"]) assert.equal(defaultGoalSection({ state }), "status");
  assert.equal(parseRoute(goalHref("goal_A", "work")).section, "work");
});

test("section requests are scoped to their panel and Goal", () => {
  const base = "/api/v1/goals/goal_A";
  assert.deepEqual(goalSectionPaths("goal_A", "core"), { revisions: `${base}/core-goal/revisions`, design: `${base}/design` });
  assert.deepEqual(goalSectionPaths("goal_A", "approvals"), { approvals: "/api/v1/approvals?goalId=goal_A" });
  assert.deepEqual(goalSectionPaths("goal_A", "status"), { system: "/api/v1/status", workItems: `${base}/work-items`, messages: `${base}/messages` });
  assert.deepEqual(goalSectionPaths("goal_A", "directions"), { directions: `${base}/directions`, cycles: `${base}/cycles` });
  assert.deepEqual(goalSectionPaths("goal_A", "work"), { workItems: `${base}/work-items`, cycles: `${base}/cycles`, contexts: `${base}/contexts` });
  assert.deepEqual(goalSectionPaths("goal_A", "logs"), { processes: "/api/v1/process/jobs" });
});

test("a Goal approval panel rejects foreign and orphan records even in a mixed API response", () => {
  const records = [{ id: "a", goalId: "goal_A", status: "APPROVED" }, { id: "b", goalId: "goal_B", status: "PENDING" }, { id: "c", goalId: "goal_A", status: "PENDING" }, { id: "orphan", status: "PENDING" }];
  const before = structuredClone(records);
  assert.deepEqual(approvalsForGoal(records, "goal_A").map(item => item.id), ["c", "a"]);
  assert.deepEqual(approvalsForGoal(records, "goal_B").map(item => item.id), ["b"]);
  assert.deepEqual(approvalsForGoal(records, "goal_unknown"), []);
  assert.deepEqual(approvalsForGoal(records, null), []);
  assert.deepEqual(records, before);
});

test("approval/process grouping uses Goal IDs, retains history and handles missing Goal metadata", () => {
  const goals = [{ id: "goal_A", title: "same title" }, { id: "goal_B", title: "same title" }];
  const records = [{ id: "approval_1", goalId: "goal_B" }, { id: "approval_2", goalId: "goal_A" }, { id: "approval_3", goalId: "goal_B" }, { id: "approval_4", goalId: "goal_old" }, { id: "approval_5" }];
  const before = structuredClone(records);
  const groups = groupByGoal(records, goals);
  assert.deepEqual(groups.map(group => [group.goalId, group.items.map(item => item.id)]), [["goal_B", ["approval_1", "approval_3"]], ["goal_A", ["approval_2"]], ["goal_old", ["approval_4"]], [null, ["approval_5"]]]);
  assert.equal(groups[0].goal, goals[1]);
  assert.equal(groups[2].goal, null);
  assert.deepEqual(records, before, "grouping never mutates API records");
  assert.deepEqual(groupByGoal([], goals), []);
});
