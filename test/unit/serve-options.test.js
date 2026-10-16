import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { validateApiToken, ensureApiToken } from "../../src/core/api-token.js";
import { localServiceUrl } from "../../src/core/service-address.js";
import { loadConfig, validateConfig } from "../../src/core/config.js";
import { parseArguments, validateInvocation } from "../../src/cli/cli.js";
import { readConsoleLog } from "../../src/cli/console-log.js";
import { fixture } from "../helpers.js";

test("serve background/front options do not break goal new's background text", () => {
  for (const args of [["serve", "-b"], ["serve", "--background"], ["--background", "serve"]]) assert.equal(parseArguments(args).flags.background, true);
  for (const args of [["serve", "-f"], ["serve", "--front"], ["--front", "serve"]]) assert.equal(parseArguments(args).flags.front, true);
  assert.deepEqual(parseArguments(["goal", "new", "--background", "Research context"]), { positional: ["goal", "new"], flags: { background: "Research context" } });
  assert.deepEqual(parseArguments(["--background", "Research context", "goal", "new"]), { positional: ["goal", "new"], flags: { background: "Research context" } });
  assert.deepEqual(validateInvocation(["serve"], { background: true, host: "0.0.0.0", "set-token": "a-valid-test-token" }), ["serve"]);
  assert.deepEqual(validateInvocation(["logs"], { console: true, follow: true }), ["logs"]);
});

test("wildcard binds map to loopback client URLs and IPv6 stays bracketed", async () => {
  assert.equal(localServiceUrl("0.0.0.0", 43117), "http://127.0.0.1:43117");
  assert.equal(localServiceUrl("::", 43117), "http://[::1]:43117");
  assert.equal(localServiceUrl("2001:db8::1", 1234), "http://[2001:db8::1]:1234");
  const config = await loadConfig({ environment: { PI_WORK_HOST: "0.0.0.0" } });
  assert.equal(config.service.host, "0.0.0.0");
  for (const host of ["127.0.0.1", "::1", "::", "192.168.1.2"]) {
    const candidate = structuredClone(config); candidate.service.host = host;
    assert.equal(validateConfig(candidate).service.host, host);
  }
  for (const host of ["localhost", "https://example.com", "bad\nhost"]) {
    const candidate = structuredClone(config); candidate.service.host = host;
    assert.throws(() => validateConfig(candidate), { code: "VALIDATION_FAILED" });
  }
});

test("file tokens are preserved under concurrent initialization and temporary tokens allow 12 characters", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  await mkdir(join(fx.root, "config"), { recursive: true });
  await Promise.all(Array.from({ length: 6 }, () => ensureApiToken(fx.config)));
  const initial = await readFile(fx.config.service.tokenFile, "utf8");
  assert.match(initial.trim(), /^[A-Za-z0-9_-]{43}$/);
  const historical = "historical-token-preserve-this-value";
  await writeFile(fx.config.service.tokenFile, `${historical}\n`);
  await Promise.all(Array.from({ length: 6 }, () => ensureApiToken(fx.config)));
  assert.equal(await readFile(fx.config.service.tokenFile, "utf8"), `${historical}\n`);
  assert.equal((await stat(fx.config.service.tokenFile)).mode & 0o777, 0o600);
  assert.equal(validateApiToken("TempToken_12"), "TempToken_12");
  assert.equal(validateApiToken("a".repeat(4096)).length, 4096);
  for (const token of ["", "a".repeat(11), "short", "has whitespace and enough characters", "token-with-newline\n12345", "秘密令牌秘密令牌秘密令牌秘密令牌", "a".repeat(4097)]) assert.throws(() => validateApiToken(token), { code: "VALIDATION_FAILED" });
  assert.throws(() => validateApiToken(undefined), { code: "VALIDATION_FAILED" });
});

test("console logs return bounded plain-text history without initializing state", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  let result = "";
  const output = new Writable({ write(chunk, encoding, done) { result += chunk.toString(); done(); } });
  await assert.rejects(readConsoleLog(fx.config, { output }), /No background console log/);
  const directory = join(fx.config.paths.stateDir, "logs");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "serve.log"), "first\nsecond\nthird\n");
  await readConsoleLog(fx.config, { limit: 2, output });
  assert.equal(result, "second\nthird\n");
  result = "";
  await writeFile(join(directory, "serve.log"), `${"x".repeat(1024 * 1024 + 10)}\nlast\n`);
  await readConsoleLog(fx.config, { limit: 1, output });
  assert.equal(result, "[Console history is limited to the last 1 MiB.]\nlast\n");
});
