import test from "node:test";
import assert from "node:assert/strict";
import { validateBrief, validateHandoff, validateSupervisorDecision } from "../../src/domain/validation.js";
import { brief, handoff } from "../helpers.js";

test("Brief and Handoff schemas normalize valid protocol objects", () => {
  const validBrief = validateBrief({ ...brief("dir_00000000000000AAAA"), id: "work_00000000000000BBBB", goalStateRevision: 1 });
  assert.equal(validBrief.role, "IMPLEMENTER");
  const validHandoff = validateHandoff({ ...handoff(), id: "handoff_0000000000AAAA", workItemId: validBrief.id });
  assert.equal(validHandoff.findings[0].status, "OBSERVED");
});

test("Supervisor final decisions require structured fields", () => {
  assert.equal(validateSupervisorDecision({ decision: "NO_ACTION" }).decision, "NO_ACTION");
  assert.throws(() => validateSupervisorDecision({ decision: "CREATE_WORK_ITEM" }), { code: "VALIDATION_FAILED" });
});

