import { open, readFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PiWorkError, invariant } from "../core/errors.js";
import { ids } from "../core/ids.js";
import { DirectoryLock, atomicJson, ensureDir, readJson } from "../core/fs.js";
import { validateProcessSpec } from "../domain/validation.js";
import { ACTIVE_PROCESS_STATES } from "../domain/constants.js";
import { PermissionBroker } from "../permissions/permission-broker.js";
import { processIdentity } from "../sandbox/sandbox-adapter.js";
import { assertProcessGroupExited } from "../core/safe-removal.js";

const TERMINAL = new Set(["EXITED", "FAILED", "STOPPED", "TIMED_OUT"]);

function now() {
  return new Date().toISOString();
}

async function waitForIdentity(pid, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const identity = await processIdentity(pid);
    if (identity) return identity;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
  }
  return null;
}

export class ProcessManager {
  constructor(config, store, sandbox) {
    this.config = config;
    this.store = store;
    this.sandbox = sandbox;
    this.permissions = new PermissionBroker(config, store);
    this.children = new Map();
    this.timers = new Map();
    this.monitors = new Map();
    this.observations = new Map();
    this.finalizations = new Map();
  }

  lockPath() {
    return join(this.store.paths.locks, "managed-process-slot.lock");
  }

  jobDir(processId) {
    return join(this.store.paths.process, "jobs", processId);
  }

  async initialize() {
    await ensureDir(join(this.store.paths.process, "jobs"));
    return this.recover();
  }

  async start(input, context) {
    invariant((await this.store.readGoal(context.goalId)).state !== "ABANDONED", "REVISION_CONFLICT", "An abandoned Goal cannot start a new Managed Process");
    invariant(this.config.managedProcess.enabled, "PERMISSION_DENIED", "Managed Process is disabled");
    invariant(context.role === "WORKER" || context.role === "USER", "PERMISSION_DENIED", "Only an authorized Worker or user can start the Managed Process");
    if (context.role === "WORKER") invariant(context.permission.allowManagedProcessStart, "PERMISSION_DENIED", "The current Brief does not authorize Managed Process start");
    const specInput = validateProcessSpec(input, this.config.managedProcess.maxHardTimeoutSeconds);
    const disallowedEnvironment = Object.keys(specInput.environment).filter((name) => !this.config.permissions.environmentAllowlist.includes(name) || ["PATH", "TMPDIR"].includes(name));
    invariant(!disallowedEnvironment.length, "PERMISSION_DENIED", `Managed Process environment contains disallowed names: ${disallowedEnvironment.join(", ")}`);
    if (context.role === "WORKER") {
      const constraints = context.permission.managedProcessConstraints;
      invariant(constraints, "PERMISSION_DENIED", "Managed Process authorization has no frozen constraints");
      if (constraints.maxHardTimeoutSeconds !== null) invariant(specInput.hardTimeoutSeconds <= constraints.maxHardTimeoutSeconds, "PERMISSION_DENIED", "Managed Process timeout exceeds the Brief constraint");
      if (constraints.allowedExecutables.length) invariant(constraints.allowedExecutables.includes(specInput.argv[0]), "PERMISSION_DENIED", "Managed Process executable is outside the Brief constraint");
    }
    const cwd = await this.permissions.requirePath(context, specInput.cwd, "read", "Start a Managed Process from this directory");
    const commandDecision = this.permissions.decideCommand(specInput.argv.join(" "));
    invariant(commandDecision.decision === "ALLOW", "PERMISSION_DENIED", "Managed Process command is hard-denied");
    return DirectoryLock.with(this.lockPath(), async () => {
      const slot = await readJson(this.store.paths.processActive);
      if (slot.jobId) {
        if (slot.state === "NEEDS_REVIEW") throw new PiWorkError("PROCESS_SLOT_NEEDS_REVIEW", "Managed Process identity needs manual review");
        throw new PiWorkError("PROCESS_SLOT_OCCUPIED", "The single Managed Process Slot is occupied", { details: { activeJobId: slot.jobId } });
      }
      const id = ids.process();
      const directory = this.jobDir(id);
      const outputDirectory = join(directory, "artifacts");
      const temporary = join(this.store.stateDir, "tmp", id);
      await ensureDir(directory);
      await ensureDir(outputDirectory);
      await ensureDir(temporary);
      const startedAt = now();
      const spec = {
        schemaVersion: 1,
        id,
        goalId: context.goalId,
        createdByWorkItemId: context.workItemId ?? null,
        purpose: specInput.purpose,
        argv: specInput.argv,
        cwd,
        permissionSnapshotId: context.permission?.id ?? null,
        hardTimeoutSeconds: specInput.hardTimeoutSeconds,
        environmentNames: Object.keys(specInput.environment),
        createdAt: startedAt,
      };
      let state = {
        ...spec,
        state: "STARTING",
        pid: null,
        pgid: null,
        processStartTime: null,
        startedAt,
        hardTimeoutAt: new Date(Date.now() + specInput.hardTimeoutSeconds * 1000).toISOString(),
        lastHeartbeatAt: startedAt,
        endedAt: null,
        exitCode: null,
        signal: null,
        reason: null,
        revision: 1,
      };
      await atomicJson(join(directory, "spec.json"), spec);
      await atomicJson(join(directory, "state.json"), state);
      await this.store.writeIndex("processes", id, { goalId: context.goalId, path: directory });
      slot.jobId = id;
      slot.state = "STARTING";
      slot.revision += 1;
      await atomicJson(this.store.paths.processActive, slot);
      let stdout = null;
      let stderr = null;
      let child;
      try {
        await this.store.appendEvent("process.start_requested", { processId: id, purpose: spec.purpose }, { goalId: context.goalId, workItemId: context.workItemId, runId: context.runId });
        stdout = await open(join(directory, "stdout.log"), "a", 0o600);
        stderr = await open(join(directory, "stderr.log"), "a", 0o600);
        child = await this.sandbox.spawnManaged(specInput.argv, {
          workspace: context.permission.workspace,
          workspaceWritable: false,
          cwd,
          temporary,
          outputDirectory,
          // Do not translate a domain allowlist into unrestricted raw network.
          // Long-running jobs are offline in 0.3; brokered web/browser tools own
          // hostname-scoped egress.
          network: false,
          runtimePaths: [dirname(process.execPath)],
          path: `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
          environmentOverrides: {
            ...specInput.environment,
            // These reserved markers let uninstall detect a Managed Process even
            // after its Controller was intentionally stopped with --keep-process.
            PI_WORK_MANAGED_PACKAGE_ROOT: this.config.meta.projectRoot,
            PI_WORK_MANAGED_STATE_DIR: this.config.paths.stateDir,
            PI_WORK_MANAGED_PROCESS_ID: id,
          },
          stdoutFd: stdout.fd,
          stderrFd: stderr.fd,
          limits: {
            ...this.config.managedProcess.limits,
            maxFileBytes: Math.min(this.config.managedProcess.maxLogBytesPerStream, this.config.managedProcess.maxArtifactBytes),
          },
        });
        const identity = await waitForIdentity(child.pid);
        invariant(identity, "SANDBOX_UNAVAILABLE", "Managed Process exited before its identity could be recorded");
        state = {
          ...state,
          state: "RUNNING",
          pid: child.pid,
          pgid: identity.pgid,
          processStartTime: identity.startTimeTicks,
          lastHeartbeatAt: now(),
          revision: state.revision + 1,
        };
        await atomicJson(join(directory, "state.json"), state);
        slot.jobId = id;
        slot.state = "RUNNING";
        slot.revision += 1;
        await atomicJson(this.store.paths.processActive, slot);
        this.attachChild(id, child);
        this.scheduleTimeout(id, state.hardTimeoutAt);
        this.scheduleMonitor(id);
        child.unref();
        await this.store.appendEvent("process.started", { processId: id, pid: state.pid, pgid: state.pgid, hardTimeoutAt: state.hardTimeoutAt }, { goalId: context.goalId, workItemId: context.workItemId, runId: context.runId });
        return this.withSpec(state, spec, outputDirectory);
      } catch (error) {
        if (child?.pid) {
          try { process.kill(-child.pid, "SIGKILL"); } catch {}
        }
        state.state = "FAILED";
        state.endedAt = now();
        state.reason = error.message;
        state.revision += 1;
        await atomicJson(join(directory, "state.json"), state);
        await atomicJson(join(directory, "result.json"), this.resultFromState(state));
        if (slot.jobId === id) {
          slot.jobId = null;
          slot.state = null;
          slot.revision += 1;
          await atomicJson(this.store.paths.processActive, slot);
        }
        await this.store.appendEvent("process.start_failed", { processId: id, error: error.message }, { goalId: context.goalId, workItemId: context.workItemId, runId: context.runId }).catch(() => {});
        throw error;
      } finally {
        await stdout?.close().catch(() => {});
        await stderr?.close().catch(() => {});
      }
    });
  }

  attachChild(processId, child) {
    this.children.set(processId, child);
    child.once("exit", (code, signal) => {
      const pending = this.finalizeExit(processId, code, signal).catch(() => {}).finally(() => this.finalizations.delete(processId));
      this.finalizations.set(processId, pending);
    });
  }

  async prepareGoalDeletion(goalId, processIds) {
    // Refuse unverifiable jobs before stopping even one process.
    const slot = await readJson(this.store.paths.processActive);
    if (slot.jobId) {
      const active = await this.store.readProcess(slot.jobId);
      invariant(active.goalId !== goalId || processIds.includes(slot.jobId), "GOAL_DELETE_UNSAFE", "Active Managed Process is missing from this Goal's cleanup inventory");
    }
    for (const id of processIds) {
      const state = await this.store.readProcess(id).catch(error => { if (error.code === "NOT_FOUND") return null; throw error; });
      if (!state) continue; // An interrupted cleanup may already have removed it.
      invariant(state.goalId === goalId, "GOAL_DELETE_UNSAFE", "Managed Process belongs to another Goal");
      invariant(state.state !== "NEEDS_REVIEW", "PROCESS_SLOT_NEEDS_REVIEW", "Managed Process identity is uncertain; deletion is refused");
      if (!TERMINAL.has(state.state)) {
        const identity = await processIdentity(state.pid);
        invariant(slot.jobId === id && identity && identity.startTimeTicks === state.processStartTime && identity.pgid === state.pgid,
          "PROCESS_SLOT_NEEDS_REVIEW", "Managed Process identity cannot be confirmed; deletion is refused");
      } else if (state.pid) {
        const identity = await processIdentity(state.pid);
        invariant(!identity || identity.startTimeTicks !== state.processStartTime, "GOAL_DELETE_BUSY", "A finished Managed Process still has a live process; deletion is refused");
      }
    }
    if (slot.jobId && processIds.includes(slot.jobId)) {
      await this.stop("Delete abandoned Goal and its owned files", { actor: "USER", expectedProcessId: slot.jobId });
    }
    for (const id of processIds) {
      await this.observations.get(id);
      await this.finalizations.get(id);
      this.cleanupTracking(id);
      const state = await this.store.readProcess(id).catch(error => { if (error.code === "NOT_FOUND") return null; throw error; });
      if (state?.pid) {
        const identity = await processIdentity(state.pid);
        invariant(!identity || identity.startTimeTicks !== state.processStartTime, "GOAL_DELETE_BUSY", "Managed Process has not exited yet; retry after it stops");
        if (!identity) await assertProcessGroupExited(state.pgid);
      }
    }
  }

  scheduleTimeout(processId, hardTimeoutAt) {
    const delay = Math.max(0, Date.parse(hardTimeoutAt) - Date.now());
    const timer = setTimeout(() => {
      this.stop("Managed Process reached its hard timeout", { actor: "HARD_TIMEOUT", finalState: "TIMED_OUT", expectedProcessId: processId }).catch(() => {});
    }, Math.min(delay, 2_147_483_647));
    timer.unref();
    this.timers.set(processId, timer);
  }

  scheduleMonitor(processId) {
    const existing = this.monitors.get(processId);
    if (existing) clearInterval(existing);
    const monitor = setInterval(() => {
      if (this.observations.has(processId)) return;
      const observation = this.observe(processId).catch(() => {}).finally(() => {
        if (this.observations.get(processId) === observation) this.observations.delete(processId);
      });
      this.observations.set(processId, observation);
    }, this.config.managedProcess.heartbeatIntervalMs);
    monitor.unref();
    this.monitors.set(processId, monitor);
  }

  async observe(processId) {
    const state = await this.store.readProcess(processId).catch(() => null);
    if (!state || TERMINAL.has(state.state) || state.state === "NEEDS_REVIEW") {
      this.cleanupTracking(processId);
      return;
    }
    const identity = await processIdentity(state.pid);
    if (identity && identity.startTimeTicks === state.processStartTime && identity.pgid === state.pgid) {
      await DirectoryLock.with(this.lockPath(), async () => {
        const current = await this.store.readProcess(processId);
        if (TERMINAL.has(current.state) || current.state === "NEEDS_REVIEW") return;
        current.lastHeartbeatAt = now();
        current.revision += 1;
        await atomicJson(join(this.jobDir(processId), "state.json"), current);
      });
      return;
    }
    // A locally spawned child has an authoritative exit event with its status.
    // Let that event win over this sampling race.
    if (!identity && this.children.has(processId)) return;
    await this.finalizeObservedLoss(processId, identity);
  }

  async finalizeObservedLoss(processId, observedIdentity) {
    let finished = null;
    await DirectoryLock.with(this.lockPath(), async () => {
      const slot = await readJson(this.store.paths.processActive);
      if (slot.jobId !== processId) { this.cleanupTracking(processId); return; }
      const state = await this.store.readProcess(processId);
      if (TERMINAL.has(state.state) || state.state === "NEEDS_REVIEW") { this.cleanupTracking(processId); return; }
      const identity = await processIdentity(state.pid);
      if (identity && identity.startTimeTicks === state.processStartTime && identity.pgid === state.pgid) return;
      if (identity || observedIdentity) {
        state.state = "NEEDS_REVIEW";
        state.reason = "PID, start time, or process group changed while monitoring the Managed Process";
        slot.state = "NEEDS_REVIEW";
      } else {
        state.state = "FAILED";
        state.endedAt = now();
        state.reason = "Recovered Managed Process exited without an observable exit status";
        await atomicJson(join(this.jobDir(processId), "result.json"), this.resultFromState(state));
        slot.jobId = null;
        slot.state = null;
      }
      state.revision += 1;
      slot.revision += 1;
      await atomicJson(join(this.jobDir(processId), "state.json"), state);
      await atomicJson(this.store.paths.processActive, slot);
      this.cleanupTracking(processId);
      finished = state;
    });
    if (!finished) return;
    await this.store.appendEvent(finished.state === "NEEDS_REVIEW" ? "process.recovery_required" : "process.finished", { processId, finalState: finished.state, reason: finished.reason }, { goalId: finished.goalId, workItemId: finished.createdByWorkItemId });
    const goal = await this.store.readGoal(finished.goalId, { internal: true }).catch(() => null);
    if (goal?.state === "ACTIVE") await this.store.enqueueJob({ type: "SUPERVISOR_REVIEW", goalId: finished.goalId, workItemId: finished.createdByWorkItemId, priority: goal.priority + 15, reason: `process:${processId}` });
  }

  async finalizeExit(processId, code, signal) {
    return DirectoryLock.with(this.lockPath(), async () => {
      const slot = await readJson(this.store.paths.processActive);
      const state = await this.store.readProcess(processId);
      if (TERMINAL.has(state.state)) return state;
      const finalState = code === 0 ? "EXITED" : "FAILED";
      state.state = finalState;
      state.exitCode = code;
      state.signal = signal;
      state.reason = code === 0 ? "Process exited normally" : `Process exited with code ${code ?? "null"}`;
      state.endedAt = now();
      state.revision += 1;
      await atomicJson(join(this.jobDir(processId), "state.json"), state);
      await atomicJson(join(this.jobDir(processId), "result.json"), this.resultFromState(state));
      if (slot.jobId === processId) {
        slot.jobId = null;
        slot.state = null;
        slot.revision += 1;
        await atomicJson(this.store.paths.processActive, slot);
      }
      this.cleanupTracking(processId);
      await this.store.appendEvent("process.finished", { processId, finalState, exitCode: code, signal }, { goalId: state.goalId, workItemId: state.createdByWorkItemId });
      const goal = await this.store.readGoal(state.goalId, { internal: true });
      if (goal.state === "ACTIVE") await this.store.enqueueJob({ type: "SUPERVISOR_REVIEW", goalId: state.goalId, workItemId: state.createdByWorkItemId, priority: goal.priority + 15, reason: `process:${processId}` });
      return state;
    });
  }

  async stop(reason, context = {}) {
    return DirectoryLock.with(this.lockPath(), async () => {
      const slot = await readJson(this.store.paths.processActive);
      if (!slot.jobId) throw new PiWorkError("NOT_FOUND", "The Managed Process Slot is empty");
      if (context.expectedRevision !== undefined && slot.revision !== context.expectedRevision) {
        throw new PiWorkError("REVISION_CONFLICT", "Managed Process Slot revision changed", { retryable: true });
      }
      if (context.expectedProcessId && slot.jobId !== context.expectedProcessId) return null;
      const state = await this.store.readProcess(slot.jobId);
      invariant(!TERMINAL.has(state.state), "REVISION_CONFLICT", "Managed Process is already finished");
      if (context.actor === "SUPERVISOR") invariant(context.goalId === state.goalId, "PERMISSION_DENIED", "A Supervisor cannot stop another Goal's Managed Process");
      await this.store.appendEvent("process.stop_requested", { processId: state.id, actor: context.actor ?? "USER", reason }, { goalId: state.goalId, workItemId: state.createdByWorkItemId });
      state.state = "STOPPING";
      state.revision += 1;
      slot.state = "STOPPING";
      slot.revision += 1;
      await atomicJson(join(this.jobDir(state.id), "state.json"), state);
      await atomicJson(this.store.paths.processActive, slot);
      const identity = await processIdentity(state.pid);
      if (!identity || identity.startTimeTicks !== state.processStartTime || identity.pgid !== state.pgid) {
        state.state = "NEEDS_REVIEW";
        state.reason = "Process identity changed before stop";
        state.revision += 1;
        slot.state = "NEEDS_REVIEW";
        slot.revision += 1;
        await atomicJson(join(this.jobDir(state.id), "state.json"), state);
        await atomicJson(this.store.paths.processActive, slot);
        await this.store.appendEvent("process.recovery_required", { processId: state.id, reason: state.reason }, { goalId: state.goalId, workItemId: state.createdByWorkItemId });
        throw new PiWorkError("PROCESS_SLOT_NEEDS_REVIEW", state.reason);
      }
      try { process.kill(-state.pgid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
      const deadline = Date.now() + this.config.managedProcess.stopGraceSeconds * 1000;
      while (Date.now() < deadline && await processIdentity(state.pid)) await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
      if (await processIdentity(state.pid)) {
        try { process.kill(-state.pgid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
      }
      const finalState = context.finalState ?? "STOPPED";
      state.state = finalState;
      state.endedAt = now();
      state.reason = reason;
      state.signal = "SIGTERM";
      state.revision += 1;
      await atomicJson(join(this.jobDir(state.id), "state.json"), state);
      await atomicJson(join(this.jobDir(state.id), "result.json"), this.resultFromState(state));
      slot.jobId = null;
      slot.state = null;
      slot.revision += 1;
      await atomicJson(this.store.paths.processActive, slot);
      this.cleanupTracking(state.id);
      await this.store.appendEvent(finalState === "TIMED_OUT" ? "process.timed_out" : "process.finished", { processId: state.id, finalState, reason }, { goalId: state.goalId, workItemId: state.createdByWorkItemId });
      const goal = await this.store.readGoal(state.goalId, { internal: true });
      if (goal.state === "ACTIVE") await this.store.enqueueJob({ type: "SUPERVISOR_REVIEW", goalId: state.goalId, workItemId: state.createdByWorkItemId, priority: goal.priority + 15, reason: `process:${state.id}` });
      return this.get(state.id);
    });
  }

  cleanupTracking(processId) {
    this.children.delete(processId);
    const timer = this.timers.get(processId);
    if (timer) clearTimeout(timer);
    this.timers.delete(processId);
    const monitor = this.monitors.get(processId);
    if (monitor) clearInterval(monitor);
    this.monitors.delete(processId);
  }

  resultFromState(state) {
    return {
      finalState: state.state,
      exitCode: state.exitCode,
      signal: state.signal,
      endedAt: state.endedAt,
      runtimeSeconds: Math.max(0, Math.floor((Date.parse(state.endedAt) - Date.parse(state.startedAt)) / 1000)),
      reason: state.reason,
      artifactContextIds: [],
    };
  }

  withSpec(state, spec, outputDirectory) {
    return {
      ...this.store.processSummary(state),
      spec: { argv: spec.argv, cwd: spec.cwd, purpose: spec.purpose, hardTimeoutSeconds: spec.hardTimeoutSeconds },
      outputDir: outputDirectory,
      pid: state.pid,
      processGroupId: state.pgid,
      processStartTime: state.processStartTime,
      lastHeartbeatAt: state.lastHeartbeatAt,
      result: TERMINAL.has(state.state) ? this.resultFromState(state) : null,
    };
  }

  async get(processId) {
    const state = await this.store.readProcess(processId);
    const spec = await readJson(join(this.jobDir(processId), "spec.json"));
    return this.withSpec(state, spec, join(this.jobDir(processId), "artifacts"));
  }

  async list() {
    return { items: await this.store.listProcesses() };
  }

  async log(input = {}, context = {}) {
    const slot = await this.store.processSlot();
    const processId = input.processId ?? slot.job?.id;
    if (!processId) throw new PiWorkError("NOT_FOUND", "No Managed Process is selected");
    const job = await this.store.readProcess(processId);
    if (context.goalId) invariant(job.goalId === context.goalId, "PERMISSION_DENIED", "Managed Process belongs to another Goal");
    const stream = input.stream === "stderr" ? "stderr" : "stdout";
    const tailLines = Math.min(Math.max(Number(input.tailLines ?? 200), 1), 5000);
    const maxBytes = Math.min(Math.max(Number(input.maxBytes ?? this.config.managedProcess.maxLogReadBytes), 1), this.config.managedProcess.maxLogReadBytes);
    const path = join(this.jobDir(processId), `${stream}.log`);
    const metadata = await stat(path).catch(() => ({ size: 0 }));
    const handle = await open(path, "r").catch(() => null);
    if (!handle) return { processId, stream, content: "", truncated: false, returnedBytes: 0, contextRefId: null };
    try {
      const start = Math.max(0, metadata.size - maxBytes);
      const buffer = Buffer.alloc(metadata.size - start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      let content = buffer.subarray(0, bytesRead).toString("utf8");
      if (start > 0) content = content.slice(content.indexOf("\n") + 1);
      const lines = content.split("\n");
      content = lines.slice(-tailLines - 1).join("\n");
      const truncated = start > 0 || lines.length > tailLines + 1;
      let contextRefId = null;
      if (Buffer.byteLength(content) > this.config.context.objectizeToolOutputAfterBytes) {
        const ref = await this.store.createContext(job.goalId, { workItemId: job.createdByWorkItemId, kind: "PROCESS_LOG", title: `${processId} ${stream} tail`, summary: `${stream} tail, ${Buffer.byteLength(content)} bytes`, content, source: { processId, stream } });
        contextRefId = ref.id;
      }
      return { processId, stream, content, truncated, returnedBytes: Buffer.byteLength(content), contextRefId };
    } finally {
      await handle.close();
    }
  }

  async recover() {
    return DirectoryLock.with(this.lockPath(), async () => {
      const slot = await readJson(this.store.paths.processActive);
      if (!slot.jobId) return { occupied: false };
      const state = await this.store.readProcess(slot.jobId).catch(() => null);
      if (!state) {
        slot.state = "NEEDS_REVIEW";
        slot.revision += 1;
        await atomicJson(this.store.paths.processActive, slot);
        return { occupied: true, needsReview: true };
      }
      const identity = await processIdentity(state.pid);
      if (identity && identity.startTimeTicks === state.processStartTime && identity.pgid === state.pgid) {
        state.state = "RUNNING";
        state.lastHeartbeatAt = now();
        state.revision += 1;
        slot.state = "RUNNING";
        slot.revision += 1;
        await atomicJson(join(this.jobDir(state.id), "state.json"), state);
        await atomicJson(this.store.paths.processActive, slot);
        this.scheduleTimeout(state.id, state.hardTimeoutAt);
        this.scheduleMonitor(state.id);
        return { occupied: true, recovered: true, processId: state.id };
      }
      if (!identity) {
        state.state = state.exitCode === 0 ? "EXITED" : "FAILED";
        state.endedAt = now();
        state.reason = "Process was not running when the controller recovered";
        state.revision += 1;
        await atomicJson(join(this.jobDir(state.id), "state.json"), state);
        await atomicJson(join(this.jobDir(state.id), "result.json"), this.resultFromState(state));
        slot.jobId = null;
        slot.state = null;
        slot.revision += 1;
        await atomicJson(this.store.paths.processActive, slot);
        return { occupied: false, completedDuringRestart: true, processId: state.id };
      }
      state.state = "NEEDS_REVIEW";
      state.reason = "PID, start time, or process group does not match the recorded Managed Process";
      state.revision += 1;
      slot.state = "NEEDS_REVIEW";
      slot.revision += 1;
      await atomicJson(join(this.jobDir(state.id), "state.json"), state);
      await atomicJson(this.store.paths.processActive, slot);
      await this.store.appendEvent("process.recovery_required", { processId: state.id, reason: state.reason }, { goalId: state.goalId, workItemId: state.createdByWorkItemId });
      return { occupied: true, needsReview: true, processId: state.id };
    });
  }

  async close(options = {}) {
    // Stop periodic writers first and drain an observation that may already be
    // inside a state transaction. Callers can then safely remove the state tree.
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const monitor of this.monitors.values()) clearInterval(monitor);
    this.monitors.clear();
    await Promise.allSettled([...this.observations.values()]);
    this.observations.clear();
    if (options.stopActive) {
      const slot = await this.store.processSlot();
      if (slot.occupied) await this.stop("Controller shutdown requested Managed Process cleanup", { actor: "USER" });
    }
  }
}
