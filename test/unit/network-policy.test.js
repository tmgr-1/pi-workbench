import test from "node:test";
import assert from "node:assert/strict";
import { NetworkPolicy, privateAddress, sensitiveData, changesExternalState, scopeHash } from "../../src/permissions/network-policy.js";
import { validateApprovalRequest } from "../../src/domain/validation.js";
import { gitRepository, gitBranch, gitRequestPath } from "../../src/tools/git-service.js";
import { BrowserAdapter } from "../../src/browser/browser-adapter.js";

function setup(options = {}) {
  const approvals = [];
  const store = { async requestApproval(input) { validateApprovalRequest(input); approvals.push(input); return { id: `approval-${approvals.length}` }; } };
  const policy = new NetworkPolicy({ service: { port: 44000 }, network: options.settings }, store, { lookup: options.lookup ?? (async () => [{ address: "93.184.216.34", family: 4 }]) });
  const context = { goalId: "goal", workItemId: "work", runId: "run", permission: { grants: [], network: { domains: ["localhost"] } } };
  const approve = () => { const latest = approvals.at(-1); context.permission.grants.push({ type: latest.type, requestedScope: latest.requestedScope, expiresAt: new Date(Date.now() + 60000).toISOString() }); };
  return { policy, context, approvals, approve, store };
}

test("public HTTP reads and read-only POST need no domain grant", async () => {
  const { policy, context, approvals } = setup();
  for (const method of ["GET", "HEAD", "OPTIONS", "POST"]) await policy.request({ url: "https://public.example/search", method, body: method === "POST" ? '{"q":"public documentation"}' : "" }, context);
  await policy.request({ url: "https://another.example/docs" }, context);
  await policy.request({ url: "https://public.example/search?q=delete", method: "GET" }, context);
  await policy.request({ url: "https://public.example/query", method: "POST", body: '{"q":"how to delete a file"}' }, context);
  assert.equal(approvals.length, 0);
});

test("private aliases, mixed DNS and changed IPs require exact expiring grants", async () => {
  let addresses = [{ address: "192.168.1.2", family: 4 }, { address: "93.184.216.34", family: 4 }];
  const fx = setup({ lookup: async () => addresses });
  await assert.rejects(fx.policy.target("http://lan.example:8000/", fx.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(fx.approvals.at(-1).type, "network.access");
  fx.approve();
  assert.equal((await fx.policy.target("http://lan.example:8000/another", fx.context)).privateTarget, true);
  addresses = [{ address: "192.168.1.3", family: 4 }];
  await assert.rejects(fx.policy.target("http://lan.example:8000/", fx.context), { code: "APPROVAL_REQUIRED" });
  await assert.rejects(fx.policy.target("http://lan.example:8001/", fx.context), { code: "APPROVAL_REQUIRED" });
  fx.context.permission.grants = [{ type: "network", requestedScope: { domain: "lan.example", action: "fetch" } }];
  await assert.rejects(fx.policy.target("http://lan.example:8000/", fx.context), { code: "APPROVAL_REQUIRED" });
});

test("management endpoints cannot be approved, including aliases and mapped IPv6", async () => {
  const fx = setup({ lookup: async () => [{ address: "127.0.0.1", family: 4 }] });
  for (const host of ["localhost", "alias.example", "127.1", "2130706433", "[::ffff:7f00:1]", "[::1]"]) {
    for (const port of [43117, 44000]) await assert.rejects(fx.policy.target(`http://${host}:${port}/api/v1/goal`, fx.context), { code: "PERMISSION_DENIED" });
  }
  assert.equal(fx.approvals.length, 0);
});

test("sensitive transmission and external changes bind full request without logging secrets", async () => {
  const fx = setup();
  const request = { url: "https://public.example/query", method: "POST", body: '{"password":"not-for-logs"}' };
  await assert.rejects(fx.policy.request(request, fx.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(fx.approvals.at(-1).type, "web.send");
  assert.ok(!JSON.stringify(fx.approvals).includes("not-for-logs"));
  fx.approve();
  await fx.policy.request(request, fx.context);
  await assert.rejects(fx.policy.request({ ...request, body: '{"password":"different"}' }, fx.context), { code: "APPROVAL_REQUIRED" });
  await assert.rejects(fx.policy.request({ url: "https://public.example/api", method: "POST", body: "safe", effect: "external-change" }, fx.context), { code: "APPROVAL_REQUIRED" });
  await assert.rejects(fx.policy.request({ url: "https://public.example/?api_key=not-for-logs", method: "GET" }, fx.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(changesExternalState("POST", "https://public.example/api", "mutation { deleteItem(id:1) }"), true);
  assert.equal(changesExternalState("DELETE", "https://public.example/records/1"), true);
});

test("sensitive declarations, credentials, source paths and configured terms are checked", () => {
  assert.ok(sensitiveData({ sensitive: true }).includes("declared-sensitive"));
  assert.ok(sensitiveData({ headers: { Authorization: "Bearer xyz" } }).includes("credential-header"));
  for (const path of [".env", "/repo/.env.local", "/repo/cert.key", "/repo/secrets/data.txt"]) assert.ok(sensitiveData({ sourcePaths: [path] }).includes("sensitive-source-path"), path);
  assert.ok(sensitiveData({ body: "project-confidential" }, { sensitiveTerms: ["project-confidential"] }).includes("configured-sensitive-term"));
  assert.deepEqual(sensitiveData({ body: "generic public query" }), []);
  assert.equal(scopeHash({ b: 1, a: 2 }), scopeHash({ a: 2, b: 1 }));
});

test("network modes remain configurable and unsafe address encodings stay non-public", async () => {
  const off = setup({ settings: { mode: "off" } });
  await assert.rejects(off.policy.target("https://public.example", off.context), { code: "PERMISSION_DENIED" });
  const restricted = setup({ settings: { mode: "allowlist", allowedDomains: ["public.example"] } });
  await restricted.policy.target("https://public.example", restricted.context);
  await assert.rejects(restricted.policy.target("https://sub.public.example", restricted.context), { code: "APPROVAL_REQUIRED" });
  for (const ip of ["127.0.0.2", "10.1.1.1", "169.254.169.254", "100.64.0.1", "::ffff:7f00:1", "::ffff:192.168.1.1", "64:ff9b::7f00:1", "2002:7f00:1::", "fc00::1", "fe80::1", "::1"]) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) assert.equal(privateAddress(ip), false, ip);
});

test("Git policy accepts only exact HTTP(S) repos, plain branches and the chosen protocol", () => {
  assert.equal(gitRepository("https://example.org/repo.git/"), "https://example.org/repo.git");
  for (const url of ["ssh://example/repo", "git@example:repo", "file:///tmp/repo", "https://user:secret@example/repo", "https://example/repo?token=x"]) assert.throws(() => gitRepository(url));
  for (const branch of ["--all", "a..b", "HEAD~2", "main:other", "refs/*", "a.lock", "a//b", "/main"]) assert.throws(() => gitBranch(branch));
  assert.equal(gitBranch("feature/safe-name"), "feature/safe-name");
  assert.equal(gitRequestPath("/repo/info/refs?service=git-upload-pack", "GET", "clone"), "/info/refs?service=git-upload-pack");
  assert.throws(() => gitRequestPath("/repo/git-receive-pack", "POST", "fetch"));
  assert.throws(() => gitRequestPath("/api/v1/control", "POST", "push"));
  assert.throws(() => gitRequestPath("/repo/../api", "GET", "clone"));
});

test("browser ordinary query input is automatic, password input still needs Approval", async () => {
  const fx = setup();
  const browser = new BrowserAdapter({ network: {}, browser: {} }, fx.store, {});
  browser.network = fx.policy;
  const session = { currentOrigin: "https://example.org", policyErrors: [] };
  browser.sessions.set(fx.context.runId, session);
  browser.ensure = async () => session;
  browser.elementInfo = async () => ({ type: "search" });
  browser.evaluate = async () => true;
  assert.equal((await browser.input({ selector: "#q", value: "public documentation" }, fx.context)).changed, true);
  browser.elementInfo = async () => ({ type: "password" });
  await assert.rejects(browser.input({ selector: "#password", value: "sensitive-value" }, fx.context), { code: "APPROVAL_REQUIRED" });
  assert.ok(!JSON.stringify(fx.approvals).includes("sensitive-value"));
});
