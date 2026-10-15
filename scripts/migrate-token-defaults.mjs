import { chmod, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { parseSafeYaml } from "../src/core/config.js";

const configPath = process.argv[2];
if (!configPath) throw new Error("Usage: node scripts/migrate-token-defaults.mjs CONFIG_PATH");

const source = await readFile(configPath, "utf8");
const config = parseSafeYaml(source);
const legacyDefaults = new Map();
if (Number.isInteger(config.permissions?.approvals?.defaultTtlMinutes) && config.permissions.approvals.defaultTtlMinutes !== 0) legacyDefaults.set("permissions.approvals.defaultTtlMinutes", [String(config.permissions.approvals.defaultTtlMinutes), "0"]);
if (config.permissions?.approvals?.deduplicateEquivalentRequests === false) legacyDefaults.set("permissions.approvals.deduplicateEquivalentRequests", ["false", "true"]);
if (config.worker?.defaultBudget?.tokenLimit === 50000) legacyDefaults.set("worker.defaultBudget.tokenLimit", ["50000", "null"]);
if (config.worker?.defaultBudget?.timeLimitSeconds === 1800) legacyDefaults.set("worker.defaultBudget.timeLimitSeconds", ["1800", "3600"]);
if (config.worker?.defaultBudget?.maxTurns === 15) legacyDefaults.set("worker.defaultBudget.maxTurns", ["15", "30"]);
if (config.worker?.defaultBudget?.maxToolCalls === 100) legacyDefaults.set("worker.defaultBudget.maxToolCalls", ["100", "150"]);
if (config.supervisor?.maxAutoCyclesPerDay === 20) legacyDefaults.set("supervisor.maxAutoCyclesPerDay", ["20", "25"]);
if (config.context?.hardInputBudgetTokens === 170000) legacyDefaults.set("context.hardInputBudgetTokens", ["170000", "1000000"]);
if (config.context?.reserveOutputTokens === 16000) legacyDefaults.set("context.reserveOutputTokens", ["16000", "128000"]);
// Old releases required compaction to be off. Migrate the old combination,
// while preserving an explicit opt-out using the new defaults (false/false).
if (config.pi?.autoCompaction !== true && config.context?.disablePiAutomaticCompaction !== false) {
  if (config.pi?.autoCompaction === false) legacyDefaults.set("pi.autoCompaction", ["false", "true"]);
  if (config.context?.disablePiAutomaticCompaction === true) legacyDefaults.set("context.disablePiAutomaticCompaction", ["true", "false"]);
}

if (legacyDefaults.size > 0) {
  const stack = [];
  const replaced = new Set();
  const lines = source.split("\n").map((line) => {
    const entry = /^( *)([A-Za-z0-9_.-]+)\s*:/.exec(line);
    if (!entry) return line;
    const indent = entry[1].length;
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    const path = [...stack.map((item) => item.key), entry[2]].join(".");
    stack.push({ indent, key: entry[2] });
    const replacement = legacyDefaults.get(path);
    if (!replacement) return line;
    const [before, after] = replacement;
    const changed = line.replace(new RegExp(`^([ ]*${entry[2]}[ ]*:[ ]*)${before}(?=[ ]*(?:#.*)?\\r?$)`), `$1${after}`);
    if (changed !== line) replaced.add(path);
    return changed;
  });
  for (const path of legacyDefaults.keys()) if (!replaced.has(path)) throw new Error(`Cannot safely migrate ${path}; config was left unchanged`);

  const file = await stat(configPath);
  const temporaryPath = `${configPath}.pi-work-migrate-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    await writeFile(temporaryPath, lines.join("\n"), { flag: "wx", mode: file.mode & 0o777 });
    await chmod(temporaryPath, file.mode & 0o777);
    await rename(temporaryPath, configPath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
  process.stdout.write(`Migrated legacy pi-work defaults: ${[...replaced].join(", ")}\n`);
}
