import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { appendFile, lstat, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fixture } from "../helpers.js";
import { StateStore } from "../../src/store/state-store.js";
import { scanPiWorkProcesses } from "../../scripts/process-scan.mjs";
import { prepareUninstall } from "../../scripts/uninstall-preflight.mjs";

const execFileAsync = promisify(execFile);
const cli = new URL("../../bin/pi-work.js", import.meta.url).pathname;
const packageRoot = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");

async function freePort() {
  const server = createServer();
  await new Promise((resolvePromise, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolvePromise));
  const port = server.address().port;
  await new Promise(resolvePromise => server.close(resolvePromise));
  return port;
}

function environment(fx) {
  return { ...process.env, PI_WORK_CONFIG: "", HOME: fx.root, PI_CODING_AGENT_DIR: join(fx.root, "pi-agent"), PI_WORK_DATA_DIR: fx.config.paths.dataDir, PI_WORK_STATE_DIR: fx.config.paths.stateDir, PI_WORK_CACHE_DIR: fx.config.paths.cacheDir, PI_WORK_WORKSPACE_ROOT: fx.config.paths.workspaceRoot, PI_WORK_TOKEN_FILE: fx.config.service.tokenFile, PI_WORK_PORT: String(fx.config.service.port), PI_WORK_HOST: "0.0.0.0", PI_WORK_PI_EXECUTABLE: process.execPath };
}

function run(fx, args) { return execFileAsync(process.execPath, [cli, ...args], { env: environment(fx), timeout: 20_000 }); }

async function waitUntil(callback) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const value = await callback(); if (value) return value;
    await new Promise(resolvePromise => setTimeout(resolvePromise, 30));
  }
  throw new Error("condition timed out");
}

async function stop(fx) { await run(fx, ["stop", "--keep-process"]).catch(() => {}); }

test("temporary background Token is printed, stays memory-only, and reverts to the untouched file Token after exit", { timeout: 35_000 }, async t => {
  const fx = await fixture({ port: await freePort() });
  t.after(async () => { await stop(fx); await fx.cleanup(); });
  const store = await new StateStore(fx.config).initialize();
  const oldToken = await store.token();
  const originalFile = await readFile(fx.config.service.tokenFile, "utf8");
  const token = "TempToken_12";
  const launching = run(fx, ["serve", "--set-token", token]);
  const launcherPid = launching.child.pid;
  const result = await launching; // The CLI process has actually exited here.
  const started = JSON.parse(result.stdout);
  assert.equal(started.background, true);
  assert.equal(started.apiToken, token, "launcher prints the effective temporary Token");
  assert.equal(started.tokenSource, "temporary");
  assert.equal(started.host, "0.0.0.0");
  assert.equal(started.url, `http://127.0.0.1:${fx.config.service.port}`);
  assert.notEqual(started.pid, launcherPid);
  const raw = await readFile(`/proc/${started.pid}/stat`, "utf8");
  const fields = raw.slice(raw.lastIndexOf(")") + 2).split(/\s+/);
  assert.notEqual(Number(fields[1]), launcherPid, "parent CLI exited and the Controller was reparented");
  assert.equal(Number(fields[2]), started.pid, "independent process group");
  assert.equal(Number(fields[3]), started.pid, "independent session (setsid), not the terminal session");
  assert.equal((await stat(started.logFile)).mode & 0o777, 0o600);
  assert.equal((await stat(started.tokenFile)).mode & 0o777, 0o600);
  const cmdline = await readFile(`/proc/${started.pid}/cmdline`, "utf8");
  const env = await readFile(`/proc/${started.pid}/environ`, "utf8");
  const consoleOutput = await readFile(started.logFile, "utf8");
  const runtimeText = await readFile(join(fx.config.paths.stateDir, "service.json"), "utf8");
  const runtime = JSON.parse(runtimeText);
  for (const text of [result.stderr, cmdline, env, consoleOutput, runtimeText]) assert.ok(!text.includes(token), "temporary Token is never persisted or leaked through daemon argv/env/logs");
  assert.ok((await lstat(runtime.localTokenSocket)).isSocket());
  assert.equal((await stat(runtime.localTokenSocket)).mode & 0o777, 0o600);
  assert.equal(await readFile(fx.config.service.tokenFile, "utf8"), originalFile);
  assert.match(consoleOutput, /Bind address: 0\.0\.0\.0/);
  const status = await run(fx, ["status", "--json"]);
  assert.ok(JSON.parse(status.stdout).runtime);
  const unauthorized = await fetch(`${started.url}/api/v1/status`);
  assert.equal(unauthorized.status, 401);
  assert.equal((await fetch(`${started.url}/api/v1/status`, { headers: { authorization: `Bearer ${oldToken}` } })).status, 401);
  assert.equal((await fetch(`${started.url}/api/v1/status`, { headers: { authorization: `Bearer ${token}` } })).status, 200);
  // A detached child must survive a terminal/session hangup too, not just exit.
  process.kill(started.pid, "SIGHUP");
  await new Promise(resolvePromise => setTimeout(resolvePromise, 100));
  assert.equal((await fetch(`${started.url}/api/v1/health`)).status, 200);
  const otherToken = "must-not-replace-live-token-0123456789";
  await assert.rejects(run(fx, ["serve", "-b", "--set-token", otherToken]), /Background startup failed/);
  assert.equal(await store.token(), oldToken, "duplicate startup must not touch the historical Token");
  assert.equal((await fetch(`${started.url}/api/v1/status`, { headers: { authorization: `Bearer ${token}` } })).status, 200);
  await run(fx, ["init"]);
  assert.equal(await readFile(fx.config.service.tokenFile, "utf8"), originalFile, "init cannot overwrite the historical file or reset the live override");
  const processes = (await scanPiWorkProcesses(packageRoot)).filter(entry => entry.pid === started.pid);
  assert.equal(processes.length, 1);
  assert.equal(processes[0].command, "serve");
  const dependencies = { scan: async () => processes, approve: async (question, explicit) => { if (!explicit) throw new Error("safe-stop approval required"); } };
  await assert.rejects(prepareUninstall({ packageRoot }, dependencies), /safe-stop approval required/);
  assert.equal((await fetch(`${started.url}/api/v1/health`)).status, 200);
  const logResult = await run(fx, ["logs", "--console", "--limit", "10"]);
  assert.match(logResult.stdout, /Bind address: 0\.0\.0\.0/);
  assert.ok(!logResult.stdout.includes(token));
  const stopped = await prepareUninstall({ packageRoot, stopService: true }, dependencies);
  assert.equal(stopped.stoppedServices, 1);
  assert.equal(await readFile(fx.config.service.tokenFile, "utf8"), originalFile);
  await assert.rejects(lstat(runtime.localTokenSocket), { code: "ENOENT" });
  const restarted = JSON.parse((await run(fx, ["serve", "--background"])).stdout);
  assert.equal(restarted.apiToken, oldToken, "next launch prints and uses the original file Token");
  assert.equal(restarted.tokenSource, "file");
  assert.equal((await fetch(`${restarted.url}/api/v1/status`, { headers: { authorization: `Bearer ${oldToken}` } })).status, 200);
  assert.equal((await fetch(`${restarted.url}/api/v1/status`, { headers: { authorization: `Bearer ${token}` } })).status, 401);
});

test("foreground opt-in remains attached and console follow exits without stopping the Controller", { timeout: 25_000 }, async t => {
  const fx = await fixture({ port: await freePort() });
  t.after(async () => { await stop(fx); await fx.cleanup(); });
  const started = JSON.parse((await run(fx, ["serve", "-b", "--host", "127.0.0.1"])).stdout);
  const originalFile = await readFile(fx.config.service.tokenFile, "utf8");
  assert.equal(started.apiToken, originalFile.trim(), "default background launch prints its file Token");
  assert.equal(started.host, "127.0.0.1");
  const follower = spawn(process.execPath, [cli, "logs", "--console", "--follow", "--limit", "1"], { env: environment(fx), stdio: ["ignore", "pipe", "pipe"] });
  let followed = ""; follower.stdout.on("data", chunk => { followed += chunk.toString(); });
  const ended = new Promise(resolvePromise => follower.once("exit", code => resolvePromise(code)));
  t.after(() => { if (follower.exitCode === null) follower.kill("SIGTERM"); });
  await waitUntil(() => followed.includes("Network access") || followed.includes("Bind address"));
  await appendFile(started.logFile, "console-follow-probe\n");
  await waitUntil(() => followed.includes("console-follow-probe"));
  follower.kill("SIGINT");
  assert.equal(await ended, 0);
  assert.equal((await fetch(`${started.url}/api/v1/health`)).status, 200, "Ctrl-C stopped only the viewer");
  await stop(fx);
  const foregroundToken = "foreground-test-token-0123456789abcdef";
  const foreground = spawn(process.execPath, [cli, "serve", "-f", "--hide-token", "--set-token", foregroundToken], { env: environment(fx), stdio: ["ignore", "pipe", "pipe"] });
  let output = ""; foreground.stdout.on("data", chunk => { output += chunk.toString(); });
  t.after(() => { if (foreground.exitCode === null) foreground.kill("SIGTERM"); });
  const foregroundEnded = new Promise(resolvePromise => foreground.once("exit", code => resolvePromise(code)));
  await waitUntil(() => output.includes("Bind address"));
  assert.equal(JSON.parse(await readFile(join(fx.config.paths.stateDir, "service.json"), "utf8")).pid, foreground.pid);
  assert.equal(foreground.exitCode, null, "foreground CLI stays attached");
  assert.equal(await readFile(fx.config.service.tokenFile, "utf8"), originalFile);
  assert.ok(!output.includes(foregroundToken), "--hide-token also applies to a foreground replacement");
  assert.equal((await fetch(`${started.url}/api/v1/status`, { headers: { authorization: `Bearer ${foregroundToken}` } })).status, 200);
  foreground.kill("SIGTERM");
  assert.equal(await foregroundEnded, 0);
});

test("hide-token suppresses the launcher's temporary Token, while foreground prints its effective Token", { timeout: 25_000 }, async t => {
  const fx = await fixture({ port: await freePort() });
  t.after(async () => { await stop(fx); await fx.cleanup(); });
  const hiddenToken = "HiddenTok_12";
  const result = await run(fx, ["serve", "--hide-token", "--set-token", hiddenToken]);
  const started = JSON.parse(result.stdout);
  assert.equal(started.tokenSource, "temporary");
  assert.equal(Object.hasOwn(started, "apiToken"), false);
  assert.ok(!result.stdout.includes(hiddenToken));
  const original = await readFile(fx.config.service.tokenFile, "utf8");
  assert.notEqual(original.trim(), hiddenToken, "first-ever temporary launch still creates an independent default file Token");
  await run(fx, ["status"]);
  await stop(fx);
  const visibleToken = "VisibleTok12";
  const child = spawn(process.execPath, [cli, "serve", "--front", "--set-token", visibleToken], { env: environment(fx), stdio: ["ignore", "pipe", "pipe"] });
  let output = ""; child.stdout.on("data", chunk => { output += chunk.toString(); });
  const ended = new Promise(resolvePromise => child.once("exit", code => resolvePromise(code)));
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  await waitUntil(() => output.includes(`API Token: ${visibleToken}`));
  assert.equal(await readFile(fx.config.service.tokenFile, "utf8"), original);
  assert.equal((await fetch(`${started.url}/api/v1/status`, { headers: { authorization: `Bearer ${visibleToken}` } })).status, 200);
  await stop(fx);
  assert.equal(await ended, 0);
});

test("after a temporary-Token Controller crashes the next plain serve recovers its socket and uses the original file Token", { timeout: 25_000 }, async t => {
  const fx = await fixture({ port: await freePort() });
  t.after(async () => { await stop(fx); await fx.cleanup(); });
  const store = await new StateStore(fx.config).initialize();
  const original = await readFile(fx.config.service.tokenFile, "utf8");
  const child = spawn(process.execPath, [cli, "serve", "--front", "--hide-token", "--set-token", "CrashToken12"], { env: environment(fx), stdio: ["ignore", "pipe", "pipe"] });
  let output = ""; child.stdout.on("data", chunk => { output += chunk.toString(); });
  const ended = new Promise(resolvePromise => child.once("exit", (code, signal) => resolvePromise(signal)));
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM"); });
  await waitUntil(() => output.includes("Bind address"));
  const runtime = JSON.parse(await readFile(join(fx.config.paths.stateDir, "service.json"), "utf8"));
  child.kill("SIGKILL");
  assert.equal(await ended, "SIGKILL");
  assert.equal(await store.token(), original.trim());
  const restarted = JSON.parse((await run(fx, ["serve"])).stdout);
  assert.equal(restarted.apiToken, original.trim());
  assert.equal(restarted.tokenSource, "file");
  await assert.rejects(lstat(runtime.localTokenSocket), { code: "ENOENT" });
  assert.equal((await fetch(`${restarted.url}/api/v1/status`, { headers: { authorization: "Bearer CrashToken12" } })).status, 401);
  assert.equal(await readFile(fx.config.service.tokenFile, "utf8"), original);
});

test("a temporary override cannot change another instance sharing the historical Token file", { timeout: 25_000 }, async t => {
  const first = await fixture({ port: await freePort() });
  const second = await fixture({ port: await freePort() });
  second.config.service.tokenFile = first.config.service.tokenFile;
  t.after(async () => { await stop(second); await stop(first); await second.cleanup(); await first.cleanup(); });
  const store = await new StateStore(first.config).initialize();
  const original = await store.token();
  const current = JSON.parse((await run(first, ["serve", "--set-token", "FirstToken12"])).stdout);
  const other = JSON.parse((await run(second, ["serve"])).stdout);
  assert.equal(other.apiToken, original);
  assert.equal(await store.token(), original);
  for (const fx of [first, second]) await run(fx, ["status"]);
  assert.equal((await fetch(`${current.url}/api/v1/status`, { headers: { authorization: `Bearer ${original}` } })).status, 401);
  assert.equal((await fetch(`${other.url}/api/v1/status`, { headers: { authorization: `Bearer ${original}` } })).status, 200);
  assert.equal((await fetch(`${other.url}/api/v1/status`, { headers: { authorization: "Bearer FirstToken12" } })).status, 401);
});

test("serve rejects invalid tokens, conflicting modes, and reports bind errors without changing the token", { timeout: 20_000 }, async t => {
  const fx = await fixture({ port: await freePort() });
  t.after(async () => { await stop(fx); await fx.cleanup(); });
  const store = await new StateStore(fx.config).initialize();
  const token = await store.token();
  await assert.rejects(run(fx, ["serve", "-b", "-f"]), /mutually exclusive/);
  await assert.rejects(run(fx, ["serve", "--set-token", "short"]), /12–4096/);
  await assert.rejects(run(fx, ["serve", "--set-token", "a".repeat(11)]), /12–4096/);
  await assert.rejects(run(fx, ["serve", "--set-token"]), /requires a value/);
  await assert.rejects(run(fx, ["logs", "--follow"]), /requires --console/);
  await assert.rejects(run(fx, ["logs", "--console", "--goal", "goal_0123456789ABCDEF"]), /--goal filters structured events/);
  const blocker = createServer();
  await new Promise(resolvePromise => blocker.listen(fx.config.service.port, "127.0.0.1", resolvePromise));
  t.after(() => new Promise(resolvePromise => blocker.close(resolvePromise)));
  await assert.rejects(run(fx, ["serve", "--set-token", "must-not-replace-on-bind-failure"]), /EADDRINUSE/);
  assert.equal(await store.token(), token);
});
