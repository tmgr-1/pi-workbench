import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  realpath,
  stat,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ids } from "../core/ids.js";
import {
  DirectoryLock,
  appendJsonLine,
  atomicJson,
  atomicWrite,
  ensureDir,
  fileExists,
  readJson,
  repairJsonLines,
  sha256,
} from "../core/fs.js";
import { PiWorkError, invariant } from "../core/errors.js";
import { claimOwnedDirectory } from "../core/owned-directory.js";
import { initialCoreGoal } from "../domain/goal-design.js";
import { approvalFingerprint } from "../permissions/approval-grants.js";
import { coalescePendingReviews, jobReasons } from "../scheduler/review-notifications.js";
import {
  ACTIVE_PROCESS_STATES,
  APPROVAL_STATES,
  CYCLE_TYPES,
  DIRECTION_STATES,
  GOAL_STATES,
  GOAL_TRANSITIONS,
  HANDOFF_OUTCOMES,
  JOB_TYPES,
  WORK_ITEM_STATES,
} from "../domain/constants.js";
import {
  enumeration,
  integer,
  object,
  optionalString,
  rejectUnknownKeys,
  string,
  validateBrief,
  validateCoreGoalRevision,
  validateCreateGoal,
  validateHandoff,
  validateApprovalRequest,
} from "../domain/validation.js";

const ID_PATTERN = /^[a-z]+_[0-9A-Z]{10,64}$/;
const SYSTEM_VERSION = "0.3.1";
const execFileAsync = promisify(execFile);

function now() {
  return new Date().toISOString();
}

function assertId(value, name = "id") {
  invariant(typeof value === "string" && ID_PATTERN.test(value), "VALIDATION_FAILED", `${name} is invalid`);
  return value;
}

function isInside(root, candidate) {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

async function createWorkspaceSubpath(workspaceRoot, workspaceSubpath) {
  let current = workspaceRoot;
  for (const segment of workspaceSubpath.split("/")) {
    const candidate = join(current, segment);
    try {
      await mkdir(candidate, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") {
        throw new PiWorkError("VALIDATION_FAILED", "workspaceSubpath could not be created", { cause: error, details: { workspaceSubpath } });
      }
    }
    const canonical = await realpath(candidate).catch((error) => {
      throw new PiWorkError("VALIDATION_FAILED", "workspaceSubpath could not be resolved", { cause: error, details: { workspaceSubpath } });
    });
    invariant(isInside(workspaceRoot, canonical), "PERMISSION_DENIED", "Goal workspace must be inside the configured workspace root", { details: { workspaceRoot } });
    const candidateStat = await stat(canonical);
    invariant(candidateStat.isDirectory(), "VALIDATION_FAILED", "workspaceSubpath must identify directories", { details: { workspaceSubpath } });
    current = canonical;
  }
  return current;
}

async function listDirectories(path) {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function listJson(path) {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => entry.name).sort();
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function publicGoal(goal) {
  return {
    id: goal.id,
    title: goal.title,
    state: goal.state,
    activeCoreGoalRevision: goal.coreGoal.activeRevision,
    activeDirectionId: goal.currentDirectionId,
    activeWorkItemId: goal.currentWorkItemId,
    pendingApprovalCount: goal.pendingApprovalCount ?? 0,
    revision: goal.revision,
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
    initialPrompt: goal.initialPrompt,
    background: goal.background,
    workspacePath: goal.workspace,
    supervisorSessionId: goal.supervisorSessionId,
    latestGoalStateRevision: goal.goalStateRevision || null,
    priority: goal.priority,
    stopReason: goal.stopReason ?? null,
    cleanupPending: goal.cleanupPending ?? false,
  };
}

function renderDirection(direction) {
  return `# Direction\n\n## 要做什么\n\n${direction.intent}\n\n## 预计代码修改\n\n${direction.expectedCodeChanges ?? "无"}\n`;
}

function renderBrief(brief) {
  const bullets = (values) => values.length ? values.map((value) => `- ${value}`).join("\n") : "- 无";
  return `# Work Item Brief\n\n> Work Item: \`${brief.id}\`  \n> Direction: \`${brief.directionId}\`  \n> Role: \`${brief.role}\`  \n> Goal State Revision: \`${brief.goalStateRevision}\`\n\n## Purpose\n\n${brief.purpose}\n\n## In scope\n\n${bullets(brief.scope)}\n\n## Exclusions\n\n${bullets(brief.exclusions)}\n\n## Context refs\n\n${bullets(brief.contextRefs)}\n\n## Available capabilities\n\n${bullets(brief.requestedCapabilities)}\n\n## Local exit criteria\n\n${bullets(brief.localExitCriteria)}\n\n## Return contract\n\n${bullets(brief.returnContract)}\n\n## Managed Process\n\nallowManagedProcessStart=${brief.allowManagedProcessStart}\n`;
}

function renderHandoff(handoff) {
  const bullets = (values, format = (value) => String(value)) => values.length ? values.map((value) => `- ${format(value)}`).join("\n") : "无。";
  return `# Worker Handoff\n\n> Handoff: \`${handoff.id}\`  \n> Work Item: \`${handoff.workItemId}\`  \n> Outcome: \`${handoff.outcome}\`\n\n## Progress summary\n\n${handoff.progressSummary}\n\n## Findings\n\n${bullets(handoff.findings, (finding) => `**${finding.status} / ${finding.confidence}** — ${finding.claim}${finding.evidenceRefs.length ? ` (${finding.evidenceRefs.join(", ")})` : ""}`)}\n\n## Failed attempts\n\n${bullets(handoff.failedAttempts)}\n\n## Blockers\n\n${bullets(handoff.blockers)}\n\n## Pending approvals\n\n${bullets(handoff.pendingApprovalIds)}\n\n## Artifacts\n\n${bullets(handoff.artifactRefs)}\n\n## Side effects\n\n${bullets(handoff.sideEffects)}\n`;
}

export class StateStore extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.dataDir = config.paths.dataDir;
    this.stateDir = config.paths.stateDir;
    this.paths = {
      system: join(this.dataDir, "system.json"),
      events: join(this.dataDir, "events.jsonl"),
      goals: join(this.dataDir, "goals"),
      scheduler: join(this.dataDir, "scheduler"),
      queue: join(this.dataDir, "scheduler", "queue.json"),
      activeRun: join(this.dataDir, "scheduler", "active-run.json"),
      process: join(this.dataDir, "process"),
      processActive: join(this.dataDir, "process", "active.json"),
      indexes: join(this.dataDir, "indexes"),
      locks: join(this.stateDir, "locks"),
      logs: join(this.stateDir, "logs"),
      deletions: join(this.stateDir, "goal-deletions"),
    };
  }

  async initialize() {
    for (const [kind, path] of [["data", this.dataDir], ["state", this.stateDir], ["cache", this.config.paths.cacheDir]]) {
      await claimOwnedDirectory(path, kind);
    }
    for (const path of [this.config.paths.workspaceRoot, this.paths.goals, this.paths.scheduler, this.paths.process, join(this.paths.process, "jobs"), this.paths.indexes, this.paths.locks, this.paths.logs, dirname(this.config.service.tokenFile)]) {
      await ensureDir(path);
    }
    if (!(await fileExists(this.paths.system))) {
      await atomicJson(this.paths.system, {
        schemaVersion: 3,
        version: SYSTEM_VERSION,
        revision: 1,
        eventSequence: 0,
        createdAt: now(),
        updatedAt: now(),
      });
    }
    if (!(await fileExists(this.paths.queue))) await atomicJson(this.paths.queue, { schemaVersion: 1, revision: 1, jobs: [], lastGoalId: null, consecutiveGoalRuns: 0 });
    else {
      const queue = await readJson(this.paths.queue);
      if (!("lastGoalId" in queue) || !("consecutiveGoalRuns" in queue)) {
        queue.lastGoalId ??= null;
        queue.consecutiveGoalRuns ??= 0;
        queue.revision += 1;
        await atomicJson(this.paths.queue, queue);
      }
    }
    if (!(await fileExists(this.paths.activeRun))) await atomicJson(this.paths.activeRun, { schemaVersion: 1, revision: 1, run: null });
    if (!(await fileExists(this.paths.processActive))) await atomicJson(this.paths.processActive, { schemaVersion: 1, revision: 1, jobId: null, state: null });
    if (!(await fileExists(this.config.service.tokenFile))) {
      await atomicWrite(this.config.service.tokenFile, `${randomBytes(32).toString("base64url")}\n`, { mode: 0o600 });
    }
    await chmod(this.config.service.tokenFile, 0o600);
    await this.repair();
    await this.upgradeApprovalWaitingPolicy();
    return this;
  }

  async upgradeApprovalWaitingPolicy() {
    // Only pending requests change. Historic decisions (including EXPIRED) and
    // finite legacy grants must never silently turn into permanent authority.
    for (const goalId of await listDirectories(this.paths.goals)) {
      if (await readJson(this.deletionPath(goalId), null)) continue;
      for (const file of await listJson(join(this.goalDir(goalId), "approvals"))) {
        const path = join(this.goalDir(goalId), "approvals", file);
        const approval = await readJson(path);
        if (approval.status !== "PENDING" || !approval.expiresAt) continue;
        await DirectoryLock.with(`${path}.lock`, async () => {
          const current = await readJson(path);
          if (current.status !== "PENDING" || !current.expiresAt) return;
          const previousExpiresAt = current.expiresAt;
          current.expiresAt = null;
          current.revision += 1;
          await atomicJson(path, current);
          await this.appendEvent("approval.wait_unlimited", { approvalId: current.id, previousExpiresAt }, { goalId, workItemId: current.workItemId });
        });
      }
    }
  }

  async repair() {
    const repairs = [];
    repairs.push({ path: this.paths.events, ...(await repairJsonLines(this.paths.events)) });
    for (const goalId of await listDirectories(this.paths.goals)) {
      if (await readJson(this.deletionPath(goalId), null)) continue;
      const goalDir = this.goalDir(goalId);
      for (const file of [join(goalDir, "events.jsonl"), join(goalDir, "inbox.jsonl"), join(goalDir, "contexts", "index.jsonl")]) {
        repairs.push({ path: file, ...(await repairJsonLines(file)) });
      }
      for (const workItemId of await listDirectories(join(goalDir, "work-items"))) {
        repairs.push({ path: join(goalDir, "work-items", workItemId, "events.jsonl"), ...(await repairJsonLines(join(goalDir, "work-items", workItemId, "events.jsonl"))) });
      }
    }
    return repairs.filter((item) => item.repaired);
  }

  goalDir(goalId) {
    return join(this.paths.goals, assertId(goalId, "goalId"));
  }

  deletionPath(goalId) {
    return join(this.paths.deletions, `${assertId(goalId, "goalId")}.json`);
  }

  async token() {
    return (await readFile(this.config.service.tokenFile, "utf8")).trim();
  }

  async appendEvent(type, data = {}, scope = {}) {
    return DirectoryLock.with(join(this.paths.locks, "events.lock"), async () => {
      const system = await readJson(this.paths.system);
      system.eventSequence += 1;
      system.revision += 1;
      system.updatedAt = now();
      const event = {
        id: String(system.eventSequence).padStart(12, "0"),
        type,
        timestamp: now(),
        goalId: scope.goalId ?? null,
        workItemId: scope.workItemId ?? null,
        runId: scope.runId ?? null,
        data,
      };
      // Late callbacks must never recreate a deleted Goal's event tree.
      if (scope.goalId) invariant(!(await this.readGoal(scope.goalId)).cleanupPending, "GOAL_DELETE_BUSY", "Goal cleanup is pending; no further records can be written");
      await appendJsonLine(this.paths.events, event);
      if (scope.goalId) await appendJsonLine(join(this.goalDir(scope.goalId), "events.jsonl"), event);
      if (scope.goalId && scope.workItemId) await appendJsonLine(join(this.goalDir(scope.goalId), "work-items", scope.workItemId, "events.jsonl"), event);
      await atomicJson(this.paths.system, system);
      this.emit("event", event);
      return event;
    });
  }

  async readEvents(options = {}) {
    const path = options.goalId ? join(this.goalDir(options.goalId), "events.jsonl") : this.paths.events;
    let source = "";
    try {
      source = await readFile(path, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    let events = source.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    if (options.workItemId) events = events.filter((event) => event.workItemId === options.workItemId);
    if (options.afterId) events = events.filter((event) => event.id > options.afterId);
    return events.slice(-(options.limit ?? 1000));
  }

  async createGoal(input) {
    return DirectoryLock.with(join(this.paths.locks, "workspace-claims.lock"), () => this.createGoalWithWorkspaceClaim(input));
  }

  async createGoalWithWorkspaceClaim(input) {
    const value = validateCreateGoal(input);
    const workspaceRoot = await realpath(this.config.paths.workspaceRoot);
    let workspace;
    if (value.workspacePath !== null) {
      invariant(isAbsolute(value.workspacePath), "VALIDATION_FAILED", "workspacePath must be absolute");
      workspace = await realpath(value.workspacePath).catch((error) => {
        throw new PiWorkError("VALIDATION_FAILED", "workspacePath must exist", { cause: error, details: { workspacePath: value.workspacePath } });
      });
    } else {
      workspace = await createWorkspaceSubpath(workspaceRoot, value.workspaceSubpath);
      invariant(workspace !== workspaceRoot, "VALIDATION_FAILED", "workspaceSubpath must identify a child of the configured workspace root");
    }
    const workspaceStat = await stat(workspace);
    invariant(workspaceStat.isDirectory(), "VALIDATION_FAILED", "workspacePath must be a directory");
    invariant(workspace !== "/", "VALIDATION_FAILED", "The filesystem root cannot be used as a Goal workspace");
    invariant(workspace !== workspaceRoot, "VALIDATION_FAILED", "Choose a project child directory, not the entire workspace root");
    invariant(isInside(workspaceRoot, workspace), "PERMISSION_DENIED", "Goal workspace must be inside the configured workspace root", { details: { workspaceRoot } });
    for (const internal of [this.dataDir, this.stateDir, this.config.paths.cacheDir]) {
      const resolvedInternal = resolve(internal);
      invariant(!isInside(workspace, resolvedInternal) && !isInside(resolvedInternal, workspace), "VALIDATION_FAILED", "Goal workspace and Pi Workbench internal directories must not overlap");
    }
    for (const existing of await this.listGoals()) {
      const claimed = await realpath(existing.workspacePath).catch(() => resolve(existing.workspacePath));
      invariant(!isInside(claimed, workspace) && !isInside(workspace, claimed), "REVISION_CONFLICT", `Workspace is already reserved by Goal ${existing.title} (${existing.id}); choose a separate project directory`, { details: { goalId: existing.id, workspacePath: claimed } });
    }
    const id = ids.goal();
    const createdAt = now();
    const goal = {
      schemaVersion: 3,
      id,
      title: value.title,
      initialPrompt: value.initialPrompt,
      background: value.background,
      state: "DESIGNING",
      priority: value.priority,
      workspace,
      coreGoal: { activeRevision: null, sha256: null },
      goalStateRevision: 0,
      currentDirectionId: null,
      currentWorkItemId: null,
      supervisorSessionId: ids.session(),
      autoCycleCount: 0,
      autoCycleDate: null,
      autoCyclesToday: 0,
      budget: { tokensUsed: 0, tokensHardLimit: 1_000_000 },
      pendingApprovalCount: 0,
      toolCallCount: 0,
      resourceUsage: null,
      revision: 1,
      createdAt,
      updatedAt: createdAt,
    };
    const goalDir = this.goalDir(id);
    for (const child of ["core-goal/revisions", "directions", "supervisor/session", "supervisor/cycles", "work-items", "approvals", "contexts/objects", "permissions"]) {
      await ensureDir(join(goalDir, child));
    }
    await atomicJson(join(goalDir, "state.json"), goal);
    await atomicJson(join(goalDir, "workspace.ref.json"), { path: workspace, capturedAt: createdAt });
    await atomicJson(join(goalDir, "core-goal", "index.json"), { schemaVersion: 1, revisions: [] });
    await atomicJson(join(goalDir, "core-goal", "active.json"), { revision: null, sha256: null, activatedAt: null, activatedBy: null });
    await atomicJson(join(goalDir, "goal-design.json"), { goalId: id, revision: 1, markdown: initialCoreGoal(goal), source: "USER_CREATED", updatedAt: createdAt });
    await this.appendEvent("goal.created", { title: goal.title, workspace }, { goalId: id });
    await this.enqueueJob({ type: "GOAL_DESIGN", goalId: id, priority: goal.priority, reason: "goal-created" });
    return publicGoal(goal);
  }

  async readGoal(goalId, options = {}) {
    const pending = await readJson(this.deletionPath(goalId), null);
    if (pending) invariant(pending.goalId === goalId && pending.goal?.id === goalId && pending.goal.state === "ABANDONED", "GOAL_DELETE_UNSAFE", "Cleanup journal ownership is inconsistent");
    const goal = await readJson(join(this.goalDir(goalId), "state.json"), null) ?? pending?.goal;
    if (!goal) throw new PiWorkError("NOT_FOUND", "Goal not found", { details: { goalId } });
    if (pending) goal.cleanupPending = true;
    return options.internal ? goal : publicGoal(goal);
  }

  async listGoals(filter = {}) {
    const goals = [];
    const ids = new Set([...await listDirectories(this.paths.goals), ...(await listJson(this.paths.deletions)).map(name => name.slice(0, -5))]);
    for (const id of ids) {
      const goal = await this.readGoal(id);
      if (!filter.state || goal.state === filter.state) goals.push(goal);
    }
    return goals.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async goalWorkspaceConflict(goalId) {
    const goal = await this.readGoal(goalId);
    const workspace = await realpath(goal.workspacePath).catch(() => resolve(goal.workspacePath));
    for (const other of await this.listGoals()) {
      if (other.id === goalId) continue;
      const claimed = await realpath(other.workspacePath).catch(() => resolve(other.workspacePath));
      if (isInside(claimed, workspace) || isInside(workspace, claimed)) return { goalId: other.id, title: other.title, workspacePath: claimed };
    }
    return null;
  }

  async assertExclusiveGoalWorkspace(goalId) {
    const conflict = await this.goalWorkspaceConflict(goalId);
    invariant(!conflict, "REVISION_CONFLICT", `Workspace overlaps another Goal (${conflict?.title}). Existing files were not moved; create a new Goal in a separate directory and copy the reviewed draft.`, { details: conflict ?? {} });
  }

  async updateGoal(goalId, mutator) {
    const goalDir = this.goalDir(goalId);
    return DirectoryLock.with(join(goalDir, ".goal.lock"), async () => {
      const goal = await this.readGoal(goalId, { internal: true });
      const before = structuredClone(goal);
      const result = await mutator(goal, before);
      goal.revision += 1;
      goal.updatedAt = now();
      await atomicJson(join(goalDir, "state.json"), goal);
      return { goal, before, result };
    });
  }

  async createCoreGoalRevision(goalId, input) {
    const value = validateCoreGoalRevision(input);
    const goalDir = this.goalDir(goalId);
    invariant((await this.readGoal(goalId)).state !== "ABANDONED", "REVISION_CONFLICT", "An abandoned Goal is read-only");
    return DirectoryLock.with(join(goalDir, "core-goal", ".lock"), async () => {
      const indexPath = join(goalDir, "core-goal", "index.json");
      const index = await readJson(indexPath);
      const revision = index.revisions.length + 1;
      const digest = sha256(value.markdown);
      const createdAt = now();
      const metadata = { revision, sha256: digest, source: value.source, active: false, createdAt, activatedAt: null };
      await atomicWrite(join(goalDir, "core-goal", "revisions", `revision-${String(revision).padStart(4, "0")}.md`), value.markdown);
      await atomicJson(join(goalDir, "core-goal", "revisions", `revision-${String(revision).padStart(4, "0")}.json`), metadata);
      index.revisions.push(metadata);
      await atomicJson(indexPath, index);
      await this.appendEvent("core_goal.revision_saved", metadata, { goalId });
      return { goalId, ...metadata, markdown: value.markdown };
    });
  }

  async listCoreGoalRevisions(goalId) {
    await this.readGoal(goalId);
    const index = await readJson(join(this.goalDir(goalId), "core-goal", "index.json"));
    const active = await readJson(join(this.goalDir(goalId), "core-goal", "active.json"));
    return { activeRevision: active.revision, items: index.revisions.map((item) => ({ ...item, active: item.revision === active.revision })) };
  }

  async readCoreGoalRevision(goalId, revision) {
    integer(revision, "revision", { min: 1 });
    const base = join(this.goalDir(goalId), "core-goal", "revisions", `revision-${String(revision).padStart(4, "0")}`);
    const metadata = await readJson(`${base}.json`, null);
    if (!metadata) throw new PiWorkError("NOT_FOUND", "Core Goal revision not found", { details: { goalId, revision } });
    return { goalId, ...metadata, active: (await this.readGoal(goalId, { internal: true })).coreGoal.activeRevision === revision, markdown: await readFile(`${base}.md`, "utf8") };
  }

  async activateCoreGoalRevision(goalId, revision, expectedSha256, expectedGoalRevision) {
    return DirectoryLock.with(join(this.goalDir(goalId), ".goal-design.lock"), () => this.activateCoreGoalRevisionWithDesignLock(goalId, revision, expectedSha256, expectedGoalRevision));
  }

  async activateCoreGoalRevisionWithDesignLock(goalId, revision, expectedSha256, expectedGoalRevision) {
    const result = await DirectoryLock.with(join(this.goalDir(goalId), ".goal.lock"), () => DirectoryLock.with(join(this.paths.locks, "queue.lock"), async () => {
      const goal = await this.readGoal(goalId, { internal: true });
      if (expectedGoalRevision !== undefined && goal.revision !== expectedGoalRevision) throw new PiWorkError("REVISION_CONFLICT", "Goal revision changed", { retryable: true });
      invariant(goal.state !== "ABANDONED", "REVISION_CONFLICT", "An abandoned Goal cannot activate a Core Goal");
      await this.assertExclusiveGoalWorkspace(goalId);
      const coreGoal = await this.readCoreGoalRevision(goalId, revision);
      invariant(coreGoal.sha256 === expectedSha256, "REVISION_CONFLICT", "Core Goal hash does not match expectedSha256");
      const queue = await this.readQueue();
      const activeRun = await this.activeAgentRun();
      invariant(!queue.jobs.some((job) => job.goalId === goalId && job.type === "GOAL_DESIGN" && job.state === "RUNNING") && !(goal.state === "DESIGNING" && activeRun?.goalId === goalId), "REVISION_CONFLICT", "Goal Design is still running; wait for this AI round to finish before starting research");
      const activatedAt = now();
      const permissionSnapshotId = ids.permission();
      await atomicJson(join(this.goalDir(goalId), "core-goal", "active.json"), {
        revision,
        sha256: coreGoal.sha256,
        activatedAt,
        activatedBy: "USER",
      });
      const index = await readJson(join(this.goalDir(goalId), "core-goal", "index.json"));
      index.revisions = index.revisions.map((item) => item.revision === revision ? { ...item, active: true, activatedAt } : { ...item, active: false });
      await atomicJson(join(this.goalDir(goalId), "core-goal", "index.json"), index);
      await atomicJson(join(this.goalDir(goalId), "permissions", `${permissionSnapshotId}.json`), this.buildPermissionSnapshot(goal, permissionSnapshotId));
      goal.coreGoal = { activeRevision: revision, sha256: coreGoal.sha256 };
      goal.state = "ACTIVE";
      goal.goalStateRevision = Math.max(1, goal.goalStateRevision + 1);
      goal.revision += 1;
      goal.updatedAt = activatedAt;
      const previousGoalState = await readJson(join(this.goalDir(goalId), "goal-state.json"), null);
      const goalState = previousGoalState ? {
        ...previousGoalState,
        revision: goal.goalStateRevision,
        coreGoalRevision: revision,
        coreGoalSha256: coreGoal.sha256,
        markdown: `${previousGoalState.markdown.trimEnd()}\n\n## Core Goal revision change\n\nRevision ${revision} was activated at ${activatedAt}; Supervisor must re-read it before the next decision.\n`,
        updatedAt: activatedAt,
      } : {
        goalId,
        revision: goal.goalStateRevision,
        coreGoalRevision: revision,
        coreGoalSha256: coreGoal.sha256,
        markdown: "# Goal State\n\n## 当前状态\n\nCore Goal 已激活，等待首次规划。\n\n## 已确认事实\n\n- 无。\n\n## 仍属推测\n\n- 无。\n\n## 已否定内容\n\n- 无。\n\n## 当前 Direction\n\n- 无。\n\n## 未解决问题\n\n- 等待 Supervisor 首次规划。\n",
        establishedFacts: [],
        unresolvedQuestions: [{ text: "等待 Supervisor 首次规划。", evidenceContextIds: [] }],
        directionIndex: [],
        recentHandoffIds: [],
        contextRefs: [],
        updatedAt: activatedAt,
      };
      await atomicJson(join(this.goalDir(goalId), "goal-state.json"), goalState);
      await atomicWrite(join(this.goalDir(goalId), "goal-state.md"), goalState.markdown);
      await atomicJson(join(this.goalDir(goalId), "state.json"), goal);
      await this.appendEvent("permission.snapshot_created", { permissionSnapshotId }, { goalId });
      await this.appendEvent("core_goal.activated", { revision, sha256: coreGoal.sha256, permissionSnapshotId }, { goalId });
      for (const job of queue.jobs) if (job.goalId === goalId && job.type === "GOAL_DESIGN" && job.state === "PENDING") { job.state = "CANCELED"; job.finishedAt = activatedAt; }
      queue.revision += 1;
      await atomicJson(this.paths.queue, queue);
      return { goalId, revision, sha256: coreGoal.sha256, permissionSnapshotId, activatedAt, supervisorPlanQueued: true };
    }));
    const goal = await this.readGoal(goalId);
    await this.enqueueJob({ type: "SUPERVISOR_PLAN", goalId, priority: goal.priority, reason: "core-goal-activated" });
    return result;
  }

  async loadGoalDesignDraft(goalId) {
    const path = join(this.goalDir(goalId), "goal-design.json");
    let draft = await readJson(path, null);
    if (!draft) {
      const goal = await this.readGoal(goalId, { internal: true });
      const latest = [...await this.listCycles(goalId, { type: "GOAL_DESIGN" })].reverse().find((cycle) => cycle.decision?.markdown?.trim());
      const revisions = await this.listCoreGoalRevisions(goalId);
      const saved = revisions.items.length ? await this.readCoreGoalRevision(goalId, revisions.activeRevision ?? revisions.items.at(-1).revision) : null;
      draft = { goalId, revision: 1, markdown: saved?.markdown ?? latest?.decision.markdown ?? initialCoreGoal(goal), source: saved?.source ?? (latest ? "SUPERVISOR_CANDIDATE" : "USER_CREATED"), updatedAt: now() };
      await atomicJson(path, draft);
    }
    return draft;
  }

  async readGoalDesignDraft(goalId) {
    await this.readGoal(goalId);
    return DirectoryLock.with(join(this.goalDir(goalId), ".goal-design.lock"), () => this.loadGoalDesignDraft(goalId));
  }

  async saveGoalDesignDraft(goalId, input, expectedRevision) {
    object(input, "draft"); rejectUnknownKeys(input, ["markdown"], "draft");
    const markdown = string(input.markdown, "draft.markdown", { trim: false, max: 262144 });
    integer(expectedRevision, "If-Match draft revision", { min: 1 });
    return DirectoryLock.with(join(this.goalDir(goalId), ".goal-design.lock"), async () => {
      invariant((await this.readGoal(goalId)).state === "DESIGNING", "REVISION_CONFLICT", "Only a DESIGNING Goal has an editable design draft");
      const draft = await this.loadGoalDesignDraft(goalId);
      invariant(draft.revision === expectedRevision, "REVISION_CONFLICT", "Core Goal draft changed; your local edits were preserved. Load the latest draft before merging.");
      draft.revision += 1; draft.markdown = markdown; draft.source = "USER_EDITED"; draft.updatedAt = now();
      await atomicJson(join(this.goalDir(goalId), "goal-design.json"), draft);
      await this.appendEvent("goal_design.draft_updated", { revision: draft.revision, source: draft.source }, { goalId });
      return draft;
    });
  }

  async applyGoalDesignResponse(goalId, cycleId, response, expectedRevision, jobId) {
    return DirectoryLock.with(join(this.goalDir(goalId), ".goal-design.lock"), async () => {
      if (jobId) await this.assertGoalDesignJobActive(jobId);
      invariant((await this.readCycle(goalId, cycleId)).state === "RUNNING", "GOAL_DESIGN_INTERRUPTED", "This design round has ended; its output cannot be applied");
      const draft = await this.loadGoalDesignDraft(goalId);
      const applied = response.markdown !== null && draft.revision === expectedRevision && (await this.readGoal(goalId)).state === "DESIGNING";
      if (applied) {
        draft.revision += 1; draft.markdown = response.markdown; draft.source = "SUPERVISOR_CANDIDATE"; draft.updatedAt = now();
        await atomicJson(join(this.goalDir(goalId), "goal-design.json"), draft);
      }
      await this.updateCycle(goalId, cycleId, (cycle) => {
        cycle.state = "DECIDED";
        cycle.decision = { ...response, type: response.markdown === null ? "GOAL_DESIGN_REPLY" : "CORE_GOAL_CANDIDATE", draftApplied: applied, draftRevision: draft.revision, createdAt: now() };
      });
      await this.appendEvent("goal_design.reply_received", { cycleId, draftApplied: applied, draftRevision: draft.revision }, { goalId });
      await this.appendEvent("supervisor.decision_committed", { cycleId, decision: response.markdown === null ? "GOAL_DESIGN_REPLY" : "CORE_GOAL_CANDIDATE" }, { goalId });
      return draft;
    });
  }

  async readGoalDesign(goalId) {
    const [draft, cycles, messages, queue] = await Promise.all([this.readGoalDesignDraft(goalId), this.listCycles(goalId, { type: "GOAL_DESIGN" }), this.listMessages(goalId), this.readQueue()]);
    const jobs = queue.jobs.filter((job) => job.goalId === goalId && job.type === "GOAL_DESIGN");
    const latest = jobs.at(-1);
    const failedCycle = [...cycles].reverse().find((cycle) => cycle.failure);
    const active = jobs.find((job) => job.state === "RUNNING") ?? jobs.find((job) => job.state === "PENDING");
    const status = active ? active.interruptRequestedAt ? "STOPPING" : active.state === "RUNNING" ? "RUNNING" : "QUEUED" : latest?.state === "FAILED" ? "FAILED" : latest?.state === "CANCELED" && latest.interruptRequestedAt ? "INTERRUPTED" : "READY";
    return { draft, cycles, messages, status, activeJobId: active?.id ?? null, error: status === "FAILED" ? latest.details ?? { message: failedCycle?.failure.reason } : null, workspaceConflict: await this.goalWorkspaceConflict(goalId) };
  }

  async assertGoalDesignJobActive(jobId) {
    const job = (await this.readQueue()).jobs.find((item) => item.id === jobId && item.type === "GOAL_DESIGN");
    invariant(job?.state === "RUNNING" && !job.interruptRequestedAt, "GOAL_DESIGN_INTERRUPTED", "This design round was interrupted; its output cannot be applied");
    return job;
  }

  async startGoalDesignCycle(jobId, goalId, triggerRefs) {
    return DirectoryLock.with(join(this.goalDir(goalId), ".goal-design.lock"), async () => {
      const job = await this.assertGoalDesignJobActive(jobId);
      invariant(job.goalId === goalId, "VALIDATION_FAILED", "Design job belongs to another Goal");
      invariant((await this.readGoal(goalId)).state === "DESIGNING", "GOAL_DESIGN_INTERRUPTED", "This Goal has left the design stage");
      const cycle = await this.createCycle(goalId, "GOAL_DESIGN", triggerRefs);
      await DirectoryLock.with(join(this.paths.locks, "queue.lock"), async () => {
        const queue = await this.readQueue();
        queue.jobs.find((item) => item.id === jobId).cycleId = cycle.id;
        queue.revision += 1;
        await atomicJson(this.paths.queue, queue);
      });
      return cycle;
    });
  }

  async requestGoalDesignInterrupt(goalId, input) {
    object(input, "interrupt design request");
    rejectUnknownKeys(input, ["jobId"], "interrupt design request");
    const jobId = assertId(input.jobId, "jobId");
    return DirectoryLock.with(join(this.goalDir(goalId), ".goal-design.lock"), async () => {
      invariant((await this.readGoal(goalId)).state === "DESIGNING", "REVISION_CONFLICT", "Only a DESIGNING Goal has a design round to interrupt");
      const interruptedJobIds = await DirectoryLock.with(join(this.paths.locks, "queue.lock"), async () => {
        const queue = await this.readQueue();
        const target = queue.jobs.find((job) => job.id === jobId && job.goalId === goalId && job.type === "GOAL_DESIGN" && ["PENDING", "RUNNING"].includes(job.state));
        invariant(target, "REVISION_CONFLICT", "This design round has already ended; refresh before interrupting another round");
        if (target.cycleId) invariant((await this.readCycle(goalId, target.cycleId)).state === "RUNNING", "REVISION_CONFLICT", "The AI has already finished this reply; refresh the design");
        const interruptedAt = now();
        const ids = [];
        for (const job of queue.jobs) {
          if (job.goalId !== goalId || job.type !== "GOAL_DESIGN" || !["PENDING", "RUNNING"].includes(job.state)) continue;
          job.interruptRequestedAt ??= interruptedAt;
          if (job.state === "PENDING") { job.state = "CANCELED"; job.finishedAt = interruptedAt; }
          ids.push(job.id);
        }
        queue.revision += 1;
        await atomicJson(this.paths.queue, queue);
        return ids;
      });
      await this.appendEvent("goal_design.interrupt_requested", { jobId, interruptedJobIds }, { goalId });
      return { goalId, jobId, interruptedJobIds };
    });
  }

  async cancelGoalDesignCycle(goalId, cycleId) {
    return this.updateCycle(goalId, cycleId, (cycle) => {
      if (cycle.state !== "RUNNING") return;
      cycle.state = "CANCELED";
      cycle.interruptedAt = now();
    });
  }

  async completeGoalDesign(goalId, expectedDraftRevision, expectedGoalRevision) {
    integer(expectedDraftRevision, "expectedDraftRevision", { min: 1 });
    return DirectoryLock.with(join(this.goalDir(goalId), ".goal-design.lock"), async () => {
      const goal = await this.readGoal(goalId);
      invariant(goal.state === "DESIGNING", "REVISION_CONFLICT", "This Goal is not in Goal Design");
      if (expectedGoalRevision !== undefined) invariant(goal.revision === expectedGoalRevision, "REVISION_CONFLICT", "Goal revision changed");
      const draft = await this.loadGoalDesignDraft(goalId);
      invariant(draft.revision === expectedDraftRevision, "REVISION_CONFLICT", "Core Goal draft changed; review the latest draft before starting research");
      await this.assertExclusiveGoalWorkspace(goalId);
      const queue = await this.readQueue();
      const activeRun = await this.activeAgentRun();
      invariant(!queue.jobs.some((job) => job.goalId === goalId && job.type === "GOAL_DESIGN" && job.state === "RUNNING") && activeRun?.goalId !== goalId, "REVISION_CONFLICT", "Goal Design is still running; wait for this AI round to finish before starting research");
      const revision = await this.createCoreGoalRevision(goalId, { markdown: draft.markdown, source: draft.source === "SUPERVISOR_CANDIDATE" ? "USER_ACCEPTED_SUPERVISOR_CANDIDATE" : draft.source });
      return this.activateCoreGoalRevisionWithDesignLock(goalId, revision.revision, revision.sha256, goal.revision);
    });
  }

  buildPermissionSnapshot(goal, id = ids.permission(), brief = null, grants = []) {
    return {
      schemaVersion: 1,
      id,
      goalId: goal.id,
      workspace: goal.workspace,
      role: brief ? "WORKER" : "SUPERVISOR",
      readableRoots: brief ? [goal.workspace, "/tmp"] : [],
      writableRoots: brief?.role === "VERIFIER" ? ["/tmp"] : brief ? [goal.workspace, "/tmp"] : [],
      allowShell: Boolean(brief),
      allowBrowser: Boolean(brief && brief.role !== "VERIFIER" && this.config.browser.enabled),
      allowManagedProcessStart: Boolean(brief?.allowManagedProcessStart),
      managedProcessConstraints: brief?.processStartConstraints ?? null,
      network: {
        mode: this.config.network.mode,
        domains: [...this.config.network.allowedDomains],
        policy: "scoped-http-and-git",
      },
      grants,
      createdAt: now(),
    };
  }

  approvalGrant(approval) {
    return {
      approvalId: approval.id,
      goalId: approval.goalId,
      type: approval.type,
      requestedScope: approval.requestedScope,
      expiresAt: approval.expiresAt,
      ...(approval.grantMode ? { grantMode: approval.grantMode, boundWorkItemId: approval.boundWorkItemId ?? null, consumedAt: approval.consumedAt ?? null } : {}),
    };
  }

  async approvedGrants(goalId, workItemId = null) {
    return DirectoryLock.with(join(this.paths.locks, `approvals-${assertId(goalId)}.lock`), async () => {
      const grants = [];
      for (let approval of await this.listApprovals({ goalId, state: "APPROVED" })) {
        if (approval.expiresAt && !(Date.parse(approval.expiresAt) > Date.now())) continue;
        if (approval.grantMode === "once") {
          if (!workItemId || approval.consumedAt || approval.boundWorkItemId && approval.boundWorkItemId !== workItemId) continue;
          const index = await this.readIndex("approvals", approval.id);
          approval = await DirectoryLock.with(`${index.path}.lock`, async () => {
            const current = await this.readApproval(approval.id);
            if (current.consumedAt || current.boundWorkItemId && current.boundWorkItemId !== workItemId) return null;
            if (!current.boundWorkItemId) {
              current.boundWorkItemId = workItemId;
              current.revision += 1;
              await atomicJson(index.path, current);
              await this.appendEvent("approval.grant_bound", { approvalId: current.id, workItemId }, { goalId, workItemId });
            }
            return current;
          });
          if (!approval) continue;
        }
        grants.push(this.approvalGrant(approval));
      }
      return grants;
    });
  }

  async approvalGrantAvailable(grant, context) {
    const approval = await this.readApproval(grant.approvalId);
    return approval.status === "APPROVED" && approval.grantMode === "once" && !approval.consumedAt
      && approval.goalId === context.goalId && approval.boundWorkItemId === context.workItemId
      && grant.boundWorkItemId === context.workItemId
      && approvalFingerprint(approval.type, approval.requestedScope) === approvalFingerprint(grant.type, grant.requestedScope);
  }

  async consumeApprovalGrant(grant, context) {
    if (!context.approvalUse?.active || context.role !== "WORKER") return false;
    const index = await this.readIndex("approvals", grant.approvalId);
    return DirectoryLock.with(`${index.path}.lock`, async () => {
      if (!context.approvalUse.active || context.approvalUse.parent && !context.approvalUse.parent.active || !await this.approvalGrantAvailable(grant, context)) return false;
      const goal = await this.readGoal(context.goalId);
      if (goal.cleanupPending || goal.state === "ABANDONED") return false;
      const item = await this.readWorkItem(context.workItemId);
      if (item.state !== "RUNNING" || item.runId !== context.runId) return false;
      const approval = await this.readApproval(grant.approvalId);
      approval.consumedAt = now();
      approval.consumedBy = { workItemId: context.workItemId, runId: context.runId, invocationId: context.approvalUse.id, tool: context.approvalUse.toolName };
      approval.revision += 1;
      await atomicJson(index.path, approval);
      await this.appendEvent("approval.grant_used", { approvalId: approval.id, ...approval.consumedBy }, { goalId: context.goalId, workItemId: context.workItemId, runId: context.runId });
      return true;
    });
  }

  async linkApprovalWorkItem(approvalId, workItemId, goalId) {
    const index = await this.readIndex("approvals", approvalId);
    return DirectoryLock.with(`${index.path}.lock`, async () => {
      const approval = await this.readApproval(approvalId);
      invariant(approval.goalId === goalId, "VALIDATION_FAILED", "Handoff references an Approval from another Goal");
      const refs = approval.requesterWorkItemIds ?? [approval.workItemId];
      if (!refs.includes(workItemId)) {
        approval.requesterWorkItemIds = [...refs, workItemId];
        approval.revision += 1;
        await atomicJson(index.path, approval);
        await this.appendEvent("approval.shared", { approvalId, requesterWorkItemIds: approval.requesterWorkItemIds }, { goalId, workItemId });
      }
      return approval;
    });
  }

  async readActiveCoreGoal(goalId) {
    const goal = await this.readGoal(goalId, { internal: true });
    if (!goal.coreGoal.activeRevision) throw new PiWorkError("CORE_GOAL_NOT_ACTIVE", "No Core Goal revision is active");
    const revision = await this.readCoreGoalRevision(goalId, goal.coreGoal.activeRevision);
    invariant(revision.sha256 === goal.coreGoal.sha256, "INTERNAL_ERROR", "Core Goal active hash is inconsistent");
    return { goalId, revision: revision.revision, sha256: revision.sha256, content: revision.markdown, activatedAt: revision.activatedAt };
  }

  async readGoalState(goalId) {
    await this.readGoal(goalId);
    const state = await readJson(join(this.goalDir(goalId), "goal-state.json"), null);
    if (!state) throw new PiWorkError("NOT_FOUND", "Goal State does not exist yet");
    return state;
  }

  async writeGoalState(goalId, markdown, expectedRevision) {
    return DirectoryLock.with(join(this.goalDir(goalId), ".goal-state.lock"), async () => {
      const state = await this.readGoalState(goalId);
      if (expectedRevision !== undefined && state.revision !== expectedRevision) throw new PiWorkError("REVISION_CONFLICT", "Goal State revision changed", { retryable: true });
      state.revision += 1;
      state.markdown = string(markdown, "goalStateMarkdown", { trim: false });
      state.updatedAt = now();
      await atomicWrite(join(this.goalDir(goalId), "goal-state.md"), state.markdown);
      await atomicJson(join(this.goalDir(goalId), "goal-state.json"), state);
      await this.updateGoal(goalId, (goal) => { goal.goalStateRevision = state.revision; });
      await this.appendEvent("goal_state.updated", { revision: state.revision, sha256: sha256(state.markdown) }, { goalId });
      return state;
    });
  }

  async createMessage(goalId, input) {
    return DirectoryLock.with(join(this.goalDir(goalId), ".goal-design.lock"), () => this.createMessageWithDesignLock(goalId, input));
  }

  async createMessageWithDesignLock(goalId, input) {
    const goal = await this.readGoal(goalId, { internal: true });
    invariant(goal.state !== "ABANDONED", "REVISION_CONFLICT", "An abandoned Goal is read-only; its history is preserved but it cannot receive new messages");
    object(input, "message");
    rejectUnknownKeys(input, ["type", "content", "targetWorkItemId", "replyToCycleId"], "message");
    const type = enumeration(input.type, ["STEER_CURRENT", "GOAL_FEEDBACK", "CONTROL"], "message.type");
    if (goal.state === "DESIGNING") {
      const activeJob = (await this.readQueue()).jobs.find((job) => job.goalId === goalId && job.type === "GOAL_DESIGN" && ["PENDING", "RUNNING"].includes(job.state));
      const run = await this.activeAgentRun();
      invariant(!activeJob && run?.goalId !== goalId, "GOAL_DESIGN_BUSY", "Wait for the AI design reply or interrupt this round before sending another message", { details: { jobId: activeJob?.id ?? null } });
    }
    const replyToCycleId = input.replyToCycleId === undefined ? null : assertId(input.replyToCycleId, "message.replyToCycleId");
    if (replyToCycleId) {
      const stopReason = await this.currentStopReason(goalId, goal);
      invariant(type === "GOAL_FEEDBACK" && goal.state === "WAITING_HUMAN" && stopReason?.type === "ASK_HUMAN" && stopReason.cycleId === replyToCycleId,
        "REVISION_CONFLICT", "This answer no longer matches the current question");
    }
    let targetWorkItemId = optionalString(input.targetWorkItemId, "message.targetWorkItemId");
    if (type === "STEER_CURRENT") {
      targetWorkItemId ??= goal.currentWorkItemId;
      invariant(targetWorkItemId, "REVISION_CONFLICT", "STEER_CURRENT requires a current Work Item");
    }
    if (targetWorkItemId) {
      const item = await this.readWorkItem(targetWorkItemId);
      invariant(item.goalId === goalId, "VALIDATION_FAILED", "Message target Work Item belongs to another Goal");
      if (type === "STEER_CURRENT") invariant(goal.currentWorkItemId === item.id, "REVISION_CONFLICT", "STEER_CURRENT target is not the current Work Item");
    }
    const message = {
      id: ids.message(),
      goalId,
      type,
      content: string(input.content, "message.content"),
      targetWorkItemId,
      replyToCycleId,
      state: "PENDING",
      createdAt: now(),
    };
    await appendJsonLine(join(this.goalDir(goalId), "inbox.jsonl"), message);
    await this.appendEvent("message.accepted", { messageId: message.id, type }, { goalId, workItemId: message.targetWorkItemId });
    if (goal.state === "DESIGNING") await this.enqueueJob({ type: "GOAL_DESIGN", goalId, priority: goal.priority + 10, reason: `message:${message.id}` });
    else if (!goal.currentWorkItemId || type !== "STEER_CURRENT") await this.enqueueJob({ type: "SUPERVISOR_REVIEW", goalId, priority: goal.priority + 10, reason: `message:${message.id}` });
    return message;
  }

  async listMessages(goalId, state) {
    await this.readGoal(goalId);
    let source = "";
    try { source = await readFile(join(this.goalDir(goalId), "inbox.jsonl"), "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
    const latest = new Map();
    for (const line of source.split("\n").filter(Boolean)) {
      const message = JSON.parse(line);
      latest.set(message.id, { ...(latest.get(message.id) ?? {}), ...message });
    }
    return [...latest.values()].filter((message) => !state || message.state === state);
  }

  async currentStopReason(goalId, goal) {
    if (goal.stopReason) return goal.stopReason;
    if (goal.state !== "WAITING_HUMAN") return null;
    const cycle = (await this.listCycles(goalId)).filter((item) => item.decision && ["ASK_HUMAN", "PROPOSE_SATISFIED", "PROPOSE_ABANDON"].includes(item.decision.decision)).at(-1);
    return cycle ? { type: cycle.decision.decision, message: cycle.decision.humanRequest ?? "", cycleId: cycle.id, at: cycle.decision.committedAt ?? cycle.updatedAt } : null;
  }

  async markMessage(goalId, messageId, state) {
    const existing = (await this.listMessages(goalId)).find((message) => message.id === messageId);
    if (!existing) throw new PiWorkError("NOT_FOUND", "Message not found");
    const update = { ...existing, state, updatedAt: now() };
    await appendJsonLine(join(this.goalDir(goalId), "inbox.jsonl"), update);
    await this.appendEvent("message.delivered", { messageId, state }, { goalId, workItemId: existing.targetWorkItemId });
    return update;
  }

  async controlGoal(goalId, action, reason, expectedRevision, options = {}) {
    const targetByAction = { pause: "PAUSED", resume: "ACTIVE", abort: "NEEDS_REVIEW", abandon: "ABANDONED", reopen: "ACTIVE" };
    invariant(action in targetByAction, "VALIDATION_FAILED", "Unknown Goal control action");
    if (action !== "resume") invariant(options.decision === undefined && options.reviewedRecoveryWorkItemId === undefined, "VALIDATION_FAILED", "Resume-only options cannot be used with another Goal action");
    const target = targetByAction[action];
    const { goal, before } = await this.updateGoal(goalId, async (current) => {
      if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new PiWorkError("REVISION_CONFLICT", "Goal revision changed", { retryable: true });
      invariant(current.state !== target, "REVISION_CONFLICT", `Goal is already ${target}`);
      invariant(GOAL_TRANSITIONS[current.state].has(target), "REVISION_CONFLICT", `Cannot transition Goal from ${current.state} to ${target}`);
      if (target === "ACTIVE") invariant(current.coreGoal.activeRevision !== null, "CORE_GOAL_NOT_ACTIVE", "Cannot activate a Goal without a Core Goal");
      if (action === "resume") {
        await this.readActiveCoreGoal(goalId);
        await this.assertExclusiveGoalWorkspace(goalId);
        const run = await this.activeAgentRun();
        invariant(run?.goalId !== goalId, "AGENT_SLOT_OCCUPIED", "The previous Agent Run is still stopping; wait until it exits before resuming");
        const process = await this.processSlot();
        invariant(process.job?.goalId !== goalId || process.job.state !== "NEEDS_REVIEW", "PROCESS_SLOT_NEEDS_REVIEW", "This Goal's Managed Process needs identity review before resuming");
        const currentItem = current.currentWorkItemId ? await this.readWorkItem(current.currentWorkItemId) : null;
        if (currentItem?.state === "NEEDS_REVIEW") {
          invariant(options.reviewedRecoveryWorkItemId === currentItem.id, "RECOVERY_REVIEW_REQUIRED", `Review interrupted Work Item ${currentItem.id} and explicitly acknowledge it before resuming`, { details: { workItemId: currentItem.id } });
        } else invariant(options.reviewedRecoveryWorkItemId === undefined, "VALIDATION_FAILED", "No interrupted Work Item requires recovery acknowledgement");
        if (current.state === "WAITING_HUMAN") {
          const stopReason = await this.currentStopReason(goalId, current);
          if (stopReason?.type === "ASK_HUMAN") {
            invariant(options.decision === undefined, "VALIDATION_FAILED", "Answer the current question instead of supplying a proposal decision");
            const answered = (await this.listMessages(goalId)).some((message) => message.type === "GOAL_FEEDBACK" && (message.replyToCycleId === stopReason.cycleId || (!current.stopReason && message.createdAt >= stopReason.at)));
            invariant(answered, "HUMAN_ANSWER_REQUIRED", "Answer this Goal's current question before resuming", { details: { cycleId: stopReason.cycleId } });
          } else {
            invariant(options.decision === "continue", "HUMAN_DECISION_REQUIRED", "Explicitly choose to continue after the Supervisor's completion or abandonment proposal");
          }
        } else invariant(options.decision === undefined, "VALIDATION_FAILED", "No human proposal decision is pending for this Goal");
      }
      current.state = target;
      current.stopReason = target === "PAUSED" ? { type: "PAUSED", message: reason || "", at: now() } : null;
    });
    await this.appendEvent("goal.state_changed", { from: before.state, to: target, action, reason: reason ?? "", reviewedRecoveryWorkItemId: options.reviewedRecoveryWorkItemId ?? null }, { goalId });
    if (target === "ABANDONED") await DirectoryLock.with(join(this.paths.locks, "queue.lock"), async () => {
      const queue = await this.readQueue();
      for (const job of queue.jobs) if (job.goalId === goalId && job.state === "PENDING") { job.state = "CANCELED"; job.finishedAt = now(); }
      queue.revision += 1; await atomicJson(this.paths.queue, queue);
    });
    if (target === "ACTIVE") await this.enqueueJob({ type: "SUPERVISOR_PLAN", goalId, priority: goal.priority + 10, reason: `goal-${action}` });
    return publicGoal(goal);
  }

  async enqueueJob(input) {
    const type = enumeration(input.type, JOB_TYPES, "job.type");
    const goalId = assertId(input.goalId, "job.goalId");
    const workItemId = input.workItemId ? assertId(input.workItemId, "job.workItemId") : null;
    return DirectoryLock.with(join(this.paths.locks, "queue.lock"), async () => {
      const queue = await readJson(this.paths.queue);
      let changed = type === "SUPERVISOR_REVIEW" && coalescePendingReviews(queue);
      const reason = input.reason ?? "unspecified";
      const duplicate = queue.jobs.find((job) => job.type === type && job.goalId === goalId && (job.workItemId ?? null) === workItemId && (["GOAL_DESIGN", "SUPERVISOR_REVIEW"].includes(type) || job.reason === reason) && job.state === "PENDING");
      if (duplicate) {
        if (type === "SUPERVISOR_REVIEW") {
          const priority = Math.max(duplicate.priority, Math.max(0, Math.min(200, input.priority ?? 50)));
          if (!duplicate.reasons.includes(reason)) { duplicate.reasons.push(reason); changed = true; }
          if (priority !== duplicate.priority) { duplicate.priority = priority; changed = true; }
        }
        if (changed) { queue.revision += 1; await atomicJson(this.paths.queue, queue); }
        return duplicate;
      }
      const job = {
        id: ids.run(),
        type,
        goalId,
        workItemId,
        priority: Math.max(0, Math.min(200, input.priority ?? 50)),
        reason,
        ...(type === "SUPERVISOR_REVIEW" ? { reasons: [reason] } : {}),
        state: "PENDING",
        readySince: now(),
        attempts: 0,
      };
      queue.jobs.push(job);
      queue.revision += 1;
      await atomicJson(this.paths.queue, queue);
      return job;
    });
  }

  async readQueue() {
    return readJson(this.paths.queue);
  }

  async pendingReviewReasons(job, cache) {
    let reviews = cache.get(job.goalId);
    if (!reviews) {
      reviews = (await this.listCycles(job.goalId)).filter(cycle => ["REVIEW", "RECOVERY_REVIEW"].includes(cycle.type) && cycle.state === "DECIDED");
      cache.set(job.goalId, reviews);
    }
    reviews = reviews.filter(cycle => (cycle.triggerRefs.find(ref => ref.startsWith("work_")) ?? null) === (job.workItemId ?? null));
    const handled = new Set(reviews.flatMap(cycle => cycle.reviewNotificationRefs ?? cycle.triggerRefs));
    const pending = [];
    for (const reason of jobReasons(job)) {
      // A manual/unknown reason may deliberately request another Review.
      // Process IDs can report multiple state changes, so those notifications
      // are not treated as immutable identities after a completed Review.
      const notification = /^(approval|handoff|message):(.+)$/.exec(reason);
      if (!notification) { pending.push(reason); continue; }
      if (handled.has(reason)) continue;
      const [, kind, id] = notification;
      if (kind === "message" && (await this.listMessages(job.goalId)).some(message => message.id === id && message.state === "PROCESSED")) continue;
      // Legacy records without receipts prove only their explicit triggers.
      // Do not guess coverage from timestamps, Work Item state or a model's
      // free-text summary. Uncertain notifications are kept for one Review.
      pending.push(reason);
    }
    return pending;
  }

  async takeNextJob() {
    return DirectoryLock.with(join(this.paths.locks, "queue.lock"), async () => {
      const queue = await readJson(this.paths.queue);
      let changed = coalescePendingReviews(queue);
      const reviews = new Map();
      const candidates = [];
      for (const job of queue.jobs.filter((item) => item.state === "PENDING")) {
        const goal = await this.readGoal(job.goalId, { internal: true }).catch(() => null);
        if (!goal) continue;
        const allowed = job.type === "GOAL_DESIGN" ? goal.state === "DESIGNING" : goal.state === "ACTIVE";
        if (!allowed) continue;
        if (job.type === "SUPERVISOR_REVIEW") {
          const reasons = await this.pendingReviewReasons(job, reviews);
          if (JSON.stringify(reasons) !== JSON.stringify(job.reasons)) { job.reasons = reasons; changed = true; }
          if (!reasons.length) {
            job.state = "CANCELED";
            job.finishedAt = now();
            job.details = { reason: "review-notifications-already-handled" };
            changed = true;
            continue;
          }
          if (job.reason !== reasons[0]) { job.reason = reasons[0]; changed = true; }
        }
        candidates.push({ job, goal });
      }
      candidates.sort((left, right) => right.job.priority - left.job.priority || left.job.readySince.localeCompare(right.job.readySince) || left.job.id.localeCompare(right.job.id));
      let selected = candidates[0]?.job ?? null;
      if (selected && selected.type !== "SUPERVISOR_REVIEW" && queue.lastGoalId === selected.goalId && (queue.consecutiveGoalRuns ?? 0) >= this.config.scheduler.maxConsecutiveGoalRuns) {
        selected = candidates.find((candidate) => candidate.job.goalId !== queue.lastGoalId)?.job ?? selected;
      }
      if (!selected) {
        if (changed) { queue.revision += 1; await atomicJson(this.paths.queue, queue); }
        return null;
      }
      selected.state = "RUNNING";
      selected.attempts += 1;
      selected.startedAt = now();
      if (queue.lastGoalId === selected.goalId) queue.consecutiveGoalRuns = (queue.consecutiveGoalRuns ?? 0) + 1;
      else { queue.lastGoalId = selected.goalId; queue.consecutiveGoalRuns = 1; }
      queue.revision += 1;
      await atomicJson(this.paths.queue, queue);
      return structuredClone(selected);
    });
  }

  async finishJob(jobId, state, details = {}) {
    return DirectoryLock.with(join(this.paths.locks, "queue.lock"), async () => {
      const queue = await readJson(this.paths.queue);
      const job = queue.jobs.find((item) => item.id === jobId);
      if (!job) throw new PiWorkError("NOT_FOUND", "Scheduler job not found");
      job.state = state;
      job.finishedAt = now();
      job.details = details;
      queue.jobs = queue.jobs.filter((item) => item.state === "PENDING" || item.state === "RUNNING" || Date.now() - Date.parse(item.finishedAt) < 7 * 86400000);
      queue.revision += 1;
      await atomicJson(this.paths.queue, queue);
      return job;
    });
  }

  async createCycle(goalId, type, triggerRefs = [], options = {}) {
    enumeration(type, CYCLE_TYPES, "cycle.type");
    const goal = await this.readGoal(goalId, { internal: true });
    const id = ids.cycle();
    const cycle = {
      id,
      goalId,
      type,
      state: "RUNNING",
      triggerRefs,
      ...(options.reviewNotificationRefs ? { reviewNotificationRefs: [...new Set(options.reviewNotificationRefs)] } : {}),
      coreGoalReadRevision: null,
      coreGoalReadSha256: null,
      goalStateRevision: goal.goalStateRevision,
      draft: { direction: null, goalStateMarkdown: null },
      decision: null,
      createdAt: now(),
      updatedAt: now(),
    };
    await atomicJson(join(this.goalDir(goalId), "supervisor", "cycles", `${id}.json`), cycle);
    await this.appendEvent("supervisor.cycle_started", { cycleId: id, type }, { goalId });
    return cycle;
  }

  async readCycle(goalId, cycleId) {
    assertId(cycleId, "cycleId");
    const cycle = await readJson(join(this.goalDir(goalId), "supervisor", "cycles", `${cycleId}.json`), null);
    if (!cycle) throw new PiWorkError("NOT_FOUND", "Supervisor Cycle not found");
    return cycle;
  }

  async listCycles(goalId, filter = {}) {
    await this.readGoal(goalId);
    const items = [];
    for (const file of await listJson(join(this.goalDir(goalId), "supervisor", "cycles"))) {
      const cycle = await readJson(join(this.goalDir(goalId), "supervisor", "cycles", file));
      if (!filter.type || cycle.type === filter.type) items.push(cycle);
    }
    return items.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  async updateCycle(goalId, cycleId, mutator) {
    const path = join(this.goalDir(goalId), "supervisor", "cycles", `${assertId(cycleId, "cycleId")}.json`);
    return DirectoryLock.with(`${path}.lock`, async () => {
      const cycle = await readJson(path, null);
      if (!cycle) throw new PiWorkError("NOT_FOUND", "Supervisor Cycle not found");
      const result = await mutator(cycle);
      cycle.updatedAt = now();
      await atomicJson(path, cycle);
      return result ?? cycle;
    });
  }

  async markCoreGoalRead(goalId, cycleId) {
    const active = await this.readActiveCoreGoal(goalId);
    const result = await this.updateCycle(goalId, cycleId, (cycle) => {
      invariant(cycle.state === "RUNNING", "REVISION_CONFLICT", "Supervisor Cycle is not running");
      cycle.coreGoalReadRevision = active.revision;
      cycle.coreGoalReadSha256 = active.sha256;
    });
    await this.appendEvent("core_goal.read_by_supervisor", { cycleId, revision: active.revision, sha256: active.sha256 }, { goalId });
    return { ...active, cycle: result.id };
  }

  async stageDirection(goalId, cycleId, input) {
    object(input, "direction");
    rejectUnknownKeys(input, ["intent", "expectedCodeChanges"], "direction");
    return this.updateCycle(goalId, cycleId, (cycle) => {
      invariant(cycle.state === "RUNNING", "REVISION_CONFLICT", "Supervisor Cycle is not running");
      invariant(!cycle.draft.direction, "REVISION_CONFLICT", "This Cycle already staged a Direction");
      const direction = {
        id: ids.direction(),
        goalId,
        intent: string(input.intent, "direction.intent"),
        expectedCodeChanges: optionalString(input.expectedCodeChanges, "direction.expectedCodeChanges", { empty: true }),
      };
      cycle.draft.direction = direction;
      return direction;
    });
  }

  async stageGoalState(goalId, cycleId, markdown) {
    return this.updateCycle(goalId, cycleId, (cycle) => {
      invariant(cycle.state === "RUNNING", "REVISION_CONFLICT", "Supervisor Cycle is not running");
      cycle.draft.goalStateMarkdown = string(markdown, "goalStateMarkdown", { trim: false });
      return { staged: true, sha256: sha256(cycle.draft.goalStateMarkdown) };
    });
  }

  async listDirections(goalId) {
    await this.readGoal(goalId);
    const items = [];
    for (const file of await listJson(join(this.goalDir(goalId), "directions"))) {
      items.push(await readJson(join(this.goalDir(goalId), "directions", file)));
    }
    return items.sort((left, right) => left.sequence - right.sequence);
  }

  async readDirection(goalId, directionId) {
    const direction = await readJson(join(this.goalDir(goalId), "directions", `${assertId(directionId, "directionId")}.json`), null);
    if (!direction) throw new PiWorkError("NOT_FOUND", "Direction not found");
    return direction;
  }

  async persistDirection(goalId, draft, cycleId) {
    const directions = await this.listDirections(goalId);
    const goal = await this.readGoal(goalId, { internal: true });
    let baseCommit = null;
    if (draft.expectedCodeChanges) baseCommit = await this.workspaceGitHead(goal.workspace);
    const direction = {
      schemaVersion: 1,
      ...draft,
      sequence: directions.length + 1,
      status: "ACTIVE",
      failureCount: 0,
      maxFailures: this.config.direction.maxFailures,
      recoveryRequired: false,
      recoveryWorkItemId: null,
      recoveryCompleted: false,
      baseCommit,
      createdByCycleId: cycleId,
      createdAt: now(),
      updatedAt: now(),
    };
    await atomicJson(join(this.goalDir(goalId), "directions", `${direction.id}.json`), direction);
    await atomicWrite(join(this.goalDir(goalId), "directions", `${direction.id}.md`), renderDirection(direction));
    await this.appendEvent("direction.created", { directionId: direction.id, sequence: direction.sequence, baseCommit }, { goalId });
    return direction;
  }

  async workspaceGitHead(workspace) {
    try {
      const { stdout } = await execFileAsync("git", ["-C", workspace, "rev-parse", "--verify", "HEAD"], {
        timeout: 5000,
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
      });
      const head = stdout.trim();
      return /^[0-9a-f]{40,64}$/i.test(head) ? head : null;
    } catch {
      return null;
    }
  }

  async updateDirection(goalId, directionId, result) {
    const path = join(this.goalDir(goalId), "directions", `${assertId(directionId, "directionId")}.json`);
    return DirectoryLock.with(`${path}.lock`, async () => {
      const direction = await readJson(path, null);
      if (!direction) throw new PiWorkError("NOT_FOUND", "Direction not found");
      invariant(direction.status === "ACTIVE" || result === "UNCHANGED", "REVISION_CONFLICT", "Direction is already closed");
      if (direction.recoveryRequired) invariant(["UNCHANGED", "ABANDON"].includes(result), "REVISION_CONFLICT", "A Direction awaiting baseline recovery must be abandoned after the recovery review");
      if (result === "SUCCEEDED") direction.status = "SUCCEEDED";
      else if (result === "ABANDON") {
        direction.status = "ABANDONED";
        direction.recoveryRequired = false;
        direction.recoveryCompleted = Boolean(direction.recoveryWorkItemId);
      }
      else if (result === "ATTEMPT_FAILED") {
        direction.failureCount += 1;
        if (direction.failureCount >= direction.maxFailures) {
          if (direction.baseCommit) direction.recoveryRequired = true;
          else direction.status = "ABANDONED";
        }
      }
      direction.updatedAt = now();
      await atomicJson(path, direction);
      await this.appendEvent("direction.updated", { directionId, result, status: direction.status, failureCount: direction.failureCount }, { goalId });
      return direction;
    });
  }

  async createWorkItem(goalId, cycleId, proposal, direction) {
    object(proposal, "workItemProposal");
    const goal = await this.readGoal(goalId, { internal: true });
    const id = ids.workItem();
    const briefInput = { ...(proposal.brief ?? proposal), id, directionId: proposal.directionId ?? proposal.brief?.directionId ?? direction.id, goalStateRevision: goal.goalStateRevision };
    const brief = validateBrief(briefInput);
    invariant(brief.directionId === direction.id, "VALIDATION_FAILED", "Work Item must belong to the selected Direction");
    invariant(direction.status === "ACTIVE", "REVISION_CONFLICT", "Cannot create a Work Item for a closed Direction");
    const recovery = direction.failureCount >= direction.maxFailures;
    if (recovery) {
      invariant(direction.baseCommit && direction.recoveryRequired, "REVISION_CONFLICT", "Direction reached its failure limit and has no automatic baseline recovery path");
      invariant(brief.role === "MAINTAINER", "REVISION_CONFLICT", "Direction reached its failure limit and only one MAINTAINER recovery Work Item is allowed");
      invariant(!direction.recoveryWorkItemId, "REVISION_CONFLICT", "Direction already has its one recovery Work Item");
    }
    if (brief.allowManagedProcessStart) invariant(brief.processStartConstraints, "VALIDATION_FAILED", "Managed Process authorization requires processStartConstraints");
    const permissionSnapshotId = ids.permission();
    const permission = this.buildPermissionSnapshot(goal, permissionSnapshotId, brief, await this.approvedGrants(goalId, id));
    const budget = {
      tokenLimit: this.config.worker.defaultBudget.tokenLimit === null
        ? brief.budgetHint.tokenLimit ?? null
        : Math.min(brief.budgetHint.tokenLimit ?? this.config.worker.defaultBudget.tokenLimit, this.config.worker.defaultBudget.tokenLimit),
      timeLimitSeconds: Math.min(brief.budgetHint.timeLimitSeconds ?? this.config.worker.defaultBudget.timeLimitSeconds, this.config.worker.defaultBudget.timeLimitSeconds),
      maxTurns: Math.min(brief.budgetHint.maxTurns ?? this.config.worker.defaultBudget.maxTurns, this.config.worker.defaultBudget.maxTurns),
      maxToolCalls: Math.min(brief.budgetHint.maxToolCalls ?? this.config.worker.defaultBudget.maxToolCalls, this.config.worker.defaultBudget.maxToolCalls),
    };
    const item = {
      schemaVersion: 3,
      id,
      goalId,
      directionId: direction.id,
      createdByCycleId: cycleId,
      role: brief.role,
      purpose: brief.purpose,
      state: "READY",
      goalStateRevision: brief.goalStateRevision,
      briefSha256: sha256(JSON.stringify(brief)),
      permissionSnapshotId,
      allowManagedProcessStart: brief.allowManagedProcessStart,
      budget,
      brief,
      sessionId: ids.session(),
      runId: null,
      outcome: null,
      pendingApprovalCount: 0,
      revision: 1,
      createdAt: now(),
      completedAt: null,
    };
    const workDir = join(this.goalDir(goalId), "work-items", id);
    for (const child of ["session", "contexts", "artifacts", "checkpoints"]) await ensureDir(join(workDir, child));
    await atomicWrite(join(workDir, "brief.md"), renderBrief(brief));
    await atomicJson(join(workDir, "state.json"), item);
    if (recovery) {
      direction.recoveryWorkItemId = id;
      direction.updatedAt = now();
      await atomicJson(join(this.goalDir(goalId), "directions", `${direction.id}.json`), direction);
    }
    await atomicJson(join(this.goalDir(goalId), "permissions", `${permissionSnapshotId}.json`), permission);
    await this.writeIndex("work-items", id, { goalId, path: workDir });
    await this.appendEvent("permission.snapshot_created", { permissionSnapshotId, workItemId: id }, { goalId, workItemId: id });
    await this.appendEvent("work_item.proposed", { workItemId: id, directionId: direction.id, role: brief.role }, { goalId, workItemId: id });
    return item;
  }

  async listWorkItems(goalId) {
    await this.readGoal(goalId);
    const items = [];
    for (const id of await listDirectories(join(this.goalDir(goalId), "work-items"))) {
      const item = await readJson(join(this.goalDir(goalId), "work-items", id, "state.json"), null);
      if (item) items.push(item);
    }
    return items.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  async readWorkItem(workItemId) {
    const index = await this.readIndex("work-items", workItemId);
    const item = await readJson(join(index.path, "state.json"), null);
    if (!item) throw new PiWorkError("NOT_FOUND", "Work Item not found");
    return item;
  }

  async updateWorkItem(workItemId, mutator) {
    const index = await this.readIndex("work-items", workItemId);
    const path = join(index.path, "state.json");
    return DirectoryLock.with(`${path}.lock`, async () => {
      const item = await readJson(path);
      const result = await mutator(item);
      item.revision += 1;
      await atomicJson(path, item);
      return result ?? item;
    });
  }

  async consumeToolBudget(workItemId, runId, toolName) {
    return this.updateWorkItem(workItemId, (item) => {
      invariant(item.state === "RUNNING" && item.runId === runId, "REVISION_CONFLICT", "Tool call does not belong to the active Work Item Run");
      const used = item.toolCallCount ?? 0;
      invariant(used < item.budget.maxToolCalls, "BUDGET_EXHAUSTED", `Work Item reached its ${item.budget.maxToolCalls} tool-call limit`);
      item.toolCallCount = used + 1;
      item.lastTool = { name: toolName, at: now() };
      return { used: item.toolCallCount, limit: item.budget.maxToolCalls };
    });
  }

  async publishHandoff(workItemId, input) {
    const item = await this.readWorkItem(workItemId);
    const handoff = validateHandoff({ ...input, id: input.id ?? ids.handoff(), workItemId });
    invariant(item.state === "RUNNING", "REVISION_CONFLICT", "Work Item is not running");
    const workDir = join(this.goalDir(item.goalId), "work-items", workItemId);
    const existing = await readJson(join(workDir, "handoff.json"), null);
    if (existing) {
      invariant(sha256(JSON.stringify(existing)) === sha256(JSON.stringify({ ...handoff, publishedAt: existing.publishedAt })), "REVISION_CONFLICT", "A different Handoff is already published");
      return existing;
    }
    let pendingApprovalCount = 0;
    for (const approvalId of handoff.pendingApprovalIds) {
      const approval = await this.linkApprovalWorkItem(approvalId, workItemId, item.goalId);
      if (approval.status === "PENDING") pendingApprovalCount += 1;
    }
    handoff.publishedAt = now();
    const temporaryMarkdown = join(workDir, `.handoff-${handoff.id}.md.pending`);
    const temporaryJson = join(workDir, `.handoff-${handoff.id}.json.pending`);
    await atomicWrite(temporaryMarkdown, renderHandoff(handoff));
    await atomicJson(temporaryJson, handoff);
    const markdown = await readFile(temporaryMarkdown);
    const json = await readJson(temporaryJson);
    invariant(json.id === handoff.id && markdown.length > 0, "INTERNAL_ERROR", "Handoff staging validation failed");
    await atomicWrite(join(workDir, "handoff.md"), markdown);
    await atomicJson(join(workDir, "handoff.json"), json);
    await this.updateWorkItem(workItemId, (current) => {
      current.state = "HANDOFF_READY";
      current.outcome = handoff.outcome;
      current.pendingApprovalCount = pendingApprovalCount;
      current.completedAt = handoff.publishedAt;
    });
    await this.appendEvent("work_item.handoff_ready", { handoffId: handoff.id, outcome: handoff.outcome }, { goalId: item.goalId, workItemId, runId: item.runId });
    const goal = await this.readGoal(item.goalId, { internal: true });
    const review = await this.enqueueJob({ type: "SUPERVISOR_REVIEW", goalId: item.goalId, workItemId, priority: goal.priority + 20, reason: `handoff:${handoff.id}` });
    // This is the host's completion boundary, not the earlier file-ready event.
    // Never stop the Worker as successfully handed off until Review is durable.
    await this.appendEvent("work_item.handoff_committed", { handoffId: handoff.id, reviewJobId: review.id }, { goalId: item.goalId, workItemId, runId: item.runId });
    return handoff;
  }

  async readHandoff(workItemId) {
    const item = await this.readWorkItem(workItemId);
    const handoff = await readJson(join(this.goalDir(item.goalId), "work-items", workItemId, "handoff.json"), null);
    if (!handoff) throw new PiWorkError("HANDOFF_NOT_READY", "Handoff has not been atomically published");
    return handoff;
  }

  async commitSupervisorDecision(goalId, cycleId, decision) {
    const goalDir = this.goalDir(goalId);
    return DirectoryLock.with(join(goalDir, ".supervisor-commit.lock"), async () => {
      const cycle = await this.readCycle(goalId, cycleId);
      invariant(cycle.state === "RUNNING", "REVISION_CONFLICT", "Supervisor Cycle is not running");
      const activeCoreGoal = await this.readActiveCoreGoal(goalId);
      if (cycle.coreGoalReadRevision === null) throw new PiWorkError("CORE_GOAL_NOT_READ", "Supervisor must call core_goal_read in this Cycle");
      if (cycle.coreGoalReadRevision !== activeCoreGoal.revision || cycle.coreGoalReadSha256 !== activeCoreGoal.sha256) {
        await this.appendEvent("supervisor.decision_rejected", { cycleId, code: "CORE_GOAL_REVISION_CHANGED" }, { goalId });
        throw new PiWorkError("CORE_GOAL_REVISION_CHANGED", "Core Goal changed after it was read", { retryable: true });
      }
      const goal = await this.readGoal(goalId, { internal: true });
      const reviewedWorkItemId = ["REVIEW", "RECOVERY_REVIEW"].includes(cycle.type) ? cycle.triggerRefs.find((ref) => ref.startsWith("work_")) ?? goal.currentWorkItemId : null;
      invariant(goal.state === "ACTIVE", "REVISION_CONFLICT", "Goal is not ACTIVE");

      let direction = null;
      if (cycle.draft.direction) {
        direction = await this.persistDirection(goalId, cycle.draft.direction, cycleId);
        goal.currentDirectionId = direction.id;
      } else if (goal.currentDirectionId) direction = await this.readDirection(goalId, goal.currentDirectionId);

      if (decision.directionUpdate) {
        invariant(direction && decision.directionUpdate.directionId === direction.id, "VALIDATION_FAILED", "Direction update does not target the current Direction");
        if (reviewedWorkItemId && direction.recoveryWorkItemId === reviewedWorkItemId) {
          invariant(decision.directionUpdate.result === "ABANDON", "REVISION_CONFLICT", "The baseline recovery Review must close the exhausted Direction as ABANDONED");
        }
        direction = await this.updateDirection(goalId, direction.id, decision.directionUpdate.result);
        if (["SUCCEEDED", "ABANDONED"].includes(direction.status)) goal.currentDirectionId = null;
      }

      let goalState = await this.readGoalState(goalId);
      if (cycle.draft.goalStateMarkdown || decision.goalStateMarkdown) {
        const markdown = cycle.draft.goalStateMarkdown ?? decision.goalStateMarkdown;
        goalState = {
          ...goalState,
          revision: goalState.revision + 1,
          coreGoalRevision: activeCoreGoal.revision,
          coreGoalSha256: activeCoreGoal.sha256,
          markdown,
          updatedAt: now(),
        };
        await atomicWrite(join(goalDir, "goal-state.md"), markdown);
        await atomicJson(join(goalDir, "goal-state.json"), goalState);
        goal.goalStateRevision = goalState.revision;
        await this.appendEvent("goal_state.updated", { revision: goalState.revision, sha256: sha256(markdown) }, { goalId });
      }

      let workItem = null;
      let nextGoalState = goal.state;
      switch (decision.decision) {
        case "CREATE_WORK_ITEM": {
          invariant(direction, "VALIDATION_FAILED", "CREATE_WORK_ITEM requires an active or newly staged Direction");
          if (direction.status !== "ACTIVE") throw new PiWorkError("REVISION_CONFLICT", "CREATE_WORK_ITEM cannot use a closed Direction");
          workItem = await this.createWorkItem(goalId, cycleId, decision.workItemProposal, direction);
          goal.currentDirectionId = direction.id;
          goal.currentWorkItemId = workItem.id;
          await this.enqueueJob({ type: "WORKER_RUN", goalId, workItemId: workItem.id, priority: goal.priority, reason: `cycle:${cycleId}` });
          break;
        }
        case "ASK_HUMAN": nextGoalState = "WAITING_HUMAN"; break;
        case "DORMANT_GOAL": nextGoalState = "DORMANT"; break;
        case "PROPOSE_SATISFIED": nextGoalState = this.config.supervisor.requireUserConfirmationForSatisfied ? "WAITING_HUMAN" : "SATISFIED"; break;
        case "PROPOSE_ABANDON": nextGoalState = "WAITING_HUMAN"; break;
        case "REQUIRE_MANUAL_REVIEW": nextGoalState = "NEEDS_REVIEW"; break;
        case "NO_ACTION": break;
        default: throw new PiWorkError("VALIDATION_FAILED", "Unknown Supervisor decision");
      }

      const previousGoalState = goal.state;
      goal.state = nextGoalState;
      goal.stopReason = nextGoalState === "WAITING_HUMAN" ? { type: decision.decision, message: decision.humanRequest ?? "", cycleId, at: now() } : null;
      goal.autoCycleCount += 1;
      const cycleDate = now().slice(0, 10);
      if (goal.autoCycleDate === cycleDate) goal.autoCyclesToday = (goal.autoCyclesToday ?? 0) + 1;
      else { goal.autoCycleDate = cycleDate; goal.autoCyclesToday = 1; }
      goal.revision += 1;
      goal.updatedAt = now();
      await atomicJson(join(goalDir, "state.json"), goal);

      if (["REVIEW", "RECOVERY_REVIEW"].includes(cycle.type) && reviewedWorkItemId) {
        const reviewedId = reviewedWorkItemId;
        if (reviewedId) {
          await this.updateWorkItem(reviewedId, (item) => { if (["HANDOFF_READY", "NEEDS_REVIEW"].includes(item.state)) item.state = "REVIEWED"; });
          await this.appendEvent("work_item.reviewed", { cycleId }, { goalId, workItemId: reviewedId });
          if (!workItem && goal.currentWorkItemId === reviewedId) {
            goal.currentWorkItemId = workItem?.id ?? null;
            goal.revision += 1;
            goal.updatedAt = now();
            await atomicJson(join(goalDir, "state.json"), goal);
          }
        }
      }

      const committed = {
        ...decision,
        workItemId: workItem?.id ?? null,
        directionId: direction?.id ?? null,
        coreGoalRevision: activeCoreGoal.revision,
        committedAt: now(),
      };
      await this.updateCycle(goalId, cycleId, (mutable) => {
        mutable.state = "DECIDED";
        mutable.decision = committed;
      });
      if (previousGoalState !== nextGoalState) {
        await this.appendEvent("goal.state_changed", { from: previousGoalState, to: nextGoalState, reason: `supervisor:${decision.decision}` }, { goalId });
      }
      await this.appendEvent("supervisor.decision_committed", { cycleId, decision: decision.decision, workItemId: workItem?.id ?? null, directionId: direction?.id ?? null }, { goalId, workItemId: workItem?.id });
      return committed;
    });
  }

  async failCycle(goalId, cycleId, reason, details = {}) {
    await this.updateCycle(goalId, cycleId, (cycle) => {
      if (cycle.state === "DECIDED") return;
      cycle.state = cycle.type === "GOAL_DESIGN" ? "FAILED" : "FAILED_REVIEW";
      cycle.failure = { reason, details, at: now() };
    });
    await this.appendEvent("supervisor.decision_rejected", { cycleId, reason, details }, { goalId });
  }

  async readPermissionSnapshot(goalId, permissionSnapshotId) {
    assertId(permissionSnapshotId, "permissionSnapshotId");
    const snapshot = await readJson(join(this.goalDir(goalId), "permissions", `${permissionSnapshotId}.json`), null);
    if (!snapshot) throw new PiWorkError("NOT_FOUND", "Permission snapshot not found");
    return snapshot;
  }

  async acquireAgentRun(input) {
    object(input, "run");
    return DirectoryLock.with(join(this.paths.locks, "agent-slot.lock"), async () => {
      const slot = await readJson(this.paths.activeRun);
      if (slot.run) {
        let alive = false;
        try {
          process.kill(slot.run.pid, 0);
          alive = true;
        } catch (error) {
          alive = error.code === "EPERM";
        }
        if (alive) throw new PiWorkError("AGENT_SLOT_OCCUPIED", "Another Agent Run owns the global slot", { retryable: true, details: { runId: slot.run.id } });
        throw new PiWorkError("AGENT_SLOT_OCCUPIED", "Stale Agent Run requires recovery before the slot can be reused", { retryable: false, details: { runId: slot.run.id, stale: true } });
      }
      invariant((await this.readGoal(input.goalId)).state !== "ABANDONED", "REVISION_CONFLICT", "An abandoned Goal cannot acquire an Agent Run");
      const acquiredAt = now();
      const run = {
        id: input.id ?? ids.run(),
        role: enumeration(input.role, ["SUPERVISOR", "WORKER"], "run.role"),
        goalId: assertId(input.goalId, "run.goalId"),
        workItemId: input.workItemId ? assertId(input.workItemId, "run.workItemId") : null,
        cycleId: input.cycleId ? assertId(input.cycleId, "run.cycleId") : null,
        sessionId: assertId(input.sessionId, "run.sessionId"),
        pid: integer(input.pid, "run.pid", { min: 1 }),
        processStartTime: input.processStartTime ?? null,
        tokenHash: string(input.tokenHash, "run.tokenHash"),
        permissionSnapshotId: assertId(input.permissionSnapshotId, "run.permissionSnapshotId"),
        acquiredAt,
        heartbeatAt: acquiredAt,
      };
      slot.run = run;
      slot.revision += 1;
      await atomicJson(join(this.goalDir(run.goalId), "runs", `${run.id}.json`), { id: run.id, goalId: run.goalId, role: run.role });
      await atomicJson(this.paths.activeRun, slot);
      return run;
    });
  }

  async updateAgentRunProcess(runId, pid, processStartTime) {
    return DirectoryLock.with(join(this.paths.locks, "agent-slot.lock"), async () => {
      const slot = await readJson(this.paths.activeRun);
      invariant(slot.run?.id === runId, "REVISION_CONFLICT", "Agent Run no longer owns the global slot");
      slot.run.pid = integer(pid, "run.pid", { min: 1 });
      slot.run.processStartTime = processStartTime ?? null;
      slot.run.heartbeatAt = now();
      slot.revision += 1;
      await atomicJson(this.paths.activeRun, slot);
      return slot.run;
    });
  }

  async activeAgentRun() {
    return (await readJson(this.paths.activeRun)).run;
  }

  async createSupervisorPermission(goalId) {
    const goal = await this.readGoal(goalId, { internal: true });
    const id = ids.permission();
    const snapshot = this.buildPermissionSnapshot(goal, id);
    await atomicJson(join(this.goalDir(goalId), "permissions", `${id}.json`), snapshot);
    await this.appendEvent("permission.snapshot_created", { permissionSnapshotId: id, role: "SUPERVISOR" }, { goalId });
    return snapshot;
  }

  async heartbeatAgentRun(runId) {
    return DirectoryLock.with(join(this.paths.locks, "agent-slot.lock"), async () => {
      const slot = await readJson(this.paths.activeRun);
      invariant(slot.run?.id === runId, "REVISION_CONFLICT", "Agent Run no longer owns the global slot");
      slot.run.heartbeatAt = now();
      slot.revision += 1;
      await atomicJson(this.paths.activeRun, slot);
      return slot.run;
    });
  }

  async releaseAgentRun(runId) {
    return DirectoryLock.with(join(this.paths.locks, "agent-slot.lock"), async () => {
      const slot = await readJson(this.paths.activeRun);
      if (!slot.run) return false;
      invariant(slot.run.id === runId, "REVISION_CONFLICT", "Cannot release an Agent Run owned by another process");
      slot.run = null;
      slot.revision += 1;
      await atomicJson(this.paths.activeRun, slot);
      return true;
    });
  }

  async forceRecoverAgentSlot() {
    return DirectoryLock.with(join(this.paths.locks, "agent-slot.lock"), async () => {
      const slot = await readJson(this.paths.activeRun);
      if (!slot.run) return null;
      let alive = false;
      try { process.kill(slot.run.pid, 0); alive = true; } catch (error) { alive = error.code === "EPERM"; }
      if (alive) return slot.run;
      const stale = slot.run;
      slot.run = null;
      slot.revision += 1;
      await atomicJson(this.paths.activeRun, slot);
      await this.appendEvent("system.recovered", { kind: "agent-slot", staleRunId: stale.id }, { goalId: stale.goalId, workItemId: stale.workItemId, runId: stale.id });
      return null;
    });
  }

  async createContext(goalId, input) {
    await this.readGoal(goalId);
    object(input, "context");
    const content = typeof input.content === "string" ? input.content : Buffer.from(input.content ?? "");
    const bytes = Buffer.byteLength(content);
    const id = ids.context();
    const objectDir = join(this.goalDir(goalId), "contexts", "objects", id);
    await ensureDir(objectDir);
    await atomicWrite(join(objectDir, "content.bin"), content);
    const metadata = {
      id,
      goalId,
      workItemId: input.workItemId ?? null,
      sessionId: input.sessionId ?? null,
      kind: input.kind ?? "OTHER",
      title: input.title ?? "Untitled context",
      summary: input.summary ?? `Stored ${bytes} bytes`,
      mediaType: input.mediaType ?? "text/plain",
      byteLength: bytes,
      estimatedTokens: Math.ceil(bytes / 4),
      sha256: sha256(content),
      source: input.source ?? {},
      trustLevel: input.trustLevel ?? "local-tool-output",
      workspaceRevision: input.workspaceRevision ?? null,
      createdAt: now(),
    };
    await atomicJson(join(objectDir, "metadata.json"), metadata);
    await appendJsonLine(join(this.goalDir(goalId), "contexts", "index.jsonl"), metadata);
    await this.writeIndex("contexts", id, { goalId, path: objectDir });
    await this.appendEvent("context.object_created", { contextId: id, kind: metadata.kind, byteLength: bytes }, { goalId, workItemId: input.workItemId });
    return metadata;
  }

  async listContexts(goalId, filter = {}) {
    await this.readGoal(goalId);
    let source = "";
    try { source = await readFile(join(this.goalDir(goalId), "contexts", "index.jsonl"), "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
    return source.split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((item) => !filter.kind || item.kind === filter.kind);
  }

  async readContext(contextId) {
    const index = await this.readIndex("contexts", contextId);
    const metadata = await readJson(join(index.path, "metadata.json"), null);
    if (!metadata) throw new PiWorkError("NOT_FOUND", "Context Ref not found");
    return metadata;
  }

  async readContextContent(contextId, offset = 0, maxBytes = 65536, callerGoalId = null) {
    const metadata = await this.readContext(contextId);
    if (callerGoalId) invariant(metadata.goalId === callerGoalId, "PERMISSION_DENIED", "Context Ref belongs to another Goal");
    integer(offset, "offset", { min: 0 });
    integer(maxBytes, "maxBytes", { min: 1, max: this.config.context.contextOpenMaxBytes });
    const index = await this.readIndex("contexts", contextId);
    const handle = await import("node:fs/promises").then((module) => module.open(join(index.path, "content.bin"), "r"));
    try {
      const size = Math.max(0, Math.min(maxBytes, metadata.byteLength - offset));
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, offset);
      const nextOffset = offset + bytesRead < metadata.byteLength ? offset + bytesRead : null;
      await this.appendEvent("context.opened", { contextId, offset, returnedBytes: bytesRead }, { goalId: metadata.goalId, workItemId: metadata.workItemId });
      return {
        contextId,
        offset,
        returnedBytes: bytesRead,
        totalBytes: metadata.byteLength,
        truncated: nextOffset !== null,
        nextOffset,
        content: buffer.subarray(0, bytesRead).toString("utf8"),
      };
    } finally {
      await handle.close();
    }
  }

  async searchContexts(goalId, query, options = {}) {
    const needle = string(query, "query").toLowerCase();
    const matches = [];
    for (const metadata of await this.listContexts(goalId, options)) {
      let score = 0;
      if (metadata.title.toLowerCase().includes(needle)) score += 4;
      if (metadata.summary.toLowerCase().includes(needle)) score += 2;
      if (score || options.includeContent) {
        if (!score && options.includeContent && metadata.byteLength <= 1_000_000) {
          const content = await this.readContextContent(metadata.id, 0, Math.min(metadata.byteLength || 1, this.config.context.contextOpenMaxBytes), goalId);
          if (content.content.toLowerCase().includes(needle)) score = 1;
        }
        if (score) matches.push({ ...metadata, score });
      }
    }
    return matches.sort((left, right) => right.score - left.score || right.createdAt.localeCompare(left.createdAt)).slice(0, options.limit ?? 50);
  }

  async requestApproval(input) {
    const request = validateApprovalRequest(input);
    const item = await this.readWorkItem(input.workItemId);
    invariant(item.goalId === input.goalId, "VALIDATION_FAILED", "Approval Goal and Work Item do not match");
    return DirectoryLock.with(join(this.paths.locks, `approvals-${assertId(input.goalId)}.lock`), async () => {
      const goal = await this.readGoal(input.goalId);
      invariant(!goal.cleanupPending && goal.state !== "ABANDONED", "REVISION_CONFLICT", "An abandoned or deleting Goal cannot request Approval");
      const fingerprint = approvalFingerprint(request.type, request.requestedScope);
      const approvals = await this.listApprovals({ goalId: input.goalId });
      const equivalent = approvals.filter(approval => approvalFingerprint(approval.type, approval.requestedScope) === fingerprint);
      const pending = equivalent.find(approval => approval.status === "PENDING");
      if (pending) return this.linkApprovalWorkItem(pending.id, item.id, item.goalId);
      // A decision may arrive while an old Worker is still running. It still
      // cannot execute with its frozen snapshot, but should not ask the user to
      // approve the same already-authorized future action again.
      for (const approval of equivalent.filter(value => value.status === "APPROVED")) {
        if (approval.expiresAt && !(Date.parse(approval.expiresAt) > Date.now())) continue;
        if (approval.grantMode === "once") {
          if (approval.consumedAt) continue;
          if (approval.boundWorkItemId) {
            const bound = await this.readWorkItem(approval.boundWorkItemId);
            if (!["READY", "RUNNING"].includes(bound.state)) continue;
          }
        }
        return this.linkApprovalWorkItem(approval.id, item.id, item.goalId);
      }
      const approval = {
        id: ids.approval(),
        goalId: input.goalId,
        workItemId: input.workItemId,
        runId: input.runId,
        type: request.type,
        reason: request.reason,
        requestedScope: request.requestedScope,
        risk: request.risk,
        proposedAction: request.proposedAction,
        expiresAt: null,
        grantMode: null,
        boundWorkItemId: null,
        consumedAt: null,
        consumedBy: null,
        rejectionReason: null,
        requesterWorkItemIds: [item.id],
        status: "PENDING",
        permissionSnapshotId: item.permissionSnapshotId,
        fingerprint,
        revision: 1,
        createdAt: now(),
        decidedAt: null,
        decisionComment: null,
      };
      await atomicJson(join(this.goalDir(input.goalId), "approvals", `${approval.id}.json`), approval);
      await this.writeIndex("approvals", approval.id, { goalId: input.goalId, path: join(this.goalDir(input.goalId), "approvals", `${approval.id}.json`) });
      await this.updateGoal(input.goalId, (current) => { current.pendingApprovalCount += 1; });
      await this.appendEvent("approval.requested", { approvalId: approval.id, type: approval.type, requestedScope: approval.requestedScope }, { goalId: input.goalId, workItemId: input.workItemId, runId: input.runId });
      return approval;
    });
  }

  async readApproval(approvalId) {
    const index = await this.readIndex("approvals", approvalId);
    const approval = await readJson(index.path, null);
    if (!approval) throw new PiWorkError("NOT_FOUND", "Approval not found");
    return approval;
  }

  async listApprovals(filter = {}) {
    const items = [];
    const goalIds = filter.goalId ? [assertId(filter.goalId, "goalId")] : await listDirectories(this.paths.goals);
    for (const goalId of goalIds) {
      if ((await this.readGoal(goalId)).cleanupPending) continue;
      for (const file of await listJson(join(this.goalDir(goalId), "approvals"))) {
        const path = join(this.goalDir(goalId), "approvals", file);
        const approval = await readJson(path);
        if (!filter.state || approval.status === filter.state) items.push(approval);
      }
    }
    return items.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async decideApproval(approvalId, input, expectedRevision) {
    object(input, "decision");
    rejectUnknownKeys(input, ["decision", "comment", "grantMode", "rejectionReason"], "decision");
    const decision = enumeration(input.decision, ["approve", "deny"], "decision");
    invariant(decision === "approve" || input.grantMode === undefined, "VALIDATION_FAILED", "Only approval can select a grantMode");
    invariant(decision === "deny" || input.rejectionReason === undefined, "VALIDATION_FAILED", "Only rejection can include rejectionReason");
    const grantMode = decision === "approve" ? enumeration(input.grantMode ?? "once", ["once", "goal"], "decision.grantMode") : null;
    const rejectionReason = input.rejectionReason === undefined ? null : string(input.rejectionReason, "decision.rejectionReason", { max: 2000 });
    const index = await this.readIndex("approvals", approvalId);
    return DirectoryLock.with(`${index.path}.lock`, async () => {
      const approval = await this.readApproval(approvalId);
      invariant(!(await this.readGoal(approval.goalId)).cleanupPending, "GOAL_DELETE_BUSY", "Goal cleanup is pending; approvals cannot be changed");
      if (expectedRevision !== undefined && approval.revision !== expectedRevision) throw new PiWorkError("REVISION_CONFLICT", "Approval revision changed", { retryable: true });
      invariant(approval.status === "PENDING", "REVISION_CONFLICT", "Approval has already been decided");
      approval.status = decision === "approve" ? "APPROVED" : "DENIED";
      approval.expiresAt = null;
      approval.grantMode = grantMode;
      approval.boundWorkItemId = null;
      approval.consumedAt = null;
      approval.consumedBy = null;
      approval.rejectionReason = rejectionReason;
      approval.decisionComment = optionalString(input.comment, "decision.comment", { empty: true, max: 2000 });
      approval.decidedAt = now();
      approval.revision += 1;
      if (approval.status === "APPROVED") {
        const item = await this.readWorkItem(approval.workItemId);
        const goal = await this.readGoal(approval.goalId, { internal: true });
        const previous = await this.readPermissionSnapshot(approval.goalId, item.permissionSnapshotId);
        const permissionSnapshotId = ids.permission();
        const grants = [...previous.grants.filter((grant) => grant.approvalId !== approval.id), this.approvalGrant(approval)];
        const snapshot = this.buildPermissionSnapshot(goal, permissionSnapshotId, item.brief, grants);
        await atomicJson(join(this.goalDir(approval.goalId), "permissions", `${permissionSnapshotId}.json`), snapshot);
        approval.resultPermissionSnapshotId = permissionSnapshotId;
        await this.appendEvent("permission.snapshot_created", { permissionSnapshotId, approvalId: approval.id, appliesToFutureRunsOnly: true }, { goalId: approval.goalId, workItemId: approval.workItemId });
      }
      await atomicJson(index.path, approval);
      await this.updateGoal(approval.goalId, (goal) => { goal.pendingApprovalCount = Math.max(0, goal.pendingApprovalCount - 1); });
      await this.appendEvent("approval.decided", { approvalId, decision, grantMode, rejectionReason, comment: approval.decisionComment }, { goalId: approval.goalId, workItemId: approval.workItemId, runId: approval.runId });
      const goal = await this.readGoal(approval.goalId, { internal: true });
      await this.enqueueJob({ type: "SUPERVISOR_REVIEW", goalId: approval.goalId, workItemId: goal.currentWorkItemId ?? approval.workItemId, priority: goal.priority + 20, reason: `approval:${approvalId}` });
      return approval;
    });
  }

  async writeIndex(kind, id, value) {
    assertId(id, `${kind} id`);
    const path = join(this.paths.indexes, kind);
    await ensureDir(path);
    await atomicJson(join(path, `${id}.json`), value);
  }

  async readIndex(kind, id) {
    assertId(id, `${kind} id`);
    const value = await readJson(join(this.paths.indexes, kind, `${id}.json`), null);
    if (!value) throw new PiWorkError("NOT_FOUND", `${kind} index entry not found`);
    return value;
  }

  async processSlot() {
    const slot = await readJson(this.paths.processActive);
    if (!slot.jobId) return { occupied: false, revision: slot.revision, job: null };
    const job = await this.readProcess(slot.jobId);
    return { occupied: ACTIVE_PROCESS_STATES.includes(job.state), revision: slot.revision, job: this.processSummary(job) };
  }

  processSummary(job) {
    return {
      id: job.id,
      goalId: job.goalId,
      createdByWorkItemId: job.createdByWorkItemId,
      purpose: job.purpose,
      state: job.state,
      startedAt: job.startedAt,
      runtimeSeconds: Math.max(0, Math.floor(((job.endedAt ? Date.parse(job.endedAt) : Date.now()) - Date.parse(job.startedAt)) / 1000)),
      hardTimeoutAt: job.hardTimeoutAt,
    };
  }

  async readProcess(processId) {
    assertId(processId, "processId");
    const job = await readJson(join(this.paths.process, "jobs", processId, "state.json"), null);
    if (!job) throw new PiWorkError("NOT_FOUND", "Managed Process not found");
    return job;
  }

  async listProcesses() {
    const jobs = await Promise.all((await listDirectories(join(this.paths.process, "jobs"))).map((processId) => this.readProcess(processId)));
    return jobs.sort((left, right) => String(right.startedAt).localeCompare(String(left.startedAt))).map((job) => this.processSummary(job));
  }

  async systemStatus() {
    const [queue, activeRun, processSlot, goals] = await Promise.all([
      this.readQueue(),
      readJson(this.paths.activeRun),
      this.processSlot(),
      this.listGoals(),
    ]);
    return {
      scheduler: { running: true, queuedGoalCount: new Set(queue.jobs.filter((job) => job.state === "PENDING").map((job) => job.goalId)).size },
      agentSlot: activeRun.run ? { occupied: true, role: activeRun.run.role, runId: activeRun.run.id, goalId: activeRun.run.goalId } : { occupied: false, role: null, runId: null, goalId: null },
      processSlot,
      goals: { total: goals.length, active: goals.filter((goal) => goal.state === "ACTIVE").length },
      runtime: {
        version: SYSTEM_VERSION,
        node: process.version,
        piRequiredVersion: this.config.pi.requiredVersion,
        sandboxBackend: this.config.sandbox.linuxBackend,
        browserEnabled: this.config.browser.enabled,
        workspaceRoot: this.config.paths.workspaceRoot,
      },
      now: now(),
    };
  }
}

export { assertId, publicGoal, renderBrief, renderDirection, renderHandoff };
