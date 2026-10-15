import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { fixture } from "../helpers.js";
import { loadConfig } from "../../src/core/config.js";
import { BrowserAdapter } from "../../src/browser/browser-adapter.js";
import { StateStore } from "../../src/store/state-store.js";

const execFileAsync = promisify(execFile);
const migration = new URL("../../scripts/migrate-token-defaults.mjs", import.meta.url).pathname;
const environment = { ...process.env };
delete environment.NODE_TEST_CONTEXT;

test("upgrading the old default config automatically applies the new Web/Git defaults and approval behavior", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const legacy = await readFile(new URL("../fixtures/config-before-network-policy.yaml", import.meta.url), "utf8");
  const configPath = join(fx.root, "legacy-network.yaml");
  await writeFile(configPath, legacy, { mode: 0o600 });
  const config = await loadConfig({ path: configPath, environment: { HOME: fx.root } });
  const defaults = await loadConfig({ path: new URL("../../config/default.yaml", import.meta.url).pathname, environment: { HOME: fx.root } });
  for (const section of ["network", "web", "git"]) assert.deepEqual(config[section], defaults[section], `${section} must use the new defaults after upgrade`);
  assert.equal(config.permissions.approvals.defaultTtlMinutes, 0, "old installed human TTL cannot reinstate expiration");
  const browser = new BrowserAdapter(config, { requestApproval() { assert.fail("ordinary legacy-config query input/submit must not ask for Approval"); } }, null);
  const session = { currentOrigin: "https://example.org", policyErrors: [] };
  browser.ensure = async () => session;
  browser.elementInfo = async () => ({ tag: "button", type: "submit", text: "Search", formMethod: "post" });
  browser.evaluate = async (_session, expression) => expression === "location.href" ? "https://example.org/search" : true;
  browser.checkUrl = async url => new URL(url);
  const context = { runId: "legacy-run", permission: { network: { mode: "browser-only", domains: [] }, grants: [] } };
  assert.equal((await browser.input({ selector: "#q", value: "ordinary query" }, context)).changed, true);
  assert.equal((await browser.click({ selector: "#search", action: "submit-form" }, context)).clicked, true);
  const legacyGrant = { type: "network", requestedScope: { domain: "example.org", action: "fetch" } };
  const future = new StateStore(config).buildPermissionSnapshot({ id: "goal", workspace: fx.workspace }, "permission", { role: "IMPLEMENTER", requestedCapabilities: ["network:example.org"] }, [legacyGrant]);
  assert.equal(future.network.mode, "public");
  assert.deepEqual(future.network.domains, [], "a legacy Brief/domain grant must not become a network exemption");
  assert.deepEqual(future.grants, [legacyGrant]);
});

test("reinstallation replaces old human approval TTL and preserves unrelated settings", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const configPath = join(fx.root, "approval-ttl.yaml");
  for (const value of [480, 60]) {
    const original = `permissions:\n  approvals:\n    defaultTtlMinutes: ${value} # legacy human timeout\n    deduplicateEquivalentRequests: false\n`;
    const expected = original.replace(`defaultTtlMinutes: ${value}`, "defaultTtlMinutes: 0").replace("deduplicateEquivalentRequests: false", "deduplicateEquivalentRequests: true");
    await writeFile(configPath, original, { mode: 0o600 });
    await execFileAsync(process.execPath, [migration, configPath], { env: environment });
    assert.equal(await readFile(configPath, "utf8"), expected);
    await execFileAsync(process.execPath, [migration, configPath], { env: environment });
    assert.equal(await readFile(configPath, "utf8"), expected);
  }
});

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

test("reinstallation upgrades recognized runtime defaults without resetting Goal lifetime limits or custom budgets", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const configPath = join(fx.root, "runtime-budgets.yaml");
  const original = "supervisor:\n  maxAutoCyclesPerGoal: 50\n  maxAutoCyclesPerDay: 20 # old daily default\nworker:\n  defaultBudget:\n    tokenLimit: null\n    timeLimitSeconds: 1800\n    maxTurns: 15\n    maxToolCalls: 100\n";
  await writeFile(configPath, original, { mode: 0o600 });
  await execFileAsync(process.execPath, [migration, configPath], { env: environment });
  const expected = original.replace("maxAutoCyclesPerDay: 20", "maxAutoCyclesPerDay: 25").replace("timeLimitSeconds: 1800", "timeLimitSeconds: 3600").replace("maxTurns: 15", "maxTurns: 30").replace("maxToolCalls: 100", "maxToolCalls: 150");
  assert.equal(await readFile(configPath, "utf8"), expected);
  assert.equal((await stat(configPath)).mode & 0o777, 0o600);
  await execFileAsync(process.execPath, [migration, configPath], { env: environment });
  assert.equal(await readFile(configPath, "utf8"), expected, "migration is idempotent");
  const custom = "supervisor:\n  maxAutoCyclesPerGoal: 75\n  maxAutoCyclesPerDay: 12\nworker:\n  defaultBudget:\n    tokenLimit: null\n    timeLimitSeconds: 7200\n    maxTurns: 45\n    maxToolCalls: 200\n";
  await writeFile(configPath, custom);
  await execFileAsync(process.execPath, [migration, configPath], { env: environment });
  assert.equal(await readFile(configPath, "utf8"), custom);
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
