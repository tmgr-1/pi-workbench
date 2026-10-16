#!/usr/bin/env node
import { readFile, readlink, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

function beneath(root, candidate) {
  const relation = relative(root, candidate);
  return relation === "" || relation !== ".." && !relation.startsWith(`..${sep}`) && !isAbsolute(relation);
}

function startTimeFromStat(raw) {
  const closing = raw.lastIndexOf(")");
  if (closing < 0) return null;
  const fields = raw.slice(closing + 2).trim().split(/\s+/);
  return fields[19] ?? null;
}

function configFromArguments(arguments_) {
  const inline = arguments_.find((value) => value.startsWith("--config="));
  if (inline) return inline.slice("--config=".length);
  const index = arguments_.indexOf("--config");
  return index >= 0 ? arguments_[index + 1] ?? null : null;
}

function cliCommand(arguments_) {
  const valueOptions = new Set(["--config", "--host", "--set-token"]);
  for (let index = 0; index < arguments_.length; index += 1) {
    if (valueOptions.has(arguments_[index])) { index += 1; continue; }
    if (arguments_[index].startsWith("-")) continue;
    return arguments_[index];
  }
  return null;
}

function environmentMap(buffer) {
  return new Map(buffer.toString("utf8").split("\0").filter(Boolean).map((entry) => {
    const separator = entry.indexOf("=");
    return separator < 0 ? [entry, ""] : [entry.slice(0, separator), entry.slice(separator + 1)];
  }));
}

function setenvArgument(arguments_, name) {
  for (let index = 0; index < arguments_.length - 2; index += 1) {
    if (arguments_[index] === "--setenv" && arguments_[index + 1] === name) return arguments_[index + 2];
  }
  return null;
}

async function workbenchScript(arguments_, cwd, packageRoot) {
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (!argument || argument.startsWith("-") || argument === "serve") continue;
    const requested = isAbsolute(argument) ? argument : argument.includes("/") ? resolve(cwd, argument) : null;
    if (!requested) continue;
    const canonical = await realpath(requested).catch(() => null);
    if (canonical && beneath(packageRoot, canonical) && canonical.endsWith("/bin/pi-work.js")) return { path: canonical, argumentIndex: index };
  }
  return null;
}

export async function scanPiWorkProcesses(rawPackageRoot, options = {}) {
  const packageRoot = await realpath(resolve(rawPackageRoot)).catch(() => resolve(rawPackageRoot));
  const procRoot = options.procRoot ?? "/proc";
  const processes = [];
  const entries = await readdir(procRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
    const pid = Number(entry.name);
    if (pid === process.pid) continue;
    try {
      const directory = join(procRoot, entry.name);
      const [commandLine, stat, cwd, environment] = await Promise.all([
        readFile(join(directory, "cmdline")),
        readFile(join(directory, "stat"), "utf8"),
        readlink(join(directory, "cwd")),
        readFile(join(directory, "environ")).catch((error) => ["EACCES", "EPERM"].includes(error.code) ? Buffer.alloc(0) : Promise.reject(error)),
      ]);
      const arguments_ = commandLine.toString("utf8").split("\0").filter(Boolean);
      const variables = environmentMap(environment);
      const script = await workbenchScript(arguments_, cwd, packageRoot);
      if (script) {
        const tail = arguments_.slice(script.argumentIndex + 1);
        const command = cliCommand(tail);
        const configurationEnvironment = Object.fromEntries([...variables].filter(([name]) => ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "PI_WORK_CONFIG", "PI_WORK_DATA_DIR", "PI_WORK_STATE_DIR", "PI_WORK_CACHE_DIR", "PI_WORK_WORKSPACE_ROOT", "PI_WORK_TOKEN_FILE", "PI_WORK_HOST", "PI_WORK_PORT", "PI_WORK_PI_EXECUTABLE"].includes(name)));
        processes.push({
          type: "cli",
          pid,
          startTimeTicks: startTimeFromStat(stat),
          script: script.path,
          command,
          configPath: configFromArguments(arguments_) ?? variables.get("PI_WORK_CONFIG") ?? null,
          cwd,
          configurationEnvironment,
        });
        continue;
      }
      const markerRoot = variables.get("PI_WORK_MANAGED_PACKAGE_ROOT") ?? setenvArgument(arguments_, "PI_WORK_MANAGED_PACKAGE_ROOT");
      const managedProcessId = variables.get("PI_WORK_MANAGED_PROCESS_ID") ?? setenvArgument(arguments_, "PI_WORK_MANAGED_PROCESS_ID");
      if (!markerRoot || !managedProcessId) continue;
      const canonicalMarker = await realpath(resolve(markerRoot)).catch(() => resolve(markerRoot));
      if (canonicalMarker !== packageRoot) continue;
      processes.push({
        type: "managed-process",
        pid,
        startTimeTicks: startTimeFromStat(stat),
        managedProcessId,
        stateDir: variables.get("PI_WORK_MANAGED_STATE_DIR") ?? setenvArgument(arguments_, "PI_WORK_MANAGED_STATE_DIR"),
      });
    } catch (error) {
      if (!["EACCES", "ENOENT", "EPERM", "ESRCH"].includes(error.code)) throw error;
    }
  }
  return processes.sort((left, right) => left.pid - right.pid);
}

async function allowedRuntime(path) {
  if (!path) return null;
  try {
    const runtime = JSON.parse(await readFile(resolve(path), "utf8"));
    return { pid: runtime.pid, startTimeTicks: String(runtime.processStartTime), stateDir: dirname(resolve(path)) };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function describe(processes) {
  return processes.map((entry) => `PID ${entry.pid}${entry.command ? ` (${JSON.stringify(entry.command)})` : ""}${entry.managedProcessId ? ` (Managed Process ${JSON.stringify(entry.managedProcessId)})` : ""}${entry.configPath ? ` [--config ${JSON.stringify(entry.configPath)}]` : ""}`).join(", ");
}

async function main() {
  const [action, packageRoot, runtimePath, ignoredPidText, timeoutText] = process.argv.slice(2);
  if (!packageRoot || !["list", "assert-none", "assert-no-other", "wait-none"].includes(action)) {
    process.stderr.write("Usage: node scripts/process-scan.mjs list|assert-none|assert-no-other|wait-none PACKAGE_ROOT [SERVICE_JSON] [IGNORED_PID] [TIMEOUT_MS]\n");
    return 2;
  }
  let processes = await scanPiWorkProcesses(packageRoot);
  if (action === "list") {
    process.stdout.write(`${JSON.stringify({ processes }, null, 2)}\n`);
    return 0;
  }
  const allowed = action === "assert-no-other" ? await allowedRuntime(runtimePath) : null;
  const ignoredPid = Number(ignoredPidText);
  const blocked = () => processes.filter((entry) => {
    if (entry.pid === ignoredPid) return false;
    if (!allowed) return true;
    if (entry.type === "managed-process" && entry.stateDir && resolve(entry.stateDir) === allowed.stateDir) return false;
    return entry.pid !== allowed.pid || String(entry.startTimeTicks) !== allowed.startTimeTicks;
  });
  if (action === "wait-none") {
    const timeoutMs = Number(timeoutText ?? 5000);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 30000) throw new Error("wait-none timeout must be between 0 and 30000 ms");
    const deadline = Date.now() + timeoutMs;
    while (blocked().length && Date.now() < deadline) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
      processes = await scanPiWorkProcesses(packageRoot);
    }
  }
  const blocking = blocked();
  if (blocking.length) {
    process.stderr.write(`Uninstall refused: another Pi Workbench process uses this package: ${describe(blocking)}\n`);
    return 3;
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
