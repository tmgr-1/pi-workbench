import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DEFAULT_PATH, parseSafeYaml, deepMerge, loadConfig, redactConfig, validateConfig } from "../../src/core/config.js";
import { fixture } from "../helpers.js";

test("safe YAML parser handles the supported deterministic subset", () => {
  assert.deepEqual(parseSafeYaml(`root:\n  enabled: true\n  count: 3\n  names: [one, "two"]\nitems:\n  - alpha\n  - beta\n`), {
    root: { enabled: true, count: 3, names: ["one", "two"] },
    items: ["alpha", "beta"],
  });
});

test("safe YAML parser rejects duplicate keys and executable tags", () => {
  assert.throws(() => parseSafeYaml("a: 1\na: 2\n"), { code: "VALIDATION_FAILED" });
  assert.throws(() => parseSafeYaml("a: !!js/function value\n"), { code: "VALIDATION_FAILED" });
});

test("deepMerge retains defaults and config redaction hides token path", () => {
  assert.deepEqual(deepMerge({ a: { b: 1, c: 2 } }, { a: { c: 3 } }), { a: { b: 1, c: 3 } });
  assert.equal(redactConfig({ service: { tokenFile: "/secret" } }).service.tokenFile, "<redacted-path>");
});

test("Worker token limit is optional while the context budget defaults to one million", async () => {
  const config = await loadConfig();
  assert.equal(config.worker.defaultBudget.tokenLimit, null);
  assert.equal(config.context.hardInputBudgetTokens, 1_000_000);
  const limited = structuredClone(config);
  limited.worker.defaultBudget.tokenLimit = 50_000;
  assert.equal(validateConfig(limited).worker.defaultBudget.tokenLimit, 50_000);
  limited.worker.defaultBudget.tokenLimit = 0;
  assert.throws(() => validateConfig(limited), { code: "VALIDATION_FAILED" });
});

test("default runtime budgets allow 30 Worker turns, 150 calls, one hour and 25 daily Goal cycles", async () => {
  const config = await loadConfig();
  assert.deepEqual(config.worker.defaultBudget, { tokenLimit: null, timeLimitSeconds: 3600, maxTurns: 30, maxToolCalls: 150 });
  assert.equal(config.supervisor.maxAutoCyclesPerDay, 25);
  assert.equal(config.supervisor.maxAutoCyclesPerGoal, 50, "the lifetime limit is unchanged");
});

test("Pi automatic compaction defaults on and accepts an explicit opt-out", async () => {
  const config = await loadConfig();
  assert.equal(config.pi.autoCompaction, true);
  assert.equal(config.context.disablePiAutomaticCompaction, false);
  config.pi.autoCompaction = false;
  assert.equal(validateConfig(config).pi.autoCompaction, false);
  config.pi.autoCompaction = "true";
  assert.throws(() => validateConfig(config), /pi\.autoCompaction must be boolean/);
});

test("human approval TTL is fixed at zero even when upgrading a nonzero setting", async () => {
  const config = await loadConfig();
  assert.equal(config.permissions.approvals.defaultTtlMinutes, 0);
  config.permissions.approvals.deduplicateEquivalentRequests = false;
  assert.equal(validateConfig(config).permissions.approvals.deduplicateEquivalentRequests, true);
  for (const legacyValue of [480, 60, 525600]) {
    config.permissions.approvals.defaultTtlMinutes = legacyValue;
    assert.equal(validateConfig(config).permissions.approvals.defaultTtlMinutes, 0);
  }
  config.permissions.approvals.defaultTtlMinutes = -1;
  assert.throws(() => validateConfig(config), { code: "VALIDATION_FAILED" });
});

test("PI_WORK_DATA_DIR relocates the isolated browser profile in an installed default config", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const dataDir = join(fx.root, "relocated-data");
  const config = await loadConfig({
    path: DEFAULT_PATH,
    environment: { HOME: fx.root, PI_WORK_DATA_DIR: dataDir },
  });
  assert.equal(config.paths.dataDir, dataDir);
  assert.equal(config.browser.profileRoot, join(dataDir, "browser-profiles"));
});

test("effective configuration rejects unsafe roots, overlaps, and weakened browser approvals", async (t) => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  const unsafe = structuredClone(fx.config);
  unsafe.paths.cacheDir = unsafe.paths.dataDir;
  assert.throws(() => validateConfig(unsafe), { code: "VALIDATION_FAILED" });
  const weakened = structuredClone(fx.config);
  weakened.browser.requireApprovalFor = weakened.browser.requireApprovalFor.filter((action) => action !== "purchase");
  assert.throws(() => validateConfig(weakened), { code: "VALIDATION_FAILED" });
  const invalidBudget = structuredClone(fx.config);
  invalidBudget.worker.defaultBudget.maxToolCalls = 0;
  assert.throws(() => validateConfig(invalidBudget), { code: "VALIDATION_FAILED" });
  const misspelled = structuredClone(fx.config);
  misspelled.sandbox.failOpne = true;
  assert.throws(() => validateConfig(misspelled), /Unknown configuration key: config\.sandbox\.failOpne/);
});
