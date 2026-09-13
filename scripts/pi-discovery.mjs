#!/usr/bin/env node
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PI_PACKAGE = "@earendil-works/pi-coding-agent";

function expandHome(path, environment) {
  if (path === "~" || path.startsWith("~/")) return `${environment.HOME ?? homedir()}${path.slice(1)}`;
  return path;
}

async function executable(path) {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function findOnPath(name, environment) {
  for (const entry of (environment.PATH ?? "").split(delimiter)) {
    const candidate = resolve(entry || process.cwd(), name);
    if (await executable(candidate)) return candidate;
  }
  return null;
}

async function globalNpmRoot(environment) {
  for (const args of [["root", "--location=global"], ["root", "-g"]]) {
    try {
      const result = await execFileAsync("npm", args, { env: environment, timeout: 5000 });
      const root = result.stdout.trim();
      if (root) return resolve(root);
    } catch {}
  }
  return null;
}

async function packageRootForExecutable(realExecutable) {
  let current = dirname(realExecutable);
  while (true) {
    try {
      const metadata = JSON.parse(await readFile(join(current, "package.json"), "utf8"));
      if (metadata.name === PI_PACKAGE) return current;
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function npmPrefixForPackageRoot(packageRoot) {
  if (!packageRoot) return null;
  let nodeModules = dirname(packageRoot);
  if (basename(nodeModules).startsWith("@")) nodeModules = dirname(nodeModules);
  if (basename(nodeModules) !== "node_modules") return null;
  const library = dirname(nodeModules);
  return basename(library) === "lib" ? dirname(library) : null;
}

async function fallbackNpmExecutable(environment) {
  const npmRoot = await globalNpmRoot(environment);
  if (!npmRoot) return null;
  const packageRoot = join(npmRoot, "@earendil-works", "pi-coding-agent");
  try {
    const metadata = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
    const relativeExecutable = typeof metadata.bin === "string" ? metadata.bin : metadata.bin?.pi;
    if (metadata.name !== PI_PACKAGE || !relativeExecutable) return null;
    const candidate = resolve(packageRoot, relativeExecutable);
    return await executable(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

export async function discoverPi(options = {}) {
  const environment = { ...process.env, ...(options.environment ?? {}) };
  const requested = options.executable || "pi";
  let discovered;
  if (requested.includes("/")) {
    discovered = resolve(expandHome(requested, environment));
    if (!await executable(discovered)) throw new Error(`Pi executable is not executable: ${discovered}`);
  } else {
    discovered = await findOnPath(requested, environment);
    if (!discovered && requested === "pi") discovered = await fallbackNpmExecutable(environment);
    if (!discovered) throw new Error(`Cannot find Pi executable '${requested}' on PATH or in the active global npm prefix`);
  }

  const realExecutable = await realpath(discovered);
  const packageRoot = await packageRootForExecutable(realExecutable);
  let npmPrefix = npmPrefixForPackageRoot(packageRoot);
  if (!npmPrefix && basename(dirname(discovered)) === "bin") npmPrefix = dirname(dirname(discovered));
  const rawAgentDir = options.agentDir || environment.PI_CODING_AGENT_DIR || join(environment.HOME ?? homedir(), ".pi", "agent");
  const agentDir = resolve(expandHome(rawAgentDir, environment));
  const result = {
    executable: resolve(discovered),
    realExecutable,
    packageRoot,
    npmPrefix,
    agentDir,
  };
  for (const value of Object.values(result).filter(Boolean)) {
    if (/[\0\r\n]/.test(value)) throw new Error("Discovered Pi paths contain control characters");
  }
  return result;
}

async function main() {
  const [format, requested, agentDir] = process.argv.slice(2);
  if (format !== "--lines" && format !== "--json") {
    process.stderr.write("Usage: node scripts/pi-discovery.mjs --lines|--json [PI_EXECUTABLE] [PI_AGENT_DIR]\n");
    return 2;
  }
  const result = await discoverPi({ executable: requested || undefined, agentDir: agentDir || undefined });
  if (format === "--json") process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else process.stdout.write(`${[result.executable, result.realExecutable, result.packageRoot ?? "", result.npmPrefix ?? "", result.agentDir].join("\n")}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}

export { npmPrefixForPackageRoot };
