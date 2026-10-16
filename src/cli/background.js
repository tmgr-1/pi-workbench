import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { StateStore } from "../store/state-store.js";
import { validateApiToken } from "../core/api-token.js";

export const BACKGROUND_CHILD = "PI_WORK_BACKGROUND_CHILD";

export async function backgroundStartup() {
  if (!process.send || !process.connected) throw new Error("Background startup requires its private parent IPC channel");
  return new Promise((resolvePromise, reject) => {
    const finish = (error, value) => {
      clearTimeout(timeout);
      process.off("message", message);
      process.off("disconnect", disconnected);
      if (error) reject(error); else resolvePromise(value);
    };
    const message = value => {
      if (value?.type !== "pi-work.start") return finish(new Error("Invalid background startup message"));
      finish(null, value);
    };
    const disconnected = () => finish(new Error("Background launcher disconnected before startup"));
    const timeout = setTimeout(() => finish(new Error("Background startup message timed out")), 10_000);
    process.once("message", message);
    process.once("disconnect", disconnected);
  });
}

export async function notifyBackground(message) {
  if (process.env[BACKGROUND_CHILD] !== "1" || !process.connected || !process.send) return;
  await new Promise((resolvePromise, reject) => process.send(message, error => error ? reject(error) : resolvePromise()));
}

export async function startBackground(config, flags = {}) {
  if (process.platform !== "linux") throw new Error("Background launch currently supports Linux only");
  if (flags["set-token"] !== undefined) validateApiToken(flags["set-token"]);
  const store = await new StateStore(config).initialize();
  const logFile = join(store.paths.logs, "serve.log");
  const log = await open(logFile, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  let child;
  try {
    if (!(await log.stat()).isFile()) throw new Error("Background log must be a regular file");
    await log.chmod(0o600);
    const args = [join(config.meta.projectRoot, "bin", "pi-work.js"), "serve", "--front", "--hide-token", "--host", config.service.host];
    if (config.meta.configPath) args.push("--config", config.meta.configPath);
    child = spawn(process.execPath, args, {
      cwd: config.meta.projectRoot,
      env: { ...process.env, [BACKGROUND_CHILD]: "1" },
      detached: true,
      stdio: ["ignore", log.fd, log.fd, "ipc"],
    });
    const ready = await new Promise((resolvePromise, reject) => {
      const finish = (error, value) => {
        clearTimeout(timeout);
        child.off("error", failed);
        child.off("exit", exited);
        child.off("disconnect", disconnected);
        child.off("message", message);
        if (error) reject(error); else resolvePromise(value);
      };
      const failed = error => finish(error);
      const exited = (code, signal) => finish(new Error(`Background Controller exited before becoming ready (${signal || code})`));
      const disconnected = () => finish(new Error("Background Controller disconnected before becoming ready"));
      const message = value => {
        if (value?.type === "pi-work.ready") finish(null, value);
        else if (value?.type === "pi-work.failed") finish(new Error(value.message));
      };
      const timeout = setTimeout(() => finish(new Error("Background Controller did not become ready within 30 seconds")), 30_000);
      child.once("error", failed);
      child.once("exit", exited);
      child.once("disconnect", disconnected);
      child.on("message", message);
      // The child never receives a Token through argv/env or prints it to its
      // log. It returns the effective Token over IPC only for launcher display.
      child.send({ type: "pi-work.start", apiToken: flags["set-token"], revealToken: !flags["hide-token"] }, error => { if (error) failed(error); });
    });
    if (child.connected) child.disconnect();
    child.unref();
    return { background: true, pid: child.pid, ...ready.address, logFile, tokenFile: config.service.tokenFile, tokenSource: flags["set-token"] === undefined ? "file" : "temporary", ...(!flags["hide-token"] ? { apiToken: ready.apiToken } : {}) };
  } catch (error) {
    if (child?.connected) child.disconnect();
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    child?.unref();
    throw new Error(`Background startup failed: ${error.message}. Inspect ${logFile}`, { cause: error });
  } finally {
    await log.close();
  }
}
