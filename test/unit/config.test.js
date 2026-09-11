import test from "node:test";
import assert from "node:assert/strict";
import { parseSafeYaml, deepMerge, redactConfig } from "../../src/core/config.js";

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

