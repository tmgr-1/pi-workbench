import { readFile, readdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DirectoryLock, atomicJson, atomicWrite, readJson } from "../core/fs.js";
import { PiWorkError, invariant } from "../core/errors.js";
import { verifyOwnedDirectory } from "../core/owned-directory.js";
import { assertNoDirectoryUsers, assertRealPath, containsPath, inspectRemoval, mountPoints, removeInspected } from "../core/safe-removal.js";

const ID = /^[a-z]+_[0-9A-Z]{10,64}$/;
const RUN = /^run_[0-9A-Z]{10,64}$/;
const PROCESS = /^process_[0-9A-Z]{10,64}$/;
const INDEX_KINDS = ["work-items", "contexts", "approvals", "processes"];
const entries = async path => readdir(path, { withFileTypes: true }).catch(error => { if (error.code === "ENOENT") return []; throw error; });

function references(value, ids) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(item => references(item, ids));
  return Object.entries(value).some(([name, item]) =>
    ["id", "goalId", "workItemId", "contextId", "runId", "processId"].includes(name) && typeof item === "string" && ids.has(item)
    || references(item, ids));
}

export class GoalCleanup {
  constructor(config, { store, processManager, scheduler, idempotency, contextManager, hasPendingTools }) {
    Object.assign(this, { config, store, processManager, scheduler, idempotency, contextManager, hasPendingTools });
  }

  async assertAbandoned(goalId, expectedRevision) {
    const goal = await this.store.readGoal(goalId, { internal: true });
    invariant(goal.state === "ABANDONED", "GOAL_NOT_ABANDONED", "请先放弃该目标。只有已放弃的目标才能删除。", { details: { state: goal.state } });
    if (expectedRevision !== undefined) invariant(goal.revision === expectedRevision, "REVISION_CONFLICT", "Goal revision changed; refresh before deleting");
    return goal;
  }

  async assertIdle(goalId) {
    const run = await this.store.activeAgentRun();
    const queue = await this.store.readQueue();
    invariant(run?.goalId !== goalId && this.scheduler?.current?.goalId !== goalId && !this.hasPendingTools?.(goalId) && !queue.jobs.some(job => job.goalId === goalId && job.state === "RUNNING"),
      "GOAL_DELETE_BUSY", "The abandoned Goal is still stopping; wait for its Agent Run and scheduler job to exit before deleting");
  }

  async inventory(goal) {
    const goalDir = this.store.goalDir(goal.id);
    const ownedIds = new Set([goal.id]);
    const runs = new Set();
    for (const event of await this.store.readEvents({ goalId: goal.id, limit: Infinity })) {
      if (event.goalId === goal.id && RUN.test(event.runId)) runs.add(event.runId);
    }
    for (const item of await this.store.listWorkItems(goal.id)) if (RUN.test(item.runId)) runs.add(item.runId);
    for (const entry of await entries(join(goalDir, "runs"))) {
      if (entry.isFile() && RUN.test(entry.name.slice(0, -5)) && entry.name.endsWith(".json")) {
        const run = await readJson(join(goalDir, "runs", entry.name));
        invariant(run.goalId === goal.id && `${run.id}.json` === entry.name, "GOAL_DELETE_UNSAFE", "Run ownership is inconsistent");
        runs.add(run.id);
      }
    }
    const indexes = [];
    for (const kind of INDEX_KINDS) {
      const directory = join(this.store.paths.indexes, kind);
      await assertRealPath(directory);
      for (const entry of await entries(directory)) {
        if (!entry.name.endsWith(".json")) continue;
        const path = join(directory, entry.name);
        await assertRealPath(path);
        const index = await readJson(path);
        if (index.goalId !== goal.id) continue;
        invariant(ID.test(entry.name.slice(0, -5)), "GOAL_DELETE_UNSAFE", "Invalid owned index identifier");
        indexes.push(path);
        ownedIds.add(entry.name.slice(0, -5));
      }
    }
    const processes = [];
    const jobs = join(this.store.paths.process, "jobs");
    await assertRealPath(jobs);
    for (const entry of await entries(jobs)) {
      if (!entry.isDirectory()) {
        invariant(!entry.isSymbolicLink(), "GOAL_DELETE_UNSAFE", "Managed Process directory contains an unverifiable link");
        continue;
      }
      await assertRealPath(join(jobs, entry.name, "state.json"));
      const state = await readJson(join(jobs, entry.name, "state.json"), null);
      if (ownedIds.has(entry.name)) invariant(state?.goalId === goal.id, "GOAL_DELETE_UNSAFE", "Owned Process index and state disagree");
      if (state?.goalId !== goal.id) continue;
      invariant(PROCESS.test(entry.name) && state.id === entry.name, "GOAL_DELETE_UNSAFE", "Managed Process ownership is inconsistent");
      await assertRealPath(join(jobs, entry.name, "spec.json"));
      const spec = await readJson(join(jobs, entry.name, "spec.json"));
      invariant(spec.goalId === goal.id && spec.id === state.id, "GOAL_DELETE_UNSAFE", "Managed Process spec ownership is inconsistent");
      processes.push(state.id);
      ownedIds.add(state.id);
    }
    // Browser profiles also identify old Supervisor/Worker Runs whose temporary
    // files survived an interrupted shutdown. No new marker is required to upgrade.
    const profile = join(this.config.browser.profileRoot, goal.id);
    await assertRealPath(profile);
    for (const item of await entries(profile)) {
      if (!item.isDirectory()) continue;
      for (const run of await entries(join(profile, item.name))) if (run.isDirectory() && RUN.test(run.name)) runs.add(run.name);
    }
    for (const run of runs) ownedIds.add(run);
    return { goalDir, ownedIds: [...ownedIds], runs: [...runs], processes, indexes };
  }

  paths(goal, inventory) {
    for (const id of inventory.runs) invariant(RUN.test(id), "GOAL_DELETE_UNSAFE", "Invalid cleanup Run identifier");
    for (const id of inventory.processes) invariant(PROCESS.test(id), "GOAL_DELETE_UNSAFE", "Invalid cleanup Process identifier");
    return [
      goal.workspace,
      join(this.config.browser.profileRoot, goal.id),
      ...inventory.runs.map(id => join(this.config.paths.stateDir, "tmp", id)),
      ...inventory.processes.flatMap(id => [join(this.store.paths.process, "jobs", id), join(this.config.paths.stateDir, "tmp", id)]),
      this.store.goalDir(goal.id),
    ];
  }

  async preflight(goal, inventory) {
    const config = this.config;
    await assertRealPath(goal.workspace);
    invariant(goal.workspace !== resolve(config.paths.workspaceRoot) && containsPath(resolve(config.paths.workspaceRoot), goal.workspace), "GOAL_DELETE_UNSAFE", "Goal workspace must be a strict child of workspaceRoot");
    await this.store.assertExclusiveGoalWorkspace(goal.id);
    for (const [kind, path] of [["data", config.paths.dataDir], ["state", config.paths.stateDir], ["cache", config.paths.cacheDir]]) {
      await assertRealPath(resolve(path));
      await verifyOwnedDirectory(path, kind);
    }
    const protectedPaths = [config.paths.dataDir, config.paths.stateDir, config.paths.cacheDir, config.service.tokenFile, config.meta.configPath, config.meta.projectRoot].filter(Boolean).map(path => resolve(path));
    invariant(!protectedPaths.some(path => containsPath(goal.workspace, path) || containsPath(path, goal.workspace)), "GOAL_DELETE_UNSAFE", "Goal workspace overlaps system configuration or installation files");
    const paths = this.paths(goal, inventory);
    for (const path of paths) invariant(!protectedPaths.some(protectedPath => containsPath(path, protectedPath)), "GOAL_DELETE_UNSAFE", "Cleanup target contains system configuration or installation files", { details: { path } });
    for (const path of [this.store.paths.events, this.store.paths.queue, this.store.paths.system, this.store.paths.processActive, this.store.paths.activeRun, this.idempotency.root]) await assertRealPath(path);
    // Validate shared records before touching project content, not halfway
    // through cleanup. Unknown but valid cache entries are simply preserved.
    for (const entry of await entries(this.idempotency.root)) {
      if (!/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      const path = join(this.idempotency.root, entry.name);
      await assertRealPath(path);
      await readJson(path);
    }
    await this.store.readEvents({ limit: Infinity });
    // A custom browser root must not alias the Goal, process, index or scheduler trees.
    const profile = paths[1];
    invariant(containsPath(resolve(config.paths.dataDir), profile) && ![this.store.paths.goals, this.store.paths.process, this.store.paths.indexes, this.store.paths.scheduler].some(path => containsPath(path, profile) || containsPath(profile, path)), "GOAL_DELETE_UNSAFE", "Browser profile directory overlaps internal state");
    for (const other of await this.store.listGoals()) {
      if (other.id === goal.id) continue;
      for (const event of await this.store.readEvents({ goalId: other.id, limit: Infinity })) {
        invariant(!event.runId || !inventory.runs.includes(event.runId), "GOAL_DELETE_UNSAFE", "A Run directory is claimed by another Goal");
      }
      for (const item of await this.store.listWorkItems(other.id)) invariant(!inventory.runs.includes(item.runId), "GOAL_DELETE_UNSAFE", "A Run directory is claimed by another Work Item");
      for (const entry of await entries(join(this.store.goalDir(other.id), "runs"))) invariant(!inventory.runs.includes(entry.name.slice(0, -5)), "GOAL_DELETE_UNSAFE", "A Run directory is registered to another Goal");
    }
    const mounts = await mountPoints();
    const targets = [];
    for (const path of paths) targets.push(await inspectRemoval(path, mounts));
    return targets;
  }

  async delete(goalId, expectedRevision) {
    // Check state before revision/confirmation checks: an active target must
    // always get the explicit "abandon first" response, including direct API use.
    await this.assertAbandoned(goalId);
    return DirectoryLock.with(join(this.store.paths.locks, "workspace-claims.lock"), async () => {
      const goal = await this.assertAbandoned(goalId, expectedRevision);
      await this.assertIdle(goalId);
      const journalPath = this.store.deletionPath(goalId);
      await assertRealPath(journalPath);
      const previous = await readJson(journalPath, null);
      const inventory = previous?.inventory ?? await this.inventory(goal);
      invariant(!previous || previous.goalId === goalId && previous.workspace === goal.workspace && previous.schemaVersion === 1, "GOAL_DELETE_UNSAFE", "Cleanup journal does not match this Goal");
      const targets = await this.preflight(goal, inventory);
      if (previous) {
        invariant(JSON.stringify(previous.targets.map(target => target.path)) === JSON.stringify(targets.map(target => target.path)), "GOAL_DELETE_UNSAFE", "Cleanup locations changed since the previous attempt");
        for (let i = 0; i < targets.length; i += 1) {
          const current = targets[i].identity, old = previous.targets[i].identity;
          invariant(!current || !previous.completedPaths?.includes(targets[i].path) && old && current.dev === old.dev && current.ino === old.ino && current.birthtimeMs === old.birthtimeMs,
            "GOAL_DELETE_UNSAFE", "A cleanup directory was replaced since the previous attempt", { details: { path: targets[i].path } });
        }
      }
      // Validate every location before stopping any job or deleting any content.
      await this.processManager.prepareGoalDeletion(goalId, inventory.processes);
      await this.assertIdle(goalId);
      await assertNoDirectoryUsers(targets.map(target => target.path));
      const journal = previous ?? { schemaVersion: 1, goalId, goal, workspace: goal.workspace, inventory, targets, completedPaths: [] };
      journal.completedPaths ??= [];
      await atomicJson(journalPath, journal);
      try {
        for (const target of journal.targets.slice(0, -1)) {
          if (journal.completedPaths.includes(target.path)) {
            invariant(!(await inspectRemoval(target.path)).identity, "GOAL_DELETE_UNSAFE", "A completed cleanup path was recreated; refusing to delete new content", { details: { path: target.path } });
            continue;
          }
          await removeInspected(target);
          journal.completedPaths.push(target.path);
          await atomicJson(journalPath, journal);
        }
        await this.removeSharedRecords(goalId, inventory);
        await removeInspected(journal.targets.at(-1));
        await unlink(journalPath);
      } catch (error) {
        if (error instanceof PiWorkError) throw error;
        throw new PiWorkError("GOAL_DELETE_FAILED", "Cleanup stopped before completion. The abandoned Goal is retained; retry after resolving the error.", { cause: error, details: { reason: error.message } });
      }
      // Deliberately no scoped event: do not recreate the deleted Goal directory.
      for (const runId of inventory.runs) this.contextManager?.clearRun?.(runId);
      await this.store.appendEvent("goal.deleted", { deletedGoalId: goalId });
      return { deleted: true, goalId, externalFilesPreserved: true };
    }, { timeoutMs: 30000 });
  }

  async removeSharedRecords(goalId, inventory) {
    const ids = new Set(inventory.ownedIds);
    for (const kind of INDEX_KINDS) {
      for (const entry of await entries(join(this.store.paths.indexes, kind))) {
        if (!entry.name.endsWith(".json")) continue;
        const path = join(this.store.paths.indexes, kind, entry.name);
        await assertRealPath(path);
        if ((await readJson(path)).goalId === goalId) await unlink(path);
      }
    }
    // Old idempotency records have no scope field; use structured IDs in their
    // results, not substring searches or filenames supplied by the model.
    for (const entry of await entries(this.idempotency.root)) {
      if (!/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      const path = join(this.idempotency.root, entry.name);
      await assertRealPath(path);
      const record = await readJson(path);
      const owned = Array.isArray(record.goalIds) ? record.goalIds.includes(goalId) : references(record.result, ids);
      if (owned) await unlink(path);
    }
    await DirectoryLock.with(join(this.store.paths.locks, "queue.lock"), async () => {
      const queue = await this.store.readQueue();
      queue.jobs = queue.jobs.filter(job => job.goalId !== goalId);
      if (queue.lastGoalId === goalId) { queue.lastGoalId = null; queue.consecutiveGoalRuns = 0; }
      queue.revision += 1;
      await atomicJson(this.store.paths.queue, queue);
    });
    await DirectoryLock.with(join(this.store.paths.locks, "events.lock"), async () => {
      const source = await readFile(this.store.paths.events, "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; });
      const lines = source.split("\n").filter(Boolean).filter(line => JSON.parse(line).goalId !== goalId);
      await atomicWrite(this.store.paths.events, lines.length ? `${lines.join("\n")}\n` : "");
    });
  }
}
