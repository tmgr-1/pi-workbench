import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, readFile, stat, statfs } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join } from "node:path";
import { StateStore } from "../store/state-store.js";
import { SandboxAdapter } from "../sandbox/sandbox-adapter.js";
import { PiAdapter } from "../pi/pi-adapter.js";

const execFileAsync = promisify(execFile);

function result(id, status, message, details = {}) {
  return { id, status, message, details };
}

async function check(id, callback, options = {}) {
  try {
    const value = await callback();
    return result(id, options.successStatus ?? "PASS", options.message ?? "Available", value ?? {});
  } catch (error) {
    return result(id, options.optional ? "WARN" : "FAIL", error.message, { code: error.code ?? null });
  }
}

export async function runDoctor(config, options = {}) {
  const store = options.store ?? new StateStore(config);
  const sandbox = options.sandbox ?? new SandboxAdapter(config);
  const pi = options.pi ?? new PiAdapter(config);
  await store.initialize();
  const checks = [];

  checks.push(result("node", process.versions.node.startsWith("24.") ? "PASS" : "FAIL", `Node ${process.versions.node}`, { required: ">=24 <25" }));
  checks.push(await check("npm", async () => {
    const { stdout } = await execFileAsync("npm", ["--version"], { timeout: 5000 });
    return { version: stdout.trim() };
  }));
  checks.push(await check("lockfile", async () => {
    let path = "package-lock.json";
    try { await access(join(config.meta.projectRoot, path), constants.R_OK); }
    catch { path = "npm-shrinkwrap.json"; await access(join(config.meta.projectRoot, path), constants.R_OK); }
    return { path };
  }));
  checks.push(await check("pi-version", async () => {
    const version = await pi.version();
    if (version !== config.pi.requiredVersion) throw new Error(`Expected ${config.pi.requiredVersion}; found ${version}`);
    return { package: config.pi.packageName, version, executable: config.pi.executable };
  }));

  if (!options.quick) {
    checks.push(await check("resource-limits", async () => {
      await access("/usr/bin/prlimit", constants.X_OK);
      return { executable: "/usr/bin/prlimit" };
    }));
    checks.push(await check("pi-rpc-extension", async () => {
      const report = await pi.probe();
      const required = ["rpc", "contextHook", "autoCompaction", "disableAutoCompaction", "steer", "followUp", "abort", "sessionResume", "toolOverride", "roleToolProfiles"];
      const missing = required.filter((name) => !report.capabilities[name]);
      if (missing.length) throw new Error(`Missing Pi capabilities: ${missing.join(", ")}`);
      return report;
    }));
    checks.push(await check("sandbox", () => sandbox.probe()));
    checks.push(await check("sandbox-mounts", async () => {
      const temporary = join(config.paths.stateDir, "tmp", `doctor-${process.pid}`);
      const probe = await sandbox.run(["/bin/sh", "-c", "test -w . && test ! -e /home/pi-work/.ssh && test ! -S /run/docker.sock && printf mounted"], {
        workspace: config.paths.workspaceRoot,
        workspaceWritable: true,
        cwd: config.paths.workspaceRoot,
        temporary,
        network: false,
        runtimePaths: [dirname(process.execPath)],
        timeoutMs: 5000,
      });
      if (probe.exitCode !== 0 || probe.stdout !== "mounted") throw new Error(`Sandbox mount probe failed: ${probe.stderr.slice(0, 300)}`);
      return { isolated: true };
    }));
  } else {
    checks.push(result("resource-limits", "WARN", "Skipped by --quick"));
    checks.push(result("pi-rpc-extension", "WARN", "Skipped by --quick"));
    checks.push(result("sandbox", "WARN", "Skipped by --quick"));
    checks.push(result("sandbox-mounts", "WARN", "Skipped by --quick"));
  }

  checks.push(await check("browser", async () => {
    if (!config.browser.enabled) return { enabled: false };
    const candidates = config.browser.executable === "auto" ? ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"] : [config.browser.executable];
    let executable = null;
    for (const candidate of candidates) {
      try { await access(candidate, constants.X_OK); executable = candidate; break; } catch {}
    }
    if (!executable) throw new Error("Chrome/Chromium was not found");
    const { stdout } = await execFileAsync(executable, ["--version"], { timeout: 5000 });
    return { executable, version: stdout.trim() };
  }, { optional: true }));
  checks.push(await check("token", async () => {
    const metadata = await stat(config.service.tokenFile);
    if ((metadata.mode & 0o077) !== 0) throw new Error("API token permissions must be 0600");
    return { permissions: (metadata.mode & 0o777).toString(8) };
  }));
  checks.push(await check("state-repair", async () => ({ repaired: await store.repair() })));
  checks.push(await check("agent-slot-policy", async () => {
    if (config.scheduler.maxActiveAgentRuns !== 1 || config.scheduler.maxActiveWorkers !== 1) throw new Error("Single-Agent policy is not active");
    return { maxActiveAgentRuns: 1, maxActiveWorkers: 1 };
  }));
  checks.push(await check("core-goal-gates", async () => {
    const source = await readFile(join(config.meta.projectRoot, "src", "store", "state-store.js"), "utf8");
    if (!source.includes("CORE_GOAL_NOT_READ") || !source.includes("CORE_GOAL_REVISION_CHANGED")) throw new Error("Core Goal gates are missing");
    return { readGate: true, revisionGate: true };
  }));
  checks.push(await check("disk", async () => {
    const fs = await statfs(config.paths.dataDir);
    const freeBytes = Number(fs.bavail) * Number(fs.bsize);
    if (freeBytes < 256 * 1024 * 1024) throw new Error("Less than 256 MiB is available for state");
    return { freeBytes };
  }));

  const report = {
    schemaVersion: 1,
    version: "0.3.1",
    generatedAt: new Date().toISOString(),
    overall: checks.some((item) => item.status === "FAIL") ? "FAIL" : checks.some((item) => item.status === "WARN") ? "WARN" : "PASS",
    checks,
  };
  return report;
}

export function formatDoctor(report) {
  const lines = report.checks.map((item) => `${item.status.padEnd(4)}  ${item.id.padEnd(22)} ${item.message}`);
  return [`Pi Workbench doctor: ${report.overall}`, ...lines].join("\n");
}
