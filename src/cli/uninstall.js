import { spawn } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { PROJECT_ROOT } from "../core/config.js";

export function installPrefixForPackageRoot(packageRoot) {
  if (basename(packageRoot) !== "pi-workbench") return null;
  const nodeModules = dirname(packageRoot);
  if (basename(nodeModules) !== "node_modules") return null;
  const library = dirname(nodeModules);
  return basename(library) === "lib" ? dirname(library) : null;
}

export function uninstallArguments(flags, packageRoot = PROJECT_ROOT) {
  const supported = new Set(["config", "pi", "pi-home", "pi-agent-dir", "prefix", "purge-data", "restore-pi-profile", "stop-service", "stop-process", "yes"]);
  const unknown = Object.keys(flags).filter((name) => !supported.has(name));
  if (unknown.length) throw new Error(`Unknown uninstall option(s): ${unknown.map((name) => `--${name}`).join(", ")}`);
  const arguments_ = [];
  for (const name of ["pi", "pi-home", "pi-agent-dir", "config"]) {
    if (flags[name] !== undefined) {
      if (flags[name] === true) throw new Error(`--${name} requires a value`);
      arguments_.push(`--${name}`, flags[name]);
    }
  }
  const prefix = flags.prefix ?? installPrefixForPackageRoot(packageRoot);
  if (prefix) {
    if (prefix === true) throw new Error("--prefix requires a value");
    arguments_.push("--prefix", prefix);
  }
  for (const name of ["stop-service", "stop-process", "purge-data", "restore-pi-profile", "yes"]) {
    if (flags[name]) arguments_.push(`--${name}`);
  }
  return arguments_;
}

export async function runUninstall(flags, packageRoot = PROJECT_ROOT) {
  const script = join(packageRoot, "scripts", "uninstall.sh");
  const child = spawn("/bin/bash", [script, ...uninstallArguments(flags, packageRoot)], {
    env: process.env,
    stdio: "inherit",
  });
  const result = await new Promise((resolvePromise, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolvePromise({ code, signal }));
  });
  if (result.signal) throw new Error(`Uninstaller terminated by ${result.signal}`);
  return result.code ?? 1;
}
