import { isAbsolute } from "node:path";
import { isIP } from "node:net";
import { PiWorkError, invariant } from "../core/errors.js";
import { gitBranch, gitReference, gitCommit } from "../permissions/git-policy.js";
import {
  DIRECTION_RESULTS,
  HANDOFF_OUTCOMES,
  SUPERVISOR_DECISIONS,
  WORKER_ROLES,
} from "./constants.js";

export function object(value, name = "value") {
  invariant(value !== null && typeof value === "object" && !Array.isArray(value), "VALIDATION_FAILED", `${name} must be an object`);
  return value;
}

export function string(value, name, options = {}) {
  invariant(typeof value === "string", "VALIDATION_FAILED", `${name} must be a string`);
  const normalized = options.trim === false ? value : value.trim();
  invariant(options.empty || normalized.length > 0, "VALIDATION_FAILED", `${name} must not be empty`);
  if (options.max !== undefined) invariant(normalized.length <= options.max, "VALIDATION_FAILED", `${name} is too long`);
  return normalized;
}

export function optionalString(value, name, options = {}) {
  return value === undefined || value === null ? null : string(value, name, options);
}

export function enumeration(value, allowed, name) {
  invariant(allowed.includes(value), "VALIDATION_FAILED", `${name} must be one of: ${allowed.join(", ")}`);
  return value;
}

export function stringArray(value, name, options = {}) {
  invariant(Array.isArray(value), "VALIDATION_FAILED", `${name} must be an array`);
  if (options.nonEmpty) invariant(value.length > 0, "VALIDATION_FAILED", `${name} must not be empty`);
  return value.map((item, index) => string(item, `${name}[${index}]`, { empty: options.allowEmpty }));
}

export function integer(value, name, options = {}) {
  invariant(Number.isInteger(value), "VALIDATION_FAILED", `${name} must be an integer`);
  if (options.min !== undefined) invariant(value >= options.min, "VALIDATION_FAILED", `${name} must be >= ${options.min}`);
  if (options.max !== undefined) invariant(value <= options.max, "VALIDATION_FAILED", `${name} must be <= ${options.max}`);
  return value;
}

export function validateCreateGoal(input) {
  object(input, "request");
  rejectUnknownKeys(input, ["title", "initialPrompt", "background", "workspacePath", "workspaceSubpath", "priority"]);
  const workspacePath = optionalString(input.workspacePath, "workspacePath", { max: 4096 });
  const workspaceSubpath = optionalString(input.workspaceSubpath, "workspaceSubpath", { max: 4096 });
  invariant((workspacePath === null) !== (workspaceSubpath === null), "VALIDATION_FAILED", "Exactly one of workspacePath or workspaceSubpath is required");
  if (workspaceSubpath !== null) {
    invariant(!isAbsolute(workspaceSubpath), "VALIDATION_FAILED", "workspaceSubpath must be relative");
    invariant(!workspaceSubpath.includes("\\"), "VALIDATION_FAILED", "workspaceSubpath must use '/' as its separator");
    invariant(!/[\0-\x1f\x7f]/.test(workspaceSubpath), "VALIDATION_FAILED", "workspaceSubpath cannot contain control characters");
    const segments = workspaceSubpath.split("/");
    invariant(segments.every((segment) => segment !== "" && segment !== "." && segment !== ".."), "VALIDATION_FAILED", "workspaceSubpath must name child directories without '.', '..', or empty segments");
  }
  return {
    title: string(input.title, "title", { max: 200 }),
    initialPrompt: string(input.initialPrompt, "initialPrompt"),
    background: optionalString(input.background, "background", { empty: true }) ?? "",
    workspacePath,
    workspaceSubpath,
    priority: input.priority === undefined ? 50 : integer(input.priority, "priority", { min: 0, max: 100 }),
  };
}

export function validateCoreGoalRevision(input) {
  object(input, "request");
  rejectUnknownKeys(input, ["markdown", "source"]);
  return {
    markdown: string(input.markdown, "markdown", { trim: false }),
    source: enumeration(input.source, ["USER_CREATED", "USER_EDITED", "USER_ACCEPTED_SUPERVISOR_CANDIDATE"], "source"),
  };
}

export function validateBrief(input) {
  object(input, "brief");
  rejectUnknownKeys(input, ["schemaVersion", "id", "role", "purpose", "directionId", "scope", "exclusions", "localExitCriteria", "returnContract", "contextRefs", "requestedCapabilities", "allowManagedProcessStart", "processStartConstraints", "budgetHint", "goalStateRevision"], "brief");
  invariant(input.schemaVersion === 3, "VALIDATION_FAILED", "brief.schemaVersion must be 3");
  const budgetHintInput = object(input.budgetHint ?? {}, "brief.budgetHint");
  rejectUnknownKeys(budgetHintInput, ["tokenLimit", "timeLimitSeconds", "maxTurns", "maxToolCalls"], "brief.budgetHint");
  const budgetHint = Object.fromEntries(Object.entries(budgetHintInput).map(([name, value]) => [name, integer(value, `brief.budgetHint.${name}`, { min: 1 })]));
  const brief = {
    schemaVersion: 3,
    id: string(input.id, "brief.id"),
    role: enumeration(input.role, WORKER_ROLES, "brief.role"),
    purpose: string(input.purpose, "brief.purpose"),
    directionId: string(input.directionId, "brief.directionId"),
    scope: stringArray(input.scope, "brief.scope", { nonEmpty: true }),
    exclusions: stringArray(input.exclusions ?? [], "brief.exclusions"),
    localExitCriteria: stringArray(input.localExitCriteria, "brief.localExitCriteria", { nonEmpty: true }),
    returnContract: stringArray(input.returnContract, "brief.returnContract", { nonEmpty: true }),
    contextRefs: stringArray(input.contextRefs ?? [], "brief.contextRefs"),
    requestedCapabilities: stringArray(input.requestedCapabilities ?? [], "brief.requestedCapabilities"),
    allowManagedProcessStart: input.allowManagedProcessStart === true,
    processStartConstraints: input.processStartConstraints === undefined || input.processStartConstraints === null ? null : validateProcessStartConstraints(input.processStartConstraints),
    budgetHint,
    goalStateRevision: integer(input.goalStateRevision, "brief.goalStateRevision", { min: 1 }),
  };
  return brief;
}

export function validateProcessStartConstraints(input) {
  object(input, "brief.processStartConstraints");
  rejectUnknownKeys(input, ["maxHardTimeoutSeconds", "allowedExecutables", "networkMode"], "brief.processStartConstraints");
  const result = {
    maxHardTimeoutSeconds: input.maxHardTimeoutSeconds === undefined ? null : integer(input.maxHardTimeoutSeconds, "brief.processStartConstraints.maxHardTimeoutSeconds", { min: 1 }),
    allowedExecutables: input.allowedExecutables === undefined ? [] : stringArray(input.allowedExecutables, "brief.processStartConstraints.allowedExecutables", { nonEmpty: true }),
    networkMode: input.networkMode === undefined ? "none" : enumeration(input.networkMode, ["none", "approved-domains"], "brief.processStartConstraints.networkMode"),
  };
  for (const executable of result.allowedExecutables) invariant(!/[\0\r\n]/.test(executable), "VALIDATION_FAILED", "Managed Process executable constraints cannot contain control characters");
  return result;
}

export function validateHandoff(input) {
  object(input, "handoff");
  rejectUnknownKeys(input, ["id", "workItemId", "outcome", "progressSummary", "findings", "evidenceRefs", "failedAttempts", "blockers", "uncertainties", "pendingApprovalIds", "managedProcessId", "artifactRefs", "workspaceBefore", "workspaceAfter", "sideEffects", "resourcesToClean", "resourceUsage"], "handoff");
  const finding = (value, index) => {
    object(value, `handoff.findings[${index}]`);
    rejectUnknownKeys(value, ["claim", "status", "confidence", "evidenceRefs"], `handoff.findings[${index}]`);
    return {
      claim: string(value.claim, `handoff.findings[${index}].claim`),
      status: enumeration(value.status, ["OBSERVED", "INFERRED", "UNVERIFIED", "REFUTED"], `handoff.findings[${index}].status`),
      confidence: enumeration(value.confidence, ["LOW", "MEDIUM", "HIGH"], `handoff.findings[${index}].confidence`),
      evidenceRefs: stringArray(value.evidenceRefs ?? [], `handoff.findings[${index}].evidenceRefs`),
    };
  };
  return {
    id: string(input.id, "handoff.id"),
    workItemId: string(input.workItemId, "handoff.workItemId"),
    outcome: enumeration(input.outcome, HANDOFF_OUTCOMES, "handoff.outcome"),
    progressSummary: string(input.progressSummary, "handoff.progressSummary"),
    findings: (input.findings ?? []).map(finding),
    evidenceRefs: stringArray(input.evidenceRefs ?? [], "handoff.evidenceRefs"),
    failedAttempts: stringArray(input.failedAttempts ?? [], "handoff.failedAttempts"),
    blockers: stringArray(input.blockers ?? [], "handoff.blockers"),
    uncertainties: stringArray(input.uncertainties ?? [], "handoff.uncertainties"),
    pendingApprovalIds: stringArray(input.pendingApprovalIds ?? [], "handoff.pendingApprovalIds"),
    managedProcessId: optionalString(input.managedProcessId, "handoff.managedProcessId"),
    artifactRefs: stringArray(input.artifactRefs ?? [], "handoff.artifactRefs"),
    workspaceBefore: input.workspaceBefore ?? {},
    workspaceAfter: input.workspaceAfter ?? {},
    sideEffects: stringArray(input.sideEffects ?? [], "handoff.sideEffects"),
    resourcesToClean: stringArray(input.resourcesToClean ?? [], "handoff.resourcesToClean"),
    resourceUsage: object(input.resourceUsage ?? {}, "handoff.resourceUsage"),
  };
}

export function validateSupervisorDecision(input) {
  object(input, "decision");
  rejectUnknownKeys(input, ["directionUpdate", "goalStateMarkdown", "decision", "workItemProposal", "humanRequest"], "decision");
  const value = {
    directionUpdate: input.directionUpdate ?? null,
    goalStateMarkdown: input.goalStateMarkdown ?? null,
    decision: enumeration(input.decision, SUPERVISOR_DECISIONS, "decision.decision"),
    workItemProposal: input.workItemProposal ?? null,
    humanRequest: input.humanRequest ?? null,
  };
  if (value.directionUpdate) {
    object(value.directionUpdate, "decision.directionUpdate");
    rejectUnknownKeys(value.directionUpdate, ["directionId", "result"], "decision.directionUpdate");
    value.directionUpdate = {
      directionId: string(value.directionUpdate.directionId, "decision.directionUpdate.directionId"),
      result: enumeration(value.directionUpdate.result, DIRECTION_RESULTS, "decision.directionUpdate.result"),
    };
  }
  if (value.goalStateMarkdown !== null) value.goalStateMarkdown = string(value.goalStateMarkdown, "decision.goalStateMarkdown", { trim: false });
  if (value.decision === "CREATE_WORK_ITEM") object(value.workItemProposal, "decision.workItemProposal");
  if (value.humanRequest !== null) value.humanRequest = string(value.humanRequest, "decision.humanRequest");
  return value;
}

export function validateProcessSpec(input, maximumTimeout) {
  object(input, "process spec");
  rejectUnknownKeys(input, ["goalId", "argv", "cwd", "purpose", "hardTimeoutSeconds", "environment"], "process spec");
  invariant(Array.isArray(input.argv) && input.argv.length > 0, "VALIDATION_FAILED", "process argv must be a non-empty array");
  const argv = input.argv.map((argument, index) => string(argument, `argv[${index}]`, { trim: false }));
  const cwd = string(input.cwd, "cwd");
  invariant(isAbsolute(cwd), "VALIDATION_FAILED", "process cwd must be absolute");
  return {
    argv,
    cwd,
    purpose: string(input.purpose, "purpose", { max: 500 }),
    hardTimeoutSeconds: integer(input.hardTimeoutSeconds, "hardTimeoutSeconds", { min: 1, max: maximumTimeout }),
    environment: Object.fromEntries(Object.entries(object(input.environment ?? {}, "environment")).map(([name, value]) => {
      invariant(/^[A-Za-z_][A-Za-z0-9_]*$/.test(name), "VALIDATION_FAILED", `Invalid environment variable name: ${name}`);
      return [name, string(value, `environment.${name}`, { trim: false, empty: true, max: 8192 })];
    })),
  };
}

export function validateApprovalRequest(input) {
  object(input, "approval");
  rejectUnknownKeys(input, ["goalId", "workItemId", "runId", "type", "reason", "requestedScope", "risk", "proposedAction"], "approval");
  const type = enumeration(input.type, ["filesystem.read", "filesystem.write", "network", "network.access", "web.send", "web.download", "git.transfer", "git.push", "credential", "process.start"], "approval.type");
  const requestedScope = object(input.requestedScope, "approval.requestedScope");
  const value = {
    type,
    reason: string(input.reason, "approval.reason", { max: 2000 }),
    requestedScope: structuredClone(requestedScope),
    risk: enumeration(input.risk ?? "medium", ["low", "medium", "high"], "approval.risk"),
    proposedAction: optionalString(input.proposedAction, "approval.proposedAction", { empty: true, max: 2000 }) ?? "",
  };
  if (type.startsWith("filesystem.")) {
    const access = type.slice("filesystem.".length);
    invariant(isAbsolute(string(requestedScope.path, "approval.requestedScope.path")), "VALIDATION_FAILED", "Filesystem Approval paths must be absolute");
    invariant(requestedScope.access === access, "VALIDATION_FAILED", "Filesystem Approval access must match its type");
    invariant(requestedScope.recursive === true || requestedScope.recursive === false, "VALIDATION_FAILED", "Filesystem Approval recursive must be explicit");
    value.requestedScope = { path: requestedScope.path, access, recursive: requestedScope.recursive };
  } else if (type === "network") {
    const domain = string(requestedScope.domain, "approval.requestedScope.domain", { max: 253 }).toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    invariant(!domain.includes("://") && !/[/*@\s]/.test(domain) && (isIP(domain) > 0 || /^[a-z0-9.-]+$/.test(domain)), "VALIDATION_FAILED", "Network Approval must name one exact hostname or IP address without wildcards");
    const protocol = requestedScope.protocol === undefined ? undefined : enumeration(requestedScope.protocol, ["http:", "https:"], "approval.requestedScope.protocol");
    const action = enumeration(requestedScope.action, ["fetch", "navigate"], "approval.requestedScope.action");
    value.requestedScope = { domain, ...(protocol ? { protocol } : {}), action };
  } else if (["network.access", "web.send", "web.download", "git.transfer", "git.push"].includes(type)) {
    const keys = type === "network.access" ? ["origin", "addresses"] : type === "web.send" ? ["origin", "urlSha256", "method", "requestSha256", "reasons"] : type === "web.download" ? ["origin", "urlSha256", "destination"] : ["repository", "operation", "directory", "branch", "commit"];
    rejectUnknownKeys(requestedScope, keys, "approval.requestedScope");
    for (const key of keys) invariant(Object.hasOwn(requestedScope, key), "VALIDATION_FAILED", `Approval scope requires ${key}`);
    if (type.startsWith("git.")) {
      let repository;
      try { repository = new URL(string(requestedScope.repository, "repository")); } catch { throw new PiWorkError("VALIDATION_FAILED", "Git Approval requires a valid repository URL"); }
      invariant(["http:", "https:"].includes(repository.protocol) && !repository.username && !repository.password && !repository.search && !repository.hash, "VALIDATION_FAILED", "Git Approval requires a credential-free HTTP(S) repository URL");
      enumeration(requestedScope.operation, type === "git.push" ? ["push"] : ["clone", "fetch", "pull"], "operation");
      invariant(isAbsolute(string(requestedScope.directory, "directory")), "VALIDATION_FAILED", "Git Approval directory must be absolute");
      if (type === "git.push") gitBranch(requestedScope.branch);
      else gitReference(requestedScope.branch, requestedScope.operation);
      gitCommit(requestedScope.commit);
      invariant(type !== "git.push" || requestedScope.commit !== null, "VALIDATION_FAILED", "Git push Approval must bind a commit");
    } else {
      let origin;
      try { origin = new URL(string(requestedScope.origin, "origin")); } catch { throw new PiWorkError("VALIDATION_FAILED", "Network Approval requires a valid origin URL"); }
      invariant(["http:", "https:"].includes(origin.protocol) && origin.origin === requestedScope.origin, "VALIDATION_FAILED", "Approval requires an exact HTTP(S) origin including its port");
      if (type === "network.access") {
        invariant(Array.isArray(requestedScope.addresses) && requestedScope.addresses.length > 0 && requestedScope.addresses.every(address => isIP(address)), "VALIDATION_FAILED", "Network Approval must bind resolved IP addresses");
        value.requestedScope.addresses = [...new Set(requestedScope.addresses)].sort();
      } else {
        invariant(/^[a-f0-9]{64}$/.test(requestedScope.urlSha256), "VALIDATION_FAILED", "Approval must bind a URL hash");
        if (type === "web.send") {
          enumeration(requestedScope.method, ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"], "method");
          invariant(/^[a-f0-9]{64}$/.test(requestedScope.requestSha256), "VALIDATION_FAILED", "Approval must bind a request hash");
          stringArray(requestedScope.reasons, "reasons", { nonEmpty: true });
          value.requestedScope.reasons = [...new Set(requestedScope.reasons)].sort();
        } else invariant(isAbsolute(string(requestedScope.destination, "destination")), "VALIDATION_FAILED", "Download Approval must bind an absolute destination");
      }
    }
  } else if (type === "credential") {
    const valueSha256 = requestedScope.valueSha256 === undefined ? undefined : string(requestedScope.valueSha256, "approval.requestedScope.valueSha256");
    if (valueSha256 !== undefined) invariant(/^[0-9a-f]{64}$/.test(valueSha256), "VALIDATION_FAILED", "Credential Approval valueSha256 must be SHA-256");
    value.requestedScope = {
      action: string(requestedScope.action, "approval.requestedScope.action", { max: 100 }),
      selector: optionalString(requestedScope.selector, "approval.requestedScope.selector", { empty: true, max: 1000 }),
      url: optionalString(requestedScope.url, "approval.requestedScope.url", { empty: true, max: 4000 }),
      ...(valueSha256 === undefined ? {} : { valueSha256, valueLength: integer(requestedScope.valueLength, "approval.requestedScope.valueLength", { min: 0, max: 1_000_000 }) }),
    };
  } else {
    invariant(Object.keys(requestedScope).length > 0, "VALIDATION_FAILED", "Process Approval scope must be explicit");
  }
  return value;
}

export function rejectUnknownKeys(input, allowed, name = "request") {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new PiWorkError("VALIDATION_FAILED", `${name} contains unknown field '${key}'`);
  }
}
