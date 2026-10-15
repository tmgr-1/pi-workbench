import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { join } from "node:path";
import { fixture } from "../helpers.js";
import { ToolService } from "../../src/tools/tool-service.js";
import { SandboxAdapter } from "../../src/sandbox/sandbox-adapter.js";
import { BrowserAdapter } from "../../src/browser/browser-adapter.js";
import { validateApprovalRequest } from "../../src/domain/validation.js";

const exec = promisify(execFile);
function harness(fx) {
  const approvals = [];
  const store = {
    async requestApproval(input) { validateApprovalRequest(input); approvals.push(input); return { id: `approval-${approvals.length}` }; },
    async createContext() { return { id: "context-test" }; },
    async appendEvent() {},
  };
  const permission = { workspace: fx.workspace, readableRoots: [fx.workspace, "/tmp"], writableRoots: [fx.workspace, "/tmp"], allowShell: true, allowBrowser: true, grants: [], network: { domains: [] } };
  const context = { role: "WORKER", goalId: "goal-test", workItemId: "work-test", sessionId: "session-test", runId: "run-test", permission };
  const sandbox = new SandboxAdapter(fx.config);
  const browser = new BrowserAdapter(fx.config, store, sandbox);
  const tools = new ToolService(fx.config, store, sandbox, browser);
  // A new immutable snapshot would normally be made by the store for a future
  // Run. The harness replaces only its own snapshot after each simulated decision.
  const approve = () => { const last = approvals.at(-1); context.permission = { ...context.permission, grants: [...context.permission.grants, { type: last.type, requestedScope: last.requestedScope, expiresAt: new Date(Date.now() + 60000).toISOString() }] }; };
  return { tools, context, approvals, approve, browser, sandbox };
}
async function listen(server) { await new Promise(resolvePromise => server.listen(0, "127.0.0.1", resolvePromise)); return server.address().port; }
async function close(server) { server.closeAllConnections(); await new Promise(resolvePromise => server.close(resolvePromise)); }

test("real HTTP transport: POST, redirect hops, exact downloads and browser query forms", { timeout: 60000 }, async t => {
  const fx = await fixture({ browser: true });
  const h = harness(fx);
  const hits = [];
  let port;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    hits.push({ url: request.url, method: request.method, body: Buffer.concat(chunks).toString() });
    if (request.url === "/redirect") { response.writeHead(302, { location: `http://127.0.0.1:${port}/via-private` }).end(); return; }
    if (request.url === "/via-private") { response.writeHead(302, { location: `http://public.example:${port}/final` }).end(); return; }
    if (request.url === "/file-redirect") { response.writeHead(302, { location: "/file.bin" }).end(); return; }
    if (request.url === "/file.bin") { response.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=test.bin" }).end("download-content"); return; }
    response.writeHead(200, { "content-type": "text/html" });
    response.end('<title>Network test</title><form method="post" action="/query"><input id="q" name="q"><button id="submit" type="submit">Search</button></form><p>Public read result</p>');
  });
  t.after(async () => { await h.browser.closeAll(); await close(server); await fx.cleanup(); });
  port = await listen(server);
  // Exercise public policy using a deterministic test DNS resolver, then route
  // the already-authorized connection to our fixture (never the real Internet).
  h.tools.network.lookup = async hostname => [{ address: hostname === "public.example" ? "93.184.216.34" : "127.0.0.1", family: 4 }];
  const realTarget = h.tools.network.target.bind(h.tools.network);
  h.tools.network.target = async (...args) => ({ ...await realTarget(...args), endpoint: { address: "127.0.0.1", family: 4 } });
  const base = `http://public.example:${port}`;
  assert.match((await h.tools.webFetch({ url: `${base}/read` }, h.context)).content, /Public read result/);
  await h.tools.webFetch({ url: `${base}/query`, method: "POST", body: { q: "generic public query" } }, h.context);
  assert.equal(h.approvals.length, 0);
  const before = hits.length;
  await assert.rejects(h.tools.webFetch({ url: `${base}/query`, method: "POST", body: { password: "do-not-transmit" } }, h.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(hits.length, before);
  h.approve();
  await h.tools.webFetch({ url: `${base}/query`, method: "POST", body: { password: "do-not-transmit" } }, h.context);
  await assert.rejects(h.tools.webFetch({ url: `${base}/redirect` }, h.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(h.approvals.at(-1).type, "network.access");
  assert.ok(!hits.some(hit => hit.url === "/via-private"));
  h.approve();
  assert.equal((await h.tools.webFetch({ url: `${base}/redirect` }, h.context)).url, `${base}/final`);
  await assert.rejects(h.tools.webFetch({ url: `${base}/file.bin` }, h.context), /web_download/);
  const file = join(fx.workspace, "download.bin");
  await assert.rejects(h.tools.webDownload({ url: `${base}/file-redirect`, path: "download.bin" }, h.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(h.approvals.at(-1).type, "web.download");
  await assert.rejects(access(file));
  h.approve();
  await h.tools.webDownload({ url: `${base}/file-redirect`, path: "download.bin" }, h.context);
  assert.equal(await readFile(file, "utf8"), "download-content");
  await assert.rejects(h.tools.webDownload({ url: `${base}/file.bin`, path: "download.bin" }, h.context), { code: "REVISION_CONFLICT" });
  await assert.rejects(h.tools.webDownload({ url: `${base}/file.bin`, path: "other.bin" }, h.context), { code: "APPROVAL_REQUIRED" });
  const approvalsBeforeBrowser = h.approvals.length;
  await h.browser.navigate(`${base}/read`, h.context);
  await h.browser.input({ selector: "#q", value: "generic public query" }, h.context);
  await h.browser.click({ selector: "#submit" }, h.context);
  // Form navigation is asynchronous; wait for its request rather than sleeping.
  for (let attempt = 0; attempt < 100 && !hits.some(hit => hit.body === "q=generic+public+query"); attempt++) await new Promise(resolvePromise => setTimeout(resolvePromise, 20));
  assert.ok(hits.some(hit => hit.method === "POST" && hit.body === "q=generic+public+query"));
  assert.equal(h.approvals.length, approvalsBeforeBrowser);
  await assert.rejects(h.browser.navigate(`${base}/file.bin`, h.context), /web_download/);
});

test("real offline Git runner: scoped branches/tags, legacy pinned downloads and commit-bound push", { timeout: 120000 }, async t => {
  const fx = await fixture();
  const h = harness(fx);
  const repositories = join(fx.root, "remotes");
  const seed = join(fx.root, "seed");
  await mkdir(repositories);
  await mkdir(seed);
  const git = async (args, cwd = seed) => (await exec("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" } })).stdout.trim();
  await git(["init", "--initial-branch=main", "--template="]);
  await writeFile(join(seed, "hello.txt"), "first\n");
  await git(["add", "hello.txt"]);
  await git(["commit", "-m", "first"]);
  const first = await git(["rev-parse", "HEAD"]);
  await git(["tag", "v1.2.3"]);
  await git(["tag", "-a", "release", "-m", "annotated release"]);
  await git(["branch", "ambiguous"]);
  await git(["tag", "ambiguous"]);
  const remote = join(repositories, "repo.git");
  await git(["clone", "--bare", seed, remote]);
  await git(["--git-dir", remote, "config", "http.receivepack", "true"]);
  const requests = [];
  const server = createServer((request, response) => {
    const target = new URL(request.url, "http://localhost");
    requests.push(request.url);
    const child = spawn("git", ["http-backend"], { env: { PATH: process.env.PATH, GIT_PROJECT_ROOT: repositories, GIT_HTTP_EXPORT_ALL: "1", REQUEST_METHOD: request.method, PATH_INFO: target.pathname, QUERY_STRING: target.search.slice(1), CONTENT_TYPE: request.headers["content-type"] ?? "", REMOTE_ADDR: "127.0.0.1" }, stdio: ["pipe", "pipe", "pipe"] });
    const chunks = [];
    child.stdout.on("data", chunk => chunks.push(chunk));
    child.stderr.resume();
    child.on("close", () => {
      const raw = Buffer.concat(chunks), separator = raw.indexOf("\r\n\r\n");
      if (separator < 0) { response.writeHead(500).end(); return; }
      const headers = Object.fromEntries(raw.subarray(0, separator).toString().split("\r\n").map(line => { const at = line.indexOf(":"); return [line.slice(0, at).toLowerCase(), line.slice(at + 1).trim()]; }));
      const status = Number((headers.status ?? "200").split(" ")[0]); delete headers.status;
      response.writeHead(status, headers).end(raw.subarray(separator + 4));
    });
    request.pipe(child.stdin);
  });
  t.after(async () => { await close(server); await fx.cleanup(); });
  const port = await listen(server);
  const repository = `http://127.0.0.1:${port}/repo.git`;
  const directory = join(fx.workspace, "clone");
  const input = { repository, directory: "clone", branch: "main" };
  await assert.rejects(h.tools.git.execute("clone", input, h.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(h.approvals.at(-1).type, "network.access"); h.approve();
  await assert.rejects(h.tools.git.execute("clone", input, h.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(h.approvals.at(-1).type, "git.transfer"); h.approve();
  assert.equal(requests.length, 0);
  await h.tools.git.execute("clone", input, h.context);
  assert.equal(await readFile(join(directory, "hello.txt"), "utf8"), "first\n");
  assert.equal(await git(["remote", "get-url", "origin"], directory), repository);
  // The old approval shape is unchanged. A future Worker already holding the
  // old pin can omit the newly supported parameter without a duplicate request.
  const legacyScope = { operation: "clone", repository, directory: join(fx.workspace, "pinned-clone"), branch: "v1.2.3", commit: first };
  const legacyGrant = { approvalId: "legacy-pinned-approval", goalId: h.context.goalId, type: "git.transfer", requestedScope: legacyScope, grantMode: "goal", expiresAt: null, consumedAt: null };
  h.context.permission = { ...h.context.permission, grants: [...h.context.permission.grants, legacyGrant] };
  const beforePinned = h.approvals.length;
  const pinnedInput = { repository, directory: "pinned-clone", branch: "v1.2.3" };
  assert.equal((await h.tools.git.execute("clone", pinnedInput, h.context)).commit, first);
  assert.equal(h.approvals.length, beforePinned);
  assert.equal(await git(["rev-parse", "HEAD"], legacyScope.directory), first);
  await assert.rejects(git(["symbolic-ref", "HEAD"], legacyScope.directory), /not a symbolic ref/);
  assert.equal(await git(["remote", "get-url", "origin"], legacyScope.directory), repository);
  const annotatedInput = { repository, directory: "annotated", branch: "refs/tags/release", commit: first };
  await assert.rejects(h.tools.git.execute("clone", annotatedInput, h.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(h.approvals.at(-1).requestedScope.commit, first); h.approve();
  await h.tools.git.execute("clone", annotatedInput, h.context);
  assert.equal(await git(["rev-parse", "HEAD"], join(fx.workspace, "annotated")), first);
  assert.equal(await git(["cat-file", "-t", "refs/tags/release"], join(fx.workspace, "annotated")), "tag");
  const ambiguousInput = { repository, directory: "ambiguous", branch: "ambiguous", commit: first };
  await assert.rejects(h.tools.git.execute("clone", ambiguousInput, h.context), { code: "APPROVAL_REQUIRED" }); h.approve();
  await assert.rejects(h.tools.git.execute("clone", ambiguousInput, h.context), /Ambiguous branch\/tag/);
  await assert.rejects(access(join(fx.workspace, "ambiguous")));
  await assert.rejects(h.tools.git.execute("clone", { ...ambiguousInput, branch: "refs/heads/ambiguous" }, h.context), { code: "APPROVAL_REQUIRED" }); h.approve();
  await h.tools.git.execute("clone", { ...ambiguousInput, branch: "refs/heads/ambiguous" }, h.context);
  assert.equal(await git(["symbolic-ref", "HEAD"], join(fx.workspace, "ambiguous")), "refs/heads/ambiguous");
  const pinnedFetch = { ...pinnedInput, commit: first };
  await assert.rejects(h.tools.git.execute("fetch", pinnedFetch, h.context), { code: "APPROVAL_REQUIRED" }); h.approve();
  await h.tools.git.execute("fetch", pinnedFetch, h.context);
  const originalFetchHead = await readFile(join(legacyScope.directory, ".git", "FETCH_HEAD"), "utf8");
  await writeFile(join(seed, "hello.txt"), "second\n");
  await git(["commit", "-am", "second"]);
  await git(["push", remote, "main"]);
  const second = await git(["rev-parse", "HEAD"]);
  await git(["--git-dir", remote, "update-ref", "refs/tags/v1.2.3", second]);
  const beforeMismatch = h.approvals.length;
  await assert.rejects(h.tools.git.execute("fetch", pinnedFetch, h.context), /Approved commit mismatch/);
  assert.equal(h.approvals.length, beforeMismatch, "a moved tag must not trigger a broader or duplicate approval");
  assert.equal(await readFile(join(legacyScope.directory, ".git", "FETCH_HEAD"), "utf8"), originalFetchHead);
  assert.equal(await git(["rev-parse", "HEAD"], legacyScope.directory), first);
  assert.equal(await readFile(join(legacyScope.directory, "hello.txt"), "utf8"), "first\n");
  const movedClone = { ...pinnedFetch, directory: "moved-tag" };
  await assert.rejects(h.tools.git.execute("clone", movedClone, h.context), { code: "APPROVAL_REQUIRED" }); h.approve();
  await assert.rejects(h.tools.git.execute("clone", movedClone, h.context), /Approved commit mismatch/);
  await assert.rejects(access(join(fx.workspace, "moved-tag")), "a failed pin check must leave no clone destination");
  await assert.rejects(h.tools.git.execute("clone", { ...pinnedInput, directory: "unpinned", commit: null }, h.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(h.approvals.at(-1).requestedScope.commit, null, "a pinned grant never authorizes a different unpinned scope");
  await assert.rejects(h.tools.git.execute("fetch", input, h.context), { code: "APPROVAL_REQUIRED" }); h.approve();
  await h.tools.git.execute("fetch", input, h.context);
  assert.equal(await readFile(join(directory, "hello.txt"), "utf8"), "first\n");
  await assert.rejects(h.tools.git.execute("pull", input, h.context), { code: "APPROVAL_REQUIRED" }); h.approve();
  await h.tools.git.execute("pull", input, h.context);
  assert.equal(await readFile(join(directory, "hello.txt"), "utf8"), "second\n");
  await writeFile(join(directory, "hello.txt"), "third\n");
  await git(["commit", "-am", "third"], directory);
  const third = await git(["rev-parse", "HEAD"], directory);
  const remoteBefore = await git(["--git-dir", remote, "rev-parse", "main"]);
  await assert.rejects(h.tools.git.execute("push", input, h.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(h.approvals.at(-1).type, "git.push");
  assert.equal(h.approvals.at(-1).requestedScope.commit, third); h.approve();
  assert.equal(await git(["--git-dir", remote, "rev-parse", "main"]), remoteBefore);
  await h.tools.git.execute("push", input, h.context);
  assert.equal(await git(["--git-dir", remote, "rev-parse", "main"]), third);
  await writeFile(join(directory, "hello.txt"), "fourth\n");
  await git(["commit", "-am", "fourth"], directory);
  await assert.rejects(h.tools.git.execute("push", input, h.context), { code: "APPROVAL_REQUIRED" });
  assert.equal(await git(["--git-dir", remote, "rev-parse", "main"]), third);
  const shell = await h.tools.bash({ command: `git ls-remote ${repository}`, timeoutMs: 3000 }, h.context);
  assert.notEqual(shell.exitCode, 0, "Git Approval must not enable arbitrary Shell networking");
});
