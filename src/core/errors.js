export class PiWorkError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "PiWorkError";
    this.code = code;
    this.status = options.status ?? statusForCode(code);
    this.retryable = options.retryable ?? false;
    this.details = options.details ?? {};
  }
}

const STATUS_BY_CODE = Object.freeze({
  AUTH_REQUIRED: 401,
  NOT_FOUND: 404,
  VALIDATION_FAILED: 422,
  IDEMPOTENCY_CONFLICT: 409,
  REVISION_CONFLICT: 409,
  GOAL_DESIGN_BUSY: 409,
  GOAL_DESIGN_INTERRUPTED: 409,
  WORKER_INTERRUPTED: 409,
  GOAL_NOT_ABANDONED: 409,
  GOAL_DELETE_BUSY: 409,
  GOAL_DELETE_UNSAFE: 409,
  GOAL_DELETE_FAILED: 500,
  CORE_GOAL_NOT_ACTIVE: 409,
  CORE_GOAL_NOT_READ: 409,
  CORE_GOAL_REVISION_CHANGED: 409,
  AGENT_SLOT_OCCUPIED: 409,
  PROCESS_SLOT_OCCUPIED: 409,
  PROCESS_SLOT_NEEDS_REVIEW: 409,
  HUMAN_ANSWER_REQUIRED: 409,
  HUMAN_DECISION_REQUIRED: 409,
  RECOVERY_REVIEW_REQUIRED: 409,
  APPROVAL_REQUIRED: 403,
  PERMISSION_DENIED: 403,
  BUDGET_EXHAUSTED: 429,
  SANDBOX_UNAVAILABLE: 503,
  HANDOFF_NOT_READY: 409,
  INTERNAL_ERROR: 500,
});

export function statusForCode(code) {
  return STATUS_BY_CODE[code] ?? 500;
}

export function invariant(condition, code, message, options) {
  if (!condition) throw new PiWorkError(code, message, options);
}

export function toErrorResponse(error, requestId) {
  const known = error instanceof PiWorkError;
  return {
    status: known ? error.status : 500,
    body: {
      error: {
        code: known ? error.code : "INTERNAL_ERROR",
        message: known ? error.message : "Internal server error",
        retryable: known ? error.retryable : false,
        details: known ? error.details : {},
      },
      requestId,
    },
  };
}
