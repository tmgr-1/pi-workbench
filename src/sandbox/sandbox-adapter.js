import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, realpath, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { PiWorkError, invariant } from "../core/errors.js";
import { ensureDir } from "../core/fs.js";

const BASE_READ_ONLY_PATHS = [
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib64",
  "/etc/alternatives",
  "/etc/ld.so.cache",
  "/etc/passwd",
  "/etc/group",
  "/etc/nsswitch.conf",
  "/etc/hosts",
  "/etc/resolv.conf",
  "/etc/ssl",
  "/etc/ca-certificates",
];

function pathParents(path) {
  const result = [];
  let current = dirname(path);
  while (current !== parse(current).root) {
    result.unshift(current);
    current = dirname(current);
  }
  return result;
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function safeEnvironment(environment, allowlist, overrides = {}) {
  const result = {};
  for (const name of allowlist) {
    if (name in environment) result[name] = environment[name];
  }
  delete result.SSH_AUTH_SOCK;
  delete result.DOCKER_HOST;
  delete result.CONTAINER_HOST;
  delete result.DBUS_SESSION_BUS_ADDRESS;
  return { ...result, ...overrides };
}

export function commandWithLimits(command, limits = {}) {
  const arguments_ = [];
  if (Number.isInteger(limits.maxProcesses) && limits.maxProcesses > 0) arguments_.push(`--nproc=${limits.maxProcesses}`);
  if (Number.isInteger(limits.maxMemoryMb) && limits.maxMemoryMb > 0) arguments_.push(`--as=${limits.maxMemoryMb * 1024 * 1024}`);
  if (Number.isInteger(limits.maxFileBytes) && limits.maxFileBytes > 0) arguments_.push(`--fsize=${limits.maxFileBytes}`);
  if (!arguments_.length) return command;
  return ["/usr/bin/prlimit", "--core=0", ...arguments_, "--", ...command];
}

export async function processIdentity(pid) {
  try {
    const raw = await import("node:fs/promises").then((module) => module.readFile(`/proc/${pid}/stat`, "utf8"));
    const closing = raw.lastIndexOf(")");
    const fields = raw.slice(closing + 2).trim().split(/\s+/);
    return {
      pid: Number(raw.slice(0, raw.indexOf(" "))),
      state: fields[0],
      ppid: Number(fields[1]),
      pgid: Number(fields[2]),
      sessionId: Number(fields[3]),
      startTimeTicks: fields[19],
    };
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ESRCH") return null;
    throw error;
  }
}

export class SandboxAdapter {
  constructor(config) {
    this.config = config;
    this.backend = config.sandbox.linuxBackend === "bubblewrap" ? "bwrap" : config.sandbox.linuxBackend;
  }

  async probe() {
    try {
      await access(this.backend, constants.X_OK);
    } catch {
      // access() does not search PATH. The process probe below remains authoritative.
    }
    const result = await this.runProbe();
    if (result.exitCode !== 0 || !result.stdout.includes("pi-work-sandbox-ok")) {
      throw new PiWorkError("SANDBOX_UNAVAILABLE", "bubblewrap capability probe failed", {
        details: { stderr: result.stderr.slice(0, 1000), exitCode: result.exitCode },
      });
    }
    return { available: true, backend: this.backend, version: await this.version() };
  }

  async version() {
    const result = await this.spawnCapture(this.backend, ["--version"], { timeoutMs: 5000 });
    return result.exitCode === 0 ? result.stdout.trim() : null;
  }

  async runProbe() {
    const arguments_ = [
      "--unshare-user",
      "--unshare-pid",
      "--unshare-uts",
      "--unshare-ipc",
      "--unshare-net",
    ];
    for (const path of ["/usr", "/bin", "/sbin", "/lib", "/lib64"]) {
      if (await exists(path)) arguments_.push("--ro-bind", path, path);
    }
    arguments_.push(
      "--proc", "/proc",
      "--dev", "/dev",
      "--tmpfs", "/tmp",
      "--clearenv",
      "--setenv", "PATH", "/usr/bin:/bin",
      "/usr/bin/sh", "-c", "test ! -e /home/pi-work/.ssh && test ! -S /run/docker.sock && printf pi-work-sandbox-ok",
    );
    return this.spawnCapture(this.backend, arguments_, { timeoutMs: 5000 });
  }

  async buildArguments(options) {
    const workspace = await realpath(options.workspace);
    const temporary = resolve(options.temporary);
    await ensureDir(temporary);
    const canonicalTemporary = await realpath(temporary);
    const cwd = await realpath(options.cwd ?? workspace);
    const inWorkspace = cwd === workspace || cwd.startsWith(`${workspace}${sep}`);
    const inTemporary = cwd === canonicalTemporary || cwd.startsWith(`${canonicalTemporary}${sep}`);
    invariant(inWorkspace || inTemporary, "PERMISSION_DENIED", "Sandbox cwd is outside the Goal workspace and private temporary directory");
    const sandboxCwd = inTemporary ? join("/tmp", relative(canonicalTemporary, cwd)) : cwd;
    const arguments_ = [
      "--unshare-user",
      "--unshare-pid",
      "--unshare-uts",
      "--unshare-ipc",
      // Every buildArguments() caller launches the outer bwrap process with
      // detached: true. Keep the sandbox workload in that host process group so
      // timeout, shutdown, and uninstall can terminate the complete tree.
      // bwrap --new-session would create a second host PGID inside the sandbox
      // and leave descendants behind when only the recorded outer PGID is killed.
      "--cap-drop", "ALL",
      "--proc", "/proc",
      "--dev", "/dev",
      "--tmpfs", "/run",
      "--clearenv",
    ];
    if (!options.network) arguments_.push("--unshare-net");
    if (options.dieWithParent !== false) arguments_.push("--die-with-parent");

    const mounted = new Set();
    const addParents = (path) => {
      for (const parent of pathParents(path)) {
        if (!mounted.has(parent)) {
          arguments_.push("--dir", parent);
          mounted.add(parent);
        }
      }
    };
    for (const path of BASE_READ_ONLY_PATHS) {
      if (await exists(path)) {
        addParents(path);
        arguments_.push("--ro-bind", path, path);
        mounted.add(path);
      }
    }
    for (const path of options.runtimePaths ?? []) {
      const canonical = await realpath(path).catch(() => null);
      if (canonical && !mounted.has(canonical)) {
        addParents(canonical);
        arguments_.push("--ro-bind", canonical, canonical);
        mounted.add(canonical);
      }
    }
    arguments_.push("--dir", "/tmp", "--bind", temporary, "/tmp");
    mounted.add("/tmp");
    addParents(workspace);
    arguments_.push(options.workspaceWritable === false ? "--ro-bind" : "--bind", workspace, workspace);
    if (options.outputDirectory) {
      const output = await realpath(options.outputDirectory);
      addParents(output);
      arguments_.push("--bind", output, "/process-output");
    }
    arguments_.push("--dir", "/home", "--dir", "/home/pi-work", "--setenv", "HOME", "/home/pi-work");
    const environment = safeEnvironment(options.environment ?? process.env, this.config.permissions.environmentAllowlist, {
      PATH: options.path ?? process.env.PATH ?? "/usr/bin:/bin",
      TMPDIR: "/tmp",
      PI_WORK_SANDBOX: "1",
      ...(options.environmentOverrides ?? {}),
    });
    for (const [key, value] of Object.entries(environment)) arguments_.push("--setenv", key, String(value));
    arguments_.push("--chdir", sandboxCwd);
    return arguments_;
  }

  async run(command, options) {
    invariant(Array.isArray(command) && command.length > 0, "VALIDATION_FAILED", "Sandbox command must be a non-empty argv array");
    const bwrap = await this.buildArguments(options);
    bwrap.push("--", ...commandWithLimits(command, options.limits));
    const result = await this.spawnCapture(this.backend, bwrap, {
      timeoutMs: options.timeoutMs ?? this.config.sandbox.limits.commandTimeoutMs,
      maxOutputBytes: options.maxOutputBytes,
      signal: options.signal,
      detached: true,
    });
    if (options.cleanupTemporary !== false) await rm(options.temporary, { recursive: true, force: true });
    return result;
  }

  async spawnManaged(command, options) {
    const bwrap = await this.buildArguments({ ...options, dieWithParent: false });
    bwrap.push("--", ...commandWithLimits(command, options.limits));
    return spawn(this.backend, bwrap, {
      cwd: options.workspace,
      env: safeEnvironment(process.env, ["PATH", "LANG", "LC_ALL"]),
      stdio: ["ignore", options.stdoutFd, options.stderrFd],
      detached: true,
    });
  }

  spawnCapture(executable, arguments_, options = {}) {
    return new Promise((resolvePromise, reject) => {
      const child = spawn(executable, arguments_, {
        cwd: options.cwd,
        env: options.environment ?? safeEnvironment(process.env, ["PATH", "LANG", "LC_ALL"]),
        stdio: ["ignore", "pipe", "pipe"],
        detached: options.detached ?? false,
      });
      let stdout = Buffer.alloc(0);
      let stderr = Buffer.alloc(0);
      let truncated = false;
      let timedOut = false;
      const max = options.maxOutputBytes ?? 4 * 1024 * 1024;
      const collect = (current, chunk) => {
        if (current.length >= max) {
          truncated = true;
          return current;
        }
        const remaining = max - current.length;
        if (chunk.length > remaining) truncated = true;
        return Buffer.concat([current, chunk.subarray(0, remaining)]);
      };
      child.stdout.on("data", (chunk) => { stdout = collect(stdout, chunk); });
      child.stderr.on("data", (chunk) => { stderr = collect(stderr, chunk); });
      child.on("error", reject);
      const terminate = () => {
        timedOut = true;
        try { process.kill(options.detached ? -child.pid : child.pid, "SIGTERM"); } catch {}
        setTimeout(() => { try { process.kill(options.detached ? -child.pid : child.pid, "SIGKILL"); } catch {} }, 1000).unref();
      };
      const timer = options.timeoutMs ? setTimeout(terminate, options.timeoutMs) : null;
      timer?.unref();
      const abort = () => terminate();
      options.signal?.addEventListener("abort", abort, { once: true });
      child.on("close", (code, signal) => {
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        resolvePromise({
          exitCode: code,
          signal,
          stdout: stdout.toString("utf8"),
          stderr: stderr.toString("utf8"),
          truncated,
          timedOut,
          pid: child.pid,
        });
      });
    });
  }
}
