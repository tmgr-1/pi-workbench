import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkPackageBin } from "../src/install/package-bin.js";

// Import cleanup logic before npm removes this script's own installed package.
try {
  const prefix = process.argv[2] && resolve(process.argv[2]);
  if (!prefix) throw new Error("Missing installation prefix");
  await checkPackageBin(prefix);
  await promisify(execFile)("npm", ["uninstall", "--global", "--prefix", prefix, "pi-workbench"], { maxBuffer: 4 * 1024 * 1024 });
  const packageRoot = join(prefix, "lib", "node_modules", "pi-workbench");
  const remaining = await lstat(packageRoot).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
  if (remaining) throw new Error(`npm did not remove the package directory: ${packageRoot}`);
  const result = await checkPackageBin(prefix, { removeResidual: true });
  if (result.removed) process.stdout.write(`Removed residual Pi Workbench CLI symlink: ${result.path}\n`);
} catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
