import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { fixture } from "../helpers.js";

const execFileAsync = promisify(execFile);
const migration = new URL("../../scripts/migrate-token-defaults.mjs", import.meta.url).pathname;
const environment = { ...process.env };
delete environment.NODE_TEST_CONTEXT;

test("reinstallation migrates legacy budgets and compaction defaults while preserving other config", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const configPath = join(fx.root, "legacy.yaml");
  const original = "pi:\n  autoCompaction: false\nworker:\n  defaultBudget:\n    tokenLimit: 50000 # old default\n    maxTurns: 23\ncontext:\n  disablePiAutomaticCompaction: true\n  hardInputBudgetTokens: 170000\n  reserveOutputTokens: 16000\n";
  await writeFile(configPath, original);
  await chmod(configPath, 0o600);
  await execFileAsync(process.execPath, [migration, configPath], { env: environment });
  const migrated = original.replace("tokenLimit: 50000", "tokenLimit: null").replace("hardInputBudgetTokens: 170000", "hardInputBudgetTokens: 1000000").replace("reserveOutputTokens: 16000", "reserveOutputTokens: 128000").replace("autoCompaction: false", "autoCompaction: true").replace("disablePiAutomaticCompaction: true", "disablePiAutomaticCompaction: false");
  assert.equal(await readFile(configPath, "utf8"), migrated);
  assert.equal((await stat(configPath)).mode & 0o777, 0o600);
  await execFileAsync(process.execPath, [migration, configPath], { env: environment });
  assert.equal(await readFile(configPath, "utf8"), migrated);
});

test("reinstallation preserves explicit non-default token and context limits", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const configPath = join(fx.root, "custom.yaml");
  const original = "worker:\n  defaultBudget:\n    tokenLimit: 75000\ncontext:\n  hardInputBudgetTokens: 250000\n  reserveOutputTokens: 12000\n";
  await writeFile(configPath, original);
  await execFileAsync(process.execPath, [migration, configPath], { env: environment });
  assert.equal(await readFile(configPath, "utf8"), original);
});

test("reinstallation preserves an explicit compaction opt-out with the new defaults", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const configPath = join(fx.root, "disabled.yaml");
  const original = "pi:\n  autoCompaction: false\ncontext:\n  disablePiAutomaticCompaction: false\n";
  await writeFile(configPath, original);
  await execFileAsync(process.execPath, [migration, configPath], { env: environment });
  assert.equal(await readFile(configPath, "utf8"), original);
});

test("reinstallation migrates partial legacy compaction settings", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const configPath = join(fx.root, "partial.yaml");
  for (const [original, migrated] of [
    ["pi:\n  autoCompaction: false # legacy\n", "pi:\n  autoCompaction: true # legacy\n"],
    ["context:\n  disablePiAutomaticCompaction: true\n", "context:\n  disablePiAutomaticCompaction: false\n"],
  ]) {
    await writeFile(configPath, original);
    await execFileAsync(process.execPath, [migration, configPath], { env: environment });
    assert.equal(await readFile(configPath, "utf8"), migrated);
  }
});
