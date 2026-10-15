export const GOAL_STATES = Object.freeze([
  "DESIGNING",
  "ACTIVE",
  "WAITING_HUMAN",
  "PAUSED",
  "DORMANT",
  "SATISFIED",
  "ABANDONED",
  "NEEDS_REVIEW",
]);

export const DIRECTION_STATES = Object.freeze(["ACTIVE", "SUCCEEDED", "ABANDONED"]);
export const DIRECTION_RESULTS = Object.freeze(["UNCHANGED", "CONTINUE", "SUCCEEDED", "ATTEMPT_FAILED", "ABANDON"]);
export const WORK_ITEM_STATES = Object.freeze([
  "PROPOSED",
  "READY",
  "REJECTED",
  "RUNNING",
  "HANDOFF_READY",
  "RECOVERING",
  "PAUSED",
  "CANCELED",
  "NEEDS_REVIEW",
  "REVIEWED",
]);
export const WORKER_ROLES = Object.freeze(["RESEARCHER", "IMPLEMENTER", "VERIFIER", "INTEGRATOR", "MAINTAINER"]);
export const HANDOFF_OUTCOMES = Object.freeze([
  "LOCAL_OBJECTIVE_REACHED",
  "EVIDENCE_SUFFICIENT_FOR_REVIEW",
  "APPROACH_EXHAUSTED",
  "BLOCKED_PERMISSION",
  "BLOCKED_HUMAN_INPUT",
  "MANAGED_PROCESS_STARTED",
  "BUDGET_EXHAUSTED",
  "NO_PROGRESS",
  "USER_STEERED",
  "USER_PAUSED",
  "ABORTED",
  "ERROR_RECOVERABLE",
  "ERROR_UNCERTAIN_SIDE_EFFECT",
]);
export const APPROVAL_STATES = Object.freeze(["PENDING", "APPROVED", "DENIED", "EXPIRED", "CANCELLED"]);
export const PROCESS_STATES = Object.freeze(["STARTING", "RUNNING", "STOPPING", "EXITED", "FAILED", "STOPPED", "TIMED_OUT", "NEEDS_REVIEW"]);
export const ACTIVE_PROCESS_STATES = Object.freeze(["STARTING", "RUNNING", "STOPPING", "NEEDS_REVIEW"]);
export const CYCLE_TYPES = Object.freeze(["GOAL_DESIGN", "PLAN", "REVIEW", "RECOVERY_REVIEW"]);
export const CYCLE_STATES = Object.freeze(["PENDING", "RUNNING", "DECIDED", "RECOVERING", "FAILED_REVIEW", "FAILED", "CANCELED"]);
export const JOB_TYPES = Object.freeze(["GOAL_DESIGN", "SUPERVISOR_PLAN", "WORKER_RUN", "SUPERVISOR_REVIEW", "RECOVERY_REVIEW"]);

export const GOAL_TRANSITIONS = Object.freeze({
  DESIGNING: new Set(["ACTIVE", "ABANDONED"]),
  ACTIVE: new Set(["WAITING_HUMAN", "PAUSED", "DORMANT", "SATISFIED", "ABANDONED", "NEEDS_REVIEW"]),
  WAITING_HUMAN: new Set(["ACTIVE", "ABANDONED", "NEEDS_REVIEW"]),
  PAUSED: new Set(["ACTIVE", "ABANDONED", "NEEDS_REVIEW"]),
  DORMANT: new Set(["ACTIVE", "ABANDONED"]),
  SATISFIED: new Set(["ACTIVE", "ABANDONED"]),
  NEEDS_REVIEW: new Set(["ACTIVE", "PAUSED", "ABANDONED"]),
  ABANDONED: new Set(),
});

export const SUPERVISOR_DECISIONS = Object.freeze([
  "CREATE_WORK_ITEM",
  "ASK_HUMAN",
  "DORMANT_GOAL",
  "PROPOSE_SATISFIED",
  "PROPOSE_ABANDON",
  "REQUIRE_MANUAL_REVIEW",
  "NO_ACTION",
]);

export const EVENT_TYPES = Object.freeze([
  "goal.created",
  "goal_design.draft_updated",
  "goal_design.reply_received",
  "goal_design.interrupt_requested",
  "goal_design.interrupted",
  "core_goal.revision_saved",
  "core_goal.activated",
  "core_goal.read_by_supervisor",
  "goal.state_changed",
  "goal_state.updated",
  "direction.created",
  "direction.updated",
  "supervisor.cycle_started",
  "supervisor.decision_committed",
  "supervisor.decision_rejected",
  "work_item.proposed",
  "work_item.started",
  "work_item.handoff_ready",
  "work_item.handoff_committed",
  "worker.cleanup_warning",
  "work_item.reviewed",
  "worker.recovery_required",
  "message.accepted",
  "message.delivered",
  "approval.requested",
  "approval.decided",
  "approval.expired",
  "approval.wait_unlimited",
  "approval.shared",
  "approval.grant_bound",
  "approval.grant_used",
  "permission.snapshot_created",
  "process.start_requested",
  "process.started",
  "process.start_failed",
  "process.stop_requested",
  "process.finished",
  "process.timed_out",
  "process.recovery_required",
  "tool.started",
  "tool.completed",
  "tool.denied",
  "context.object_created",
  "context.opened",
  "browser.egress_blocked",
  "checkpoint.written",
  "budget.exhausted",
  "system.recovered",
]);
