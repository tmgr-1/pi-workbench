import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { access, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { loadConfig } from "../../src/core/config.js";
import { StateStore } from "../../src/store/state-store.js";
import { SandboxAdapter } from "../../src/sandbox/sandbox-adapter.js";
import { BrowserAdapter } from "../../src/browser/browser-adapter.js";
import { ToolService } from "../../src/tools/tool-service.js";
import { RpcClient } from "../../src/pi/rpc-client.js";

const execFileAsync = promisify(execFile);
const projectRoot = resolve(dirname(new URL(import.meta.url).pathname), "../..");

async function findPi() {
  const candidates = [
    process.env.PI_WORK_TEST_PI,
    "/home/hyh214/.nvm/versions/node/v24.19.0/bin/pi",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK); return candidate; } catch {}
  }
  const { stdout } = await execFileAsync("which", ["pi"]);
  return stdout.trim();
}

async function treeDigest(root) {
  const hash = createHash("sha256");
  async function visit(path, relative = "") {
    let entries;
    try { entries = await readdir(path, { withFileTypes: true }); } catch (error) { if (error.code === "ENOENT") { hash.update("<absent>"); return; } throw error; }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const child = join(path, entry.name); const name = relative ? `${relative}/${entry.name}` : entry.name;
      hash.update(`${entry.isDirectory() ? "d" : entry.isSymbolicLink() ? "l" : "f"}:${name}\0`);
      if (entry.isDirectory()) await visit(child, name);
      else if (entry.isSymbolicLink()) hash.update(await readlink(child));
      else hash.update(await readFile(child));
    }
  }
  await visit(root);
  return hash.digest("hex");
}

async function treeListing(root) {
  const result = [];
  async function visit(path, relative = "") {
    let entries;
    try { entries = await readdir(path, { withFileTypes: true }); } catch (error) { if (error.code === "ENOENT") return; throw error; }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const child = join(path, entry.name); const name = relative ? `${relative}/${entry.name}` : entry.name;
      result.push(`${entry.isDirectory() ? "d" : entry.isSymbolicLink() ? "l" : "f"} ${name}`);
      if (entry.isDirectory()) await visit(child, name);
    }
  }
  await visit(root);
  return result;
}

async function freePort() {
  const server = createServer();
  await new Promise((resolvePromise, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolvePromise));
  const port = server.address().port;
  await new Promise((resolvePromise) => server.close(resolvePromise));
  return port;
}

async function waitUntil(callback, options = {}) {
  const deadline = Date.now() + (options.timeoutMs ?? 20000);
  let lastError;
  while (Date.now() < deadline) {
    try { const value = await callback(); if (value) return value; } catch (error) { lastError = error; }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, options.intervalMs ?? 50));
  }
  throw lastError ?? new Error(options.message ?? "condition timed out");
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  try { child.kill("SIGTERM"); } catch {}
  await Promise.race([
    new Promise((resolvePromise) => child.once("exit", resolvePromise)),
    new Promise((resolvePromise) => setTimeout(resolvePromise, 5000)),
  ]);
  if (child.exitCode === null) { try { child.kill("SIGKILL"); } catch {} }
}

test("auto-detected Pi install, real runtime loop, approved replacement, and complete CLI uninstall", { timeout: 180000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-workbench-host-e2e-"));
  const piExecutable = await findPi();
  const originalPiDirectory = join(process.env.HOME, ".pi", "agent");
  const originalPiDigest = await treeDigest(originalPiDirectory);
  const piAgentDir = join(root, "pi-agent");
  const prefix = join(root, "prefix");
  const dataDir = join(root, "data");
  const stateDir = join(root, "state");
  const cacheDir = join(root, "cache");
  const workspaceRoot = join(root, "workspaces");
  const workspace = join(workspaceRoot, "goal-workspace");
  const configPath = join(root, "config", "config.yaml");
  const tokenFile = join(root, "config", "api-token");
  const mockProvider = join(projectRoot, "test", "fixtures", "mock-provider.ts");
  let service = null;
  let otherService = null;
  let installed = false;
  let serviceOutput = "";

  await mkdir(piAgentDir, { recursive: true });
  await mkdir(workspaceRoot, { recursive: true });
  const cleanSettings = '{\n  "lastChangelogVersion": "0.85.1",\n  "defaultProvider": "pi-work-mock",\n  "defaultModel": "deterministic"\n}\n';
  await writeFile(join(piAgentDir, "settings.json"), cleanSettings, { mode: 0o600 });
  const cleanPiDigest = await treeDigest(piAgentDir);
  const environment = {
    ...process.env,
    HOME: root,
    PI_CODING_AGENT_DIR: piAgentDir,
    PI_WORK_PREFIX: prefix,
    PI_WORK_CONFIG: configPath,
    PI_WORK_DATA_DIR: dataDir,
    PI_WORK_STATE_DIR: stateDir,
    PI_WORK_CACHE_DIR: cacheDir,
    PI_WORK_WORKSPACE_ROOT: workspaceRoot,
    PI_WORK_TOKEN_FILE: tokenFile,
    PATH: `${dirname(piExecutable)}:${process.env.PATH}`,
    PI_OFFLINE: "1",
  };
  delete environment.PI_WORK_PI_EXECUTABLE;

  try {
    const install = await execFileAsync(join(projectRoot, "scripts", "install.sh"), [], { cwd: projectRoot, env: environment, timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    assert.match(install.stdout, new RegExp(`executable: ${piExecutable.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(install.stdout, /npm package: .*@earendil-works\/pi-coding-agent/);
    assert.match(install.stdout, /Installed Pi Workbench 0\.3\.1/);
    installed = true;
    const packageRoot = join(prefix, "lib", "node_modules", "pi-workbench");
    const cli = join(prefix, "bin", "pi-work");
    await access(join(packageRoot, "extensions", "index.ts"));
    const helpEnvironment = { ...environment, PI_WORK_CONFIG: join(root, "missing-help-config.yaml") };
    const { stdout: initHelp } = await execFileAsync(cli, ["init", "--help"], { cwd: root, env: helpEnvironment, timeout: 10000 });
    assert.match(initHelp, /pi-work init - initialize or repair/);
    const { stdout: nestedHelp } = await execFileAsync(cli, ["help", "goal", "new"], { cwd: root, env: helpEnvironment, timeout: 10000 });
    assert.match(nestedHelp, /pi-work goal new - create a Goal/);
    const { stdout: packageList } = await execFileAsync(piExecutable, ["list"], { env: environment, timeout: 10000 });
    assert.match(packageList, /pi-workbench/);

    // Installed but unmanaged Extension must have no effect on ordinary Pi RPC sessions.
    const ordinary = await new RpcClient(piExecutable, ["--mode", "rpc", "--no-session", "--offline", "--no-tools", "--no-skills", "--no-prompt-templates", "--no-context-files"], { cwd: workspaceRoot, env: environment }).start();
    try {
      const ordinaryState = await ordinary.command("get_state");
      assert.equal(ordinaryState.isStreaming, false);
    } finally { await ordinary.stop(1000); }

    const port = await freePort();
    let configText = await readFile(configPath, "utf8");
    configText = configText
      .replace("port: 43117", `port: ${port}`)
      .replace("userProcessStartEnabled: false", "userProcessStartEnabled: true")
      .replace("extraExtensions: []", `extraExtensions: [${JSON.stringify(mockProvider)}]`);
    await writeFile(configPath, configText, { mode: 0o600 });

    service = spawn(cli, ["serve", "--front", "--config", configPath], { cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"] });
    service.stdout.on("data", (chunk) => { serviceOutput = `${serviceOutput}${chunk}`.slice(-50000); });
    service.stderr.on("data", (chunk) => { serviceOutput = `${serviceOutput}${chunk}`.slice(-50000); });
    const baseUrl = `http://127.0.0.1:${port}`;
    await waitUntil(async () => (await fetch(`${baseUrl}/api/v1/health`)).ok, { message: `service did not start: ${serviceOutput}` });
    const openApiResponse = await fetch(`${baseUrl}/api/v1/openapi.yaml`);
    assert.equal(openApiResponse.status, 200);
    assert.match(await openApiResponse.text(), /version: 0\.3\.1/);
    const uiResponse = await fetch(`${baseUrl}/`);
    assert.equal(uiResponse.status, 200);
    const uiHtml = await uiResponse.text();
    assert.match(uiHtml, /id="process-history"/);
    assert.match(uiHtml, /name="workspaceSubpath"/);
    assert.match(uiHtml, /id="toast" popover="manual"/);
    const token = (await readFile(tokenFile, "utf8")).trim();
    await waitUntil(() => serviceOutput.includes(`API Token: ${token}`));
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const api = async (method, path, body, extraHeaders = {}) => {
      const response = await fetch(`${baseUrl}${path}`, { method, headers: { ...headers, ...(["POST", "DELETE"].includes(method) ? { "idempotency-key": randomUUID() } : {}), ...extraHeaders }, body: body === undefined ? undefined : JSON.stringify(body) });
      const payload = await response.json();
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(payload)}\nService output:\n${serviceOutput}`);
      return payload;
    };

    assert.equal((await api("GET", "/api/v1/status")).runtime.workspaceRoot, workspaceRoot);
    const goal = await api("POST", "/api/v1/goals", { title: "Host E2E", initialPrompt: "Create one deterministic verified artifact", background: "No external dependencies", workspaceSubpath: "goal-workspace", priority: 50 });
    assert.equal(goal.workspacePath, workspace);
    assert.equal((await stat(workspace)).isDirectory(), true);
    await waitUntil(async () => {
      const events = (await readFile(join(dataDir, "events.jsonl"), "utf8")).split("\n").filter(Boolean).map(JSON.parse);
      const completed = events.find((event) => event.goalId === goal.id && event.type === "supervisor.decision_committed" && event.data.decision === "CORE_GOAL_CANDIDATE");
      if (completed) return completed;
      const queue = JSON.parse(await readFile(join(dataDir, "scheduler", "queue.json"), "utf8"));
      const failed = queue.jobs.find((job) => job.goalId === goal.id && job.type === "GOAL_DESIGN" && job.state === "FAILED");
      if (failed) throw new Error(`Goal Design failed: ${JSON.stringify(failed)}\n${serviceOutput}`);
      return null;
    }, { message: `Goal Design did not finish: ${serviceOutput}` });
    const firstDesign = await waitUntil(async () => {
      const design = await api("GET", `/api/v1/goals/${goal.id}/design`);
      return design.status === "READY" ? design : null;
    });
    assert.match(firstDesign.draft.markdown, /mock-result/);
    assert.match(firstDesign.cycles[0].decision.assistantMessage, /第一版草稿/);
    await api("POST", `/api/v1/goals/${goal.id}/messages`, { type: "GOAL_FEEDBACK", content: "Include a checksum" });
    const secondDesign = await waitUntil(async () => {
      const design = await api("GET", `/api/v1/goals/${goal.id}/design`);
      return design.status === "READY" && design.cycles.filter((cycle) => cycle.state === "DECIDED").length === 2 ? design : null;
    });
    assert.match(secondDesign.draft.markdown, /checksum/);
    assert.equal(secondDesign.messages[0].state, "PROCESSED");
    assert.equal((await api("GET", `/api/v1/goals/${goal.id}`)).state, "DESIGNING");
    const coreMarkdown = "# Core Goal\n\n## Outcome\n\nCreate a deterministic verified artifact.\n\n## Constraints\n\n- Stay inside the workspace.\n\n## Acceptance\n\n- mock-result.txt exists and is reviewed.\n";
    const savedDraft = await api("POST", `/api/v1/goals/${goal.id}/design/draft`, { markdown: coreMarkdown }, { "if-match": `"${secondDesign.draft.revision}"` });
    await api("POST", `/api/v1/goals/${goal.id}/design/complete`, { expectedDraftRevision: savedDraft.revision });
    const reviewed = await waitUntil(async () => {
      const payload = await api("GET", `/api/v1/goals/${goal.id}/work-items`);
      const item = payload.items.find((candidate) => candidate.state === "REVIEWED");
      return item && !(await api("GET", "/api/v1/status")).agentSlot.occupied ? item : null;
    }, { timeoutMs: 30000, message: `Plan/Worker/Review did not close: ${serviceOutput}` });
    assert.equal(reviewed.outcome, "LOCAL_OBJECTIVE_REACHED");
    assert.equal(reviewed.budget.maxTurns, 2, "Handoff is submitted on the last allowed model turn");
    assert.equal(await readFile(join(workspace, "mock-result.txt"), "utf8"), "Pi Workbench deterministic Worker completed.\n");
    assert.equal(await readFile(join(workspace, ".mock-worker-model-calls"), "utf8"), "model call\nmodel call\n", "no post-Handoff model request, even an aborted closing request");
    assert.equal((await api("GET", "/api/v1/status")).agentSlot.occupied, false);

    // Real bubblewrap: writable workspace, hidden home credentials, read-only host system, no escaped background child.
    const config = await loadConfig({ path: configPath, environment });
    const store = await new StateStore(config).initialize();
    const workerJobs = (await store.readQueue()).jobs.filter(job => job.type === "WORKER_RUN" && job.workItemId === reviewed.id);
    assert.equal(workerJobs.length, 1);
    assert.equal(workerJobs[0].state, "COMPLETED");
    const workerEvents = await store.readEvents({ goalId: goal.id, workItemId: reviewed.id });
    assert.equal(workerEvents.filter(event => event.type === "work_item.handoff_committed").length, 1);
    assert.equal(workerEvents.some(event => ["budget.exhausted", "scheduler.job_failed", "worker.cleanup_warning"].includes(event.type)), false);
    // A real Pi RPC process streams a deterministic mock response until the
    // user interrupts it. No provider/network tokens are used.
    const interruptGoal = await api("POST", "/api/v1/goals", { title: "Interrupt design", initialPrompt: "E2E_WAIT_FOR_INTERRUPT", workspaceSubpath: "interrupt-design" });
    await waitUntil(async () => { try { await access(join(store.goalDir(interruptGoal.id), ".mock-design-waiting")); return true; } catch { return false; } });
    const beforeInterrupt = await api("GET", `/api/v1/goals/${interruptGoal.id}/design`);
    assert.equal(beforeInterrupt.status, "RUNNING");
    const busyDesign = await fetch(`${baseUrl}/api/v1/goals/${interruptGoal.id}/messages`, { method: "POST", headers: { ...headers, "idempotency-key": randomUUID() }, body: JSON.stringify({ type: "GOAL_FEEDBACK", content: "Must not queue another round" }) });
    assert.equal(busyDesign.status, 409);
    assert.equal((await busyDesign.json()).error.code, "GOAL_DESIGN_BUSY");
    await api("POST", `/api/v1/goals/${interruptGoal.id}/design/interrupt`, { jobId: beforeInterrupt.activeJobId });
    const interruptedDesign = await waitUntil(async () => {
      const design = await api("GET", `/api/v1/goals/${interruptGoal.id}/design`);
      return design.status === "INTERRUPTED" && !(await api("GET", "/api/v1/status")).agentSlot.occupied ? design : null;
    }, { timeoutMs: 10000 });
    assert.equal(interruptedDesign.cycles[0].state, "CANCELED");
    assert.deepEqual(interruptedDesign.draft, beforeInterrupt.draft);
    assert.equal(interruptedDesign.messages.length, 0);
    assert.equal((await api("GET", `/api/v1/goals/${interruptGoal.id}`)).state, "DESIGNING");
    await api("POST", `/api/v1/goals/${interruptGoal.id}/messages`, { type: "GOAL_FEEDBACK", content: "E2E_FINISH_AFTER_INTERRUPT" });
    const retriedDesign = await waitUntil(async () => {
      const design = await api("GET", `/api/v1/goals/${interruptGoal.id}/design`);
      return design.status === "READY" ? design : null;
    });
    assert.equal(retriedDesign.cycles.filter(cycle => cycle.state === "DECIDED").length, 1);
    assert.equal(retriedDesign.messages[0].state, "PROCESSED");
    await api("POST", `/api/v1/goals/${interruptGoal.id}/control`, { action: "abandon" });
    const sandbox = new SandboxAdapter(config);
    assert.equal((await sandbox.probe()).available, true);
    const sandboxResult = await sandbox.run(["/bin/sh", "-c", "printf sandbox-ok > sandbox-proof.txt; test ! -e /home/pi-work/.ssh; test ! -S /run/docker.sock"], { workspace, workspaceWritable: true, cwd: workspace, temporary: join(stateDir, "tmp", "sandbox-e2e"), network: false, runtimePaths: [dirname(process.execPath)], timeoutMs: 3000 });
    assert.equal(sandboxResult.exitCode, 0, sandboxResult.stderr);
    assert.equal(await readFile(join(workspace, "sandbox-proof.txt"), "utf8"), "sandbox-ok");
    await assert.rejects(access("/etc/pi-workbench-escape"));
    const isolatedWrite = await sandbox.run(["/bin/sh", "-c", "printf ephemeral > /etc/pi-workbench-escape"], { workspace, workspaceWritable: true, cwd: workspace, temporary: join(stateDir, "tmp", "sandbox-deny"), network: false, runtimePaths: [dirname(process.execPath)], timeoutMs: 3000 });
    assert.equal(isolatedWrite.exitCode, 0, isolatedWrite.stderr);
    await assert.rejects(access("/etc/pi-workbench-escape"), "sandbox write escaped into host /etc");
    const started = Date.now();
    const background = await sandbox.run(["/bin/sh", "-c", "sleep 30 & printf foreground-done"], { workspace, workspaceWritable: true, cwd: workspace, temporary: join(stateDir, "tmp", "sandbox-background"), network: false, runtimePaths: [dirname(process.execPath)], timeoutMs: 3000 });
    assert.equal(background.exitCode, 0, background.stderr);
    assert.equal(background.stdout, "foreground-done");
    assert.ok(Date.now() - started < 2500, "ordinary background child escaped Run cleanup");

    // Real single Managed Process Slot through the authenticated API.
    const processJob = await api("POST", "/api/v1/process/start", { goalId: goal.id, argv: ["/bin/sh", "-c", "printf managed-ok; sleep 1"], cwd: workspace, purpose: "E2E managed process", hardTimeoutSeconds: 10, environment: {} });
    assert.equal(processJob.state, "RUNNING");
    const secondResponse = await fetch(`${baseUrl}/api/v1/process/start`, { method: "POST", headers: { ...headers, "idempotency-key": randomUUID() }, body: JSON.stringify({ goalId: goal.id, argv: ["/bin/true"], cwd: workspace, purpose: "must be rejected", hardTimeoutSeconds: 2, environment: {} }) });
    assert.equal(secondResponse.status, 409);
    await waitUntil(async () => !(await api("GET", "/api/v1/process")).occupied, { timeoutMs: 10000 });
    assert.match((await api("GET", `/api/v1/process/log?processId=${processJob.id}`)).content, /managed-ok/);
    const processHistory = await api("GET", "/api/v1/process/jobs");
    assert.ok(processHistory.items.some((job) => job.id === processJob.id && job.state === "EXITED"));

    // Real isolated Chrome/CDP and side-effect Approval boundary.
    let blockedOriginHits = 0;
    let pagePort;
    const pageServer = createServer((request, response) => {
      if (request.url === "/must-not-load") blockedOriginHits += 1;
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><title>Pi E2E Page</title><main><h1>Visible structure</h1><img src="http://localhost:${pagePort}/must-not-load"><button id="safe">Expand</button><button id="submit" type="submit">Submit purchase</button></main>`);
    });
    await new Promise((resolvePromise) => pageServer.listen(0, "127.0.0.1", resolvePromise));
    try {
      pagePort = pageServer.address().port;
      config.browser.allowedDomains = ["127.0.0.1"];
      const browser = new BrowserAdapter(config, store, sandbox);
      const item = await store.readWorkItem(reviewed.id);
      const permission = await store.readPermissionSnapshot(goal.id, item.permissionSnapshotId);
      permission.allowBrowser = true; permission.network.domains = ["127.0.0.1"];
      permission.grants = [{ type: "network.access", expiresAt: new Date(Date.now() + 60000).toISOString(), requestedScope: { origin: `http://127.0.0.1:${pagePort}`, addresses: ["127.0.0.1"] } }];
      const browserContext = { role: "WORKER", goalId: goal.id, workItemId: item.id, sessionId: item.sessionId, runId: "run_00000000000000E2E1", permission };
      const fetched = await new ToolService(config, store, sandbox).webFetch({ url: `http://127.0.0.1:${pagePort}/` }, browserContext);
      assert.match(fetched.content, /Pi E2E Page/);
      await assert.rejects(browser.navigate(`http://127.0.0.1:${pagePort}/`, browserContext), { code: "APPROVAL_REQUIRED" });
      assert.equal(blockedOriginHits, 0, "browser subresource escaped the domain-scoped egress proxy");
      assert.ok(browser.sessions.get(browserContext.runId).egress.blocked.some((entry) => entry.url.includes("localhost")), "blocked browser egress was not audited");
      assert.match(JSON.stringify(await browser.structure(browserContext)), /Visible structure/);
      const screenshot = await browser.screenshot({ format: "png" }, browserContext);
      assert.ok(screenshot.byteLength > 100);
      await assert.rejects(browser.click({ selector: "#submit", action: "submit-form" }, browserContext), { code: "APPROVAL_REQUIRED" });
      assert.equal((await store.listApprovals({ goalId: goal.id, state: "PENDING" })).length, 2);
      await browser.closeAll();
    } finally {
      await new Promise((resolvePromise) => pageServer.close(resolvePromise));
    }

    // A Web UI-style reconnecting SSE client must not keep shutdown alive, and
    // the same installed instance must be able to start again immediately.
    const eventAbort = new AbortController();
    let eventConnections = 0;
    const reconnectingEvents = (async () => {
      while (!eventAbort.signal.aborted) {
        try {
          const response = await fetch(`${baseUrl}/api/v1/events`, { headers, signal: eventAbort.signal });
          if (!response.ok || !response.body) throw new Error(`event stream HTTP ${response.status}`);
          eventConnections += 1;
          const reader = response.body.getReader();
          while (!eventAbort.signal.aborted) {
            const { done } = await reader.read();
            if (done) break;
          }
        } catch (error) {
          if (eventAbort.signal.aborted) break;
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
        }
      }
    })();
    try {
      await waitUntil(() => eventConnections > 0);
      const stopStartedAt = Date.now();
      const stopped = await execFileAsync(cli, ["stop", "--config", configPath], { cwd: root, env: environment, timeout: 10000 });
      assert.equal(JSON.parse(stopped.stdout).stopped, true);
      assert.ok(Date.now() - stopStartedAt < 5000, `reconnecting SSE delayed Controller shutdown (${Date.now() - stopStartedAt} ms, CLI elapsed)`);
    } finally {
      eventAbort.abort();
      await reconnectingEvents;
    }
    if (service.exitCode === null) await new Promise((resolvePromise) => service.once("exit", resolvePromise));
    service = null;
    serviceOutput = "";
    service = spawn(cli, ["serve", "--front", "--config", configPath], { cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"] });
    service.stdout.on("data", (chunk) => { serviceOutput = `${serviceOutput}${chunk}`.slice(-50000); });
    service.stderr.on("data", (chunk) => { serviceOutput = `${serviceOutput}${chunk}`.slice(-50000); });
    await waitUntil(async () => (await fetch(`${baseUrl}/api/v1/health`)).ok, { message: `restarted service did not become reachable: ${serviceOutput}` });
    assert.equal((await api("GET", `/api/v1/goals/${goal.id}`)).workspacePath, workspace);

    const uninstallProcess = await api("POST", "/api/v1/process/start", { goalId: goal.id, argv: ["/bin/sh", "-c", "sleep 30"], cwd: workspace, purpose: "E2E uninstall guard", hardTimeoutSeconds: 40, environment: {} });
    assert.equal(uninstallProcess.state, "RUNNING");

    // A second service using this installed package must make uninstall fail
    // without stopping the selected service or removing any package files.
    const otherPort = await freePort();
    const otherEnvironment = {
      ...environment,
      PI_WORK_DATA_DIR: join(root, "other-data"),
      PI_WORK_STATE_DIR: join(root, "other-state"),
      PI_WORK_CACHE_DIR: join(root, "other-cache"),
      PI_WORK_TOKEN_FILE: join(root, "other-config", "api-token"),
      PI_WORK_PORT: String(otherPort),
    };
    otherService = spawn(cli, ["serve", "--front", "--config", configPath], { cwd: workspace, env: otherEnvironment, stdio: "ignore" });
    await waitUntil(async () => (await fetch(`http://127.0.0.1:${otherPort}/api/v1/health`)).ok, { message: "second service did not start" });
    await assert.rejects(
      execFileAsync(cli, ["uninstall", "--purge-data", "--restore-pi-profile", "--yes"], { cwd: workspace, env: environment, timeout: 30000, maxBuffer: 4 * 1024 * 1024 }),
      (error) => { assert.match(error.stderr, /Managed Process is active/); return true; },
    );
    assert.equal((await fetch(`${baseUrl}/api/v1/health`)).status, 200, "refused uninstall stopped the selected service");
    await access(join(packageRoot, "bin", "pi-work.js"));

    await assert.rejects(
      execFileAsync(cli, ["uninstall", "--purge-data", "--restore-pi-profile", "--yes"], { cwd: workspace, env: environment, timeout: 30000, maxBuffer: 4 * 1024 * 1024 }),
      (error) => { assert.match(error.stderr, /Managed Process is active/); return true; },
    );
    assert.equal((await fetch(`${baseUrl}/api/v1/health`)).status, 200, "Managed Process guard stopped the service");
    await assert.rejects(execFileAsync(join(projectRoot, "scripts", "install.sh"), [], { cwd: projectRoot, env: environment, timeout: 10000 }), (error) => { assert.match(error.stderr, /uninstall first|pi-work uninstall first/); return true; });
    await assert.rejects(execFileAsync(join(projectRoot, "scripts", "install.sh"), ["--replace", "--skip-checks"], { cwd: projectRoot, env: environment, timeout: 30000 }), (error) => { assert.match(error.stderr, /Managed Process is active/); return true; });
    assert.equal((await fetch(`${baseUrl}/api/v1/health`)).status, 200, "unapproved replacement stopped the service");
    assert.equal((await fetch(`http://127.0.0.1:${otherPort}/api/v1/health`)).status, 200, "unapproved replacement stopped another instance");
    // Persist the old schema/layout before replacement. Deletion must not depend
    // on new ownership markers or require recreating an existing abandoned Goal.
    const legacyDeleteGoal = await api("POST", "/api/v1/goals", { title: "Legacy cleanup", initialPrompt: "retained before upgrade", workspaceSubpath: "legacy-cleanup" });
    await api("POST", `/api/v1/goals/${legacyDeleteGoal.id}/control`, { action: "abandon" });
    await waitUntil(async () => (await api("GET", "/api/v1/status")).agentSlot.goalId !== legacyDeleteGoal.id);
    await waitUntil(async () => !(await store.readQueue()).jobs.some(job => job.goalId === legacyDeleteGoal.id && job.state === "RUNNING"));
    const legacyFile = join(legacyDeleteGoal.workspacePath, "original.txt");
    await writeFile(legacyFile, "must survive upgrade, then be deleted");
    const legacyRun = "run_00000000000000UPG1";
    await store.appendEvent("agent.lifecycle", { event: "old-run" }, { goalId: legacyDeleteGoal.id, runId: legacyRun });
    const legacyTemporary = join(stateDir, "tmp", legacyRun);
    await mkdir(legacyTemporary, { recursive: true });
    await writeFile(join(legacyTemporary, "old-cache"), "owned temporary");
    // Upgrade a pre-policy configuration, including its obsolete
    // broad form/upload requirements and absence of network/web/git sections.
    const legacyApproval = await store.requestApproval({ goalId: goal.id, workItemId: reviewed.id, runId: "run_00000000000000APV1", type: "filesystem.read", reason: "LEGACY_PENDING_EVIDENCE", requestedScope: { path: "/opt/legacy-e2e-evidence", access: "read", recursive: false } });
    const legacyApprovalIndex = await store.readIndex("approvals", legacyApproval.id);
    await writeFile(legacyApprovalIndex.path, JSON.stringify({ ...legacyApproval, expiresAt: "2020-01-01T00:00:00.000Z" }), { mode: 0o600 });
    const legacyNetworkConfigText = configText.replace(/^network:\n[\s\S]*?(?=^sandbox:)/m, "").replace("    - enter-sensitive-data\n", "    - enter-sensitive-data\n    - upload-file\n    - submit-form\n");
    assert.doesNotMatch(legacyNetworkConfigText, /^(network|web|git):/m);
    const legacyConfigText = legacyNetworkConfigText.replace("tokenLimit: null", "tokenLimit: 50000").replace("hardInputBudgetTokens: 1000000", "hardInputBudgetTokens: 170000").replace("defaultTtlMinutes: 0", "defaultTtlMinutes: 480").replace("deduplicateEquivalentRequests: true", "deduplicateEquivalentRequests: false");
    assert.notEqual(legacyConfigText, configText);
    await writeFile(configPath, legacyConfigText, { mode: 0o600 });
    const reinstall = await execFileAsync(join(projectRoot, "scripts", "install.sh"), ["--replace", "--stop-process", "--skip-checks"], { cwd: projectRoot, env: environment, timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    assert.match(reinstall.stdout, /Safely stopped 2 Pi Workbench service/);
    service = null; otherService = null;
    assert.equal((await readFile(tokenFile, "utf8")).trim(), token, "replacement rotated the user's token");
    assert.equal(await readFile(join(workspace, "mock-result.txt"), "utf8"), "Pi Workbench deterministic Worker completed.\n");
    const { loadConfig: loadInstalledConfig } = await import(pathToFileURL(join(packageRoot, "src/core/config.js")).href);
    const { ToolService: InstalledToolService } = await import(pathToFileURL(join(packageRoot, "src/tools/tool-service.js")).href);
    const upgradedConfig = await loadInstalledConfig({ path: configPath, environment });
    const installedDefaults = await loadInstalledConfig({ path: join(packageRoot, "config/default.yaml"), environment });
    for (const section of ["network", "web", "git"]) assert.deepEqual(upgradedConfig[section], installedDefaults[section], `${section}: old installation did not automatically adopt the new defaults`);
    assert.equal(upgradedConfig.worker.defaultBudget.tokenLimit, null);
    assert.equal(upgradedConfig.context.hardInputBudgetTokens, 1000000);
    assert.equal(upgradedConfig.permissions.approvals.defaultTtlMinutes, 0);
    assert.equal(upgradedConfig.permissions.approvals.deduplicateEquivalentRequests, true);
    assert.match(await readFile(configPath, "utf8"), /defaultTtlMinutes: 0/);
    assert.match(await readFile(configPath, "utf8"), /deduplicateEquivalentRequests: true/);
    const upgradedStore = new StateStore(upgradedConfig);
    const migratedApproval = await upgradedStore.readApproval(legacyApproval.id);
    assert.equal(migratedApproval.status, "PENDING");
    assert.equal(migratedApproval.expiresAt, null, "old pending request must not expire after package replacement");
    const preservedGoal = await upgradedStore.readGoal(goal.id);
    assert.ok(["ACTIVE", "NEEDS_REVIEW"].includes(preservedGoal.state), "safe stop may require review but must not lose the Goal");
    assert.equal(preservedGoal.activeCoreGoalRevision, 1);
    assert.equal(preservedGoal.workspacePath, workspace);
    assert.equal(preservedGoal.title, goal.title);
    const oldItem = await upgradedStore.readWorkItem(reviewed.id);
    const oldPermission = { ...await upgradedStore.readPermissionSnapshot(goal.id, oldItem.permissionSnapshotId), network: { mode: "browser-only", domains: ["example.org"] }, grants: [{ type: "network", requestedScope: { domain: "example.org", action: "fetch" } }] };
    const upgradedContext = { role: "WORKER", goalId: goal.id, workItemId: oldItem.id, sessionId: oldItem.sessionId, runId: "run_00000000000000E2E2", permission: oldPermission };
    const upgradedTools = new InstalledToolService(upgradedConfig, upgradedStore, sandbox);
    upgradedTools.network.lookup = async () => [{ address: "93.184.216.34", family: 4 }];
    assert.equal((await upgradedTools.allowedNetworkTarget("https://example.org/public", upgradedContext)).privateTarget, false);
    for (const name of ["web_download", "git_clone", "git_fetch", "git_pull", "git_push"]) assert.equal(typeof upgradedTools.handlers()[name], "function", name);
    await access(join(packageRoot, "scripts", "git-runner.mjs"));
    await assert.rejects(upgradedTools.git.execute("clone", { repository: "https://example.org/repo.git", directory: "upgraded-clone", branch: "main" }, upgradedContext), error => error.code === "APPROVAL_REQUIRED" && error.details.type === "git.transfer");
    await assert.rejects(access(join(workspace, "upgraded-clone")), "an unapproved Git operation must not write files during upgrade");
    assert.ok((await upgradedStore.listApprovals({ goalId: goal.id })).some(approval => approval.type === "git.transfer"));
    const { HttpController: InstalledController } = await import(pathToFileURL(join(packageRoot, "src/controller/http-server.js")).href);
    const { ProcessManager: InstalledProcesses } = await import(pathToFileURL(join(packageRoot, "src/process/process-manager.js")).href);
    const { StateStore: InstalledStore } = await import(pathToFileURL(join(packageRoot, "src/store/state-store.js")).href);
    const installedStore = new InstalledStore(upgradedConfig);
    const installedController = new InstalledController(upgradedConfig, { store: installedStore, processManager: new InstalledProcesses(upgradedConfig, installedStore, sandbox), scheduler: null });
    await installedController.start();
    try {
      const approvalModule = await fetch(`${baseUrl}/ui/approval-card.js`);
      assert.equal(approvalModule.status, 200);
      const approvalModuleText = await approvalModule.text();
      for (const choice of ["once", "goal", "deny", "deny-reason"]) assert.ok(approvalModuleText.includes(`"${choice}"`), choice);
      assert.match(await fetch(`${baseUrl}/`).then(response => response.text()), /id="approval-rejection-form"/);
      const designControlsModule = await fetch(`${baseUrl}/ui/goal-design-controls.js`);
      assert.equal(designControlsModule.status, 200);
      assert.match(await designControlsModule.text(), /STOPPING/);
      const upgradedUi = await fetch(`${baseUrl}/`).then(response => response.text());
      for (const id of ["goal-index", "goal-workspace", "goal-navigation", "goal-identity", "back-to-goals"]) assert.ok(upgradedUi.includes(`id="${id}"`), id);
      assert.match(upgradedUi, /class="primary-nav"/);
      const navigationModule = await fetch(`${baseUrl}/ui/navigation.js`);
      assert.equal(navigationModule.status, 200);
      const navigationText = await navigationModule.text();
      for (const id of ["core", "approvals", "status", "directions", "work", "logs"]) assert.ok(navigationText.includes(`id: "${id}"`), id);
      assert.match(navigationText, /export function groupByGoal/);
      assert.doesNotMatch(upgradedUi, /data-view="approvals"/);
      assert.match(upgradedUi, /id="system-approval-count"/);
      assert.match(upgradedUi, /id="theme-button"/);
      for (const id of ["theme-menu", "locale-menu"]) assert.match(upgradedUi, new RegExp(`id="${id}"[^>]*role="menu"`));
      assert.doesNotMatch(upgradedUi, /id="theme-select"/);
      assert.doesNotMatch(upgradedUi, /id="token-button"/);
      assert.match(upgradedUi, /<button id="connection"[^>]*aria-controls="token-dialog"/);
      for (const file of ["theme-init.js", "theme.js", "header-menus.js", "connection-control.js"]) assert.equal((await fetch(`${baseUrl}/ui/${file}`)).status, 200, file);
      const icon = await fetch(`${baseUrl}/ui/favicon.svg`);
      assert.equal(icon.status, 200); assert.equal(icon.headers.get("content-type"), "image/svg+xml");
      const thisTime = await api("POST", `/api/v1/approvals/${migratedApproval.id}/decision`, { decision: "approve", grantMode: "once" }, { "if-match": `"${migratedApproval.revision}"` });
      assert.equal(thisTime.grantMode, "once");
      assert.equal(thisTime.boundWorkItemId, null);
      assert.equal(thisTime.expiresAt, null);
      for (const [name, args, expectedStatus, expectedMode] of [
        ["goal", ["approve", "--always"], "APPROVED", "goal"],
        ["reject", ["deny"], "DENIED", null],
        ["because", ["deny", "--because", "Use public evidence instead"], "DENIED", null],
      ]) {
        const approval = await installedStore.requestApproval({ goalId: goal.id, workItemId: reviewed.id, runId: "run_00000000000000APV1", type: "filesystem.read", reason: `Installed CLI ${name}`, requestedScope: { path: `/opt/installed-cli-${name}`, access: "read", recursive: false } });
        const result = await execFileAsync(cli, ["approval", args[0], approval.id, ...args.slice(1)], { cwd: workspace, env: environment, timeout: 30000 });
        const decided = JSON.parse(result.stdout);
        assert.equal(decided.status, expectedStatus);
        assert.equal(decided.grantMode, expectedMode);
        if (name === "because") assert.equal(decided.rejectionReason, "Use public evidence instead");
      }
      assert.equal(await readFile(legacyFile, "utf8"), "must survive upgrade, then be deleted");
      const oldGoal = await api("GET", `/api/v1/goals/${legacyDeleteGoal.id}`);
      assert.equal(oldGoal.state, "ABANDONED");
      const script = await fetch(`${baseUrl}/ui/app.js`);
      assert.match(await script.text(), /canDeleteGoal\(goal\)/);
      const deletionModule = await fetch(`${baseUrl}/ui/goal-deletion.js`);
      assert.equal(deletionModule.status, 200);
      assert.match(await deletionModule.text(), /method: "DELETE"/);
      const result = await api("DELETE", `/api/v1/goals/${oldGoal.id}`, { confirmGoalId: oldGoal.id }, { "if-match": `"${oldGoal.revision}"` });
      assert.equal(result.deleted, true);
      await assert.rejects(access(legacyDeleteGoal.workspacePath), { code: "ENOENT" });
      await assert.rejects(access(legacyTemporary), { code: "ENOENT" });
      assert.equal((await fetch(`${baseUrl}/api/v1/goals/${oldGoal.id}`, { headers })).status, 404);
      assert.equal(await readFile(join(workspace, "mock-result.txt"), "utf8"), "Pi Workbench deterministic Worker completed.\n");
      assert.equal(await installedStore.token(), token);
    } finally { await installedController.close(); }
    const uninstall = await execFileAsync(cli, ["uninstall", "--stop-process", "--purge-data", "--restore-pi-profile", "--yes"], { cwd: workspace, env: environment, timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
    service = null;
    installed = false;
    assert.match(uninstall.stdout, /Using Pi executable:/);
    assert.equal(await treeDigest(piAgentDir), cleanPiDigest, `isolated Pi settings were not restored exactly\nuninstall output:\n${uninstall.stdout}\nremaining tree:\n${(await treeListing(piAgentDir)).join("\n")}`);
    await assert.rejects(access(join(prefix, "lib", "node_modules", "pi-workbench")));
    await assert.rejects(lstat(cli), { code: "ENOENT" }, "dangling CLI symlink remains after uninstall");
    await assert.rejects(lstat(join(prefix, ".pi-workbench-installing")), { code: "ENOENT" });
    assert.equal(await treeDigest(originalPiDirectory), originalPiDigest, "the provided clean Pi profile changed during isolated testing");
  } finally {
    await stopChild(otherService);
    if (installed) {
      await execFileAsync(join(projectRoot, "scripts", "uninstall.sh"), ["--pi", piExecutable, "--pi-agent-dir", piAgentDir, "--prefix", prefix, "--stop-process", "--purge-data", "--restore-pi-profile", "--yes"], { cwd: projectRoot, env: environment, timeout: 30000 }).catch(() => {});
    }
    await stopChild(service);
    await rm(root, { recursive: true, force: true });
  }
});
