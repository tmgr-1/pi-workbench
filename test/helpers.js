import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/core/config.js";

export async function fixture(options = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-workbench-test-"));
  const workspace = join(root, "workspaces", "workspace");
  await mkdir(workspace, { recursive: true });
  const environment = {
    HOME: root,
    PI_WORK_DATA_DIR: join(root, "data"),
    PI_WORK_STATE_DIR: join(root, "state"),
    PI_WORK_CACHE_DIR: join(root, "cache"),
    PI_WORK_WORKSPACE_ROOT: join(root, "workspaces"),
    PI_WORK_TOKEN_FILE: join(root, "config", "token"),
    PI_WORK_PORT: String(options.port ?? 43117),
    PI_WORK_PI_EXECUTABLE: options.piExecutable ?? process.execPath,
  };
  const config = await loadConfig({ environment });
  config.browser.enabled = options.browser ?? false;
  config.pi.model = options.model ?? "mock-model";
  config.pi.requiredVersion = options.piVersion ?? config.pi.requiredVersion;
  config.scheduler.pollIntervalMs = 10;
  config.scheduler.heartbeatIntervalMs = 20;
  config.pi.stopGraceMs = 250;
  config.worker.defaultBudget.timeLimitSeconds = 5;
  config.sandbox.limits.commandTimeoutMs = 2000;
  return {
    root,
    workspace,
    config,
    async cleanup() { await rm(root, { recursive: true, force: true }); },
  };
}

export const CORE_GOAL = `# Core Goal\n\n## Outcome\n\nDeliver a verified local result.\n\n## Constraints\n\n- Remain inside the workspace.\n\n## Acceptance\n\n- Tests pass.\n`;

export function brief(directionId, overrides = {}) {
  return {
    schemaVersion: 3,
    role: "IMPLEMENTER",
    purpose: "Implement one bounded change",
    directionId,
    scope: ["workspace files"],
    exclusions: ["external systems"],
    localExitCriteria: ["result is verified"],
    returnContract: ["submit a Handoff"],
    contextRefs: [],
    requestedCapabilities: [],
    allowManagedProcessStart: false,
    processStartConstraints: null,
    budgetHint: {},
    ...overrides,
  };
}

export function handoff(overrides = {}) {
  return {
    outcome: "LOCAL_OBJECTIVE_REACHED",
    progressSummary: "The bounded work completed.",
    findings: [{ claim: "The result was verified", status: "OBSERVED", confidence: "HIGH", evidenceRefs: [] }],
    evidenceRefs: [],
    failedAttempts: [],
    blockers: [],
    uncertainties: [],
    pendingApprovalIds: [],
    managedProcessId: null,
    artifactRefs: [],
    workspaceBefore: {},
    workspaceAfter: {},
    sideEffects: [],
    resourcesToClean: [],
    resourceUsage: { turns: 1, toolCalls: 1 },
    ...overrides,
  };
}
