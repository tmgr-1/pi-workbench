import { resolve } from "node:path";
import { checkPackageBin } from "../src/install/package-bin.js";

const [action, prefix] = process.argv.slice(2);
try {
  if (!prefix || !["check", "cleanup"].includes(action)) throw new Error("Usage: node scripts/package-bin.mjs check|cleanup PREFIX");
  const result = await checkPackageBin(resolve(prefix), { removeResidual: action === "cleanup" });
  if (result.removed) process.stdout.write(`Removed residual Pi Workbench CLI symlink: ${result.path}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
