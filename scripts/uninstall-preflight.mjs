import { createInterface } from "node:readline/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scanPiWorkProcesses } from "./process-scan.mjs";
import { loadConfig } from "../src/core/config.js";
import { readJson } from "../src/core/fs.js";
import { LocalApiClient } from "../src/cli/http-client.js";
import { stopService } from "../src/cli/stop-service.js";

async function approve(question, explicit, hint) {
  if (explicit) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(`${question}\nNo interactive terminal: rerun with ${hint} only after approving the safe stop. --yes alone does not authorize stopping services.`);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(`${question} [y/N] `);
    if (!/^(y|yes)$/i.test(answer.trim())) throw new Error("Canceled; no service was stopped and no package was removed");
  } finally { prompt.close(); }
}

export async function prepareUninstall(options, dependencies = {}) {
  const scan = dependencies.scan ?? scanPiWorkProcesses;
  const processes = (await scan(options.packageRoot)).filter((entry) => entry.pid !== options.ignoredPid);
  const otherCommands = processes.filter((entry) => entry.type === "cli" && entry.command !== "serve");
  if (otherCommands.length) throw new Error(`Uninstall refused: another Pi Workbench process uses this package: ${otherCommands.map((entry) => `PID ${entry.pid} (${entry.command})`).join(", ")}. Exit these CLI/TUI sessions first; they will not be force-killed.`);
  const plans = [];
  for (const entry of processes.filter((item) => item.type === "cli")) {
    const config = await (dependencies.loadConfig ?? loadConfig)({ path: entry.configPath ? resolve(entry.cwd, entry.configPath) : undefined, environment: entry.configurationEnvironment });
    const runtime = await (dependencies.readJson ?? readJson)(join(config.paths.stateDir, "service.json"), null);
    if (runtime?.pid !== entry.pid || String(runtime.processStartTime) !== String(entry.startTimeTicks)) throw new Error(`Uninstall refused: cannot verify service PID ${entry.pid}. Stop it using its original configuration before uninstalling.`);
    const client = dependencies.clientFor ? dependencies.clientFor(config) : new LocalApiClient(config);
    const slot = await client.get("/api/v1/process");
    plans.push({ entry, config, client, slot });
  }
  const orphans = processes.filter((entry) => entry.type === "managed-process" && !plans.some((plan) => resolve(plan.config.paths.stateDir) === resolve(entry.stateDir ?? "/")));
  if (orphans.length) throw new Error(`Managed Process is active without a verified service: ${orphans.map((entry) => entry.managedProcessId).join(", ")}. Start its original service and safely stop the process first.`);
  // Gather and validate every target and approval before stopping any service.
  // This also handles multiple instances with environment-based state overrides.
  const hasManagedProcess = plans.some((plan) => plan.slot.occupied);
  if (hasManagedProcess) await (dependencies.approve ?? approve)("Managed Process is active. Safely stop the managed process(es) before uninstalling?", options.stopProcess, "--stop-process");
  if (plans.length) await (dependencies.approve ?? approve)(`Pi Workbench is in use by ${plans.length} service(s), PID ${plans.map((plan) => plan.entry.pid).join(", ")}. Safely stop all listed services and abort current AI runs before uninstalling?`, options.stopService || options.stopProcess, "--stop-service");
  for (const plan of plans) {
    const stopped = await (dependencies.stop ?? stopService)(plan.config, plan.client, { "stop-process": Boolean(options.stopProcess || hasManagedProcess) });
    if (!stopped.stopped) throw new Error(`Uninstall refused: service PID ${plan.entry.pid} was not safely stopped (${stopped.reason})`);
  }
  return { stoppedServices: plans.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [packageRoot, ignoredPid, ...flags] = process.argv.slice(2);
  try {
    if (!packageRoot) throw new Error("Missing package root");
    const result = await prepareUninstall({ packageRoot, ignoredPid: Number(ignoredPid), stopService: flags.includes("--stop-service"), stopProcess: flags.includes("--stop-process") });
    if (result.stoppedServices) process.stdout.write(`Safely stopped ${result.stoppedServices} Pi Workbench service(s).\n`);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
