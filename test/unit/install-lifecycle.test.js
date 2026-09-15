import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { discoverPi } from "../../scripts/pi-discovery.mjs";
import { scanPiWorkProcesses } from "../../scripts/process-scan.mjs";
import { installPrefixForPackageRoot, uninstallArguments } from "../../src/cli/uninstall.js";
import { assertPackageNotUninstalling, UNINSTALL_BARRIER_NAME } from "../../src/install/lifecycle.js";
import { checkPackageBin } from "../../src/install/package-bin.js";
import { prepareUninstall } from "../../scripts/uninstall-preflight.mjs";

const projectRoot = resolve(new URL("../..", import.meta.url).pathname);
const execFileAsync = promisify(execFile);

async function waitUntil(callback, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await callback();
    if (value) return value;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
  throw new Error("condition timed out");
}

test("Pi discovery resolves an npm-global executable, package, prefix, and agent profile", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-workbench-discovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prefix = join(root, "npm-prefix");
  const packageRoot = join(prefix, "lib", "node_modules", "@earendil-works", "pi-coding-agent");
  const executable = join(packageRoot, "dist", "bundle", "cli.js");
  await mkdir(join(prefix, "bin"), { recursive: true });
  await mkdir(join(packageRoot, "dist", "bundle"), { recursive: true });
  await writeFile(join(packageRoot, "package.json"), '{"name":"@earendil-works/pi-coding-agent","bin":{"pi":"dist/bundle/cli.js"}}\n');
  await writeFile(executable, "#!/usr/bin/env node\n");
  await chmod(executable, 0o755);
  await symlink(executable, join(prefix, "bin", "pi"));

  const agentDir = join(root, "custom-pi-agent");
  const discovered = await discoverPi({ environment: { HOME: root, PATH: join(prefix, "bin"), PI_CODING_AGENT_DIR: agentDir } });
  assert.equal(discovered.executable, join(prefix, "bin", "pi"));
  assert.equal(discovered.realExecutable, executable);
  assert.equal(discovered.packageRoot, packageRoot);
  assert.equal(discovered.npmPrefix, prefix);
  assert.equal(discovered.agentDir, agentDir);
});

test("bin cleanup removes an owned dangling npm link but preserves other executables", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-workbench-bin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "bin"));
  const bin = join(root, "bin", "pi-work");
  await symlink("../lib/node_modules/pi-workbench/bin/pi-work.js", bin);
  assert.equal((await checkPackageBin(root)).removed, false);
  assert.equal((await checkPackageBin(root, { removeResidual: true })).removed, true);
  await assert.rejects(lstat(bin), { code: "ENOENT" });
  await symlink("/tmp/unrelated-command", bin);
  await assert.rejects(checkPackageBin(root, { removeResidual: true }), /owned by another installation/);
  assert.equal(await readlink(bin), "/tmp/unrelated-command");
  await rm(bin); await writeFile(bin, "user command");
  await assert.rejects(checkPackageBin(root, { removeResidual: true }), /unowned non-symlink/);
});

test("uninstall checks every instance and approval before stopping, and does not infer managed-process consent", async () => {
  const entries = [1, 2].map((pid) => ({ type: "cli", command: "serve", pid, startTimeTicks: "123", cwd: "/tmp", configPath: `${pid}.yaml`, configurationEnvironment: {} }));
  const stopped = [];
  let active = false;
  const dependencies = {
    async scan() { return entries; },
    async loadConfig(options) { return { paths: { stateDir: options.path } }; },
    async readJson(path) { return { pid: path.includes("1.yaml") ? 1 : 2, processStartTime: "123" }; },
    clientFor() { return { async get() { return { occupied: active }; } }; },
    async approve(question, explicit) { if (!explicit) throw new Error(`approval required: ${question}`); },
    async stop(config, client, flags) { stopped.push({ config, flags }); return { stopped: true }; },
  };
  await assert.rejects(prepareUninstall({ packageRoot: "/tmp/mock", ignoredPid: 99 }, dependencies), /approval required/);
  assert.equal(stopped.length, 0);
  await prepareUninstall({ packageRoot: "/tmp/mock", stopService: true }, dependencies);
  assert.equal(stopped.length, 2);
  assert.ok(stopped.every((plan) => plan.flags["stop-process"] === false), "new processes after service-only approval must not be stopped without consent");
  stopped.length = 0; active = true;
  await assert.rejects(prepareUninstall({ packageRoot: "/tmp/mock", stopService: true }, dependencies), /Managed Process is active/);
  assert.equal(stopped.length, 0);
  await prepareUninstall({ packageRoot: "/tmp/mock", stopProcess: true }, dependencies);
  assert.equal(stopped.length, 2);
  assert.ok(stopped.every((plan) => plan.flags["stop-process"]));
  entries.push({ type: "cli", command: "tui", pid: 3 }); stopped.length = 0;
  await assert.rejects(prepareUninstall({ packageRoot: "/tmp/mock", stopProcess: true }, dependencies), /Exit these CLI\/TUI sessions first/);
  assert.equal(stopped.length, 0);
});

test("uninstall derives its npm prefix and a barrier refuses new lifecycle work", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-workbench-uninstall-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packageRoot = join(root, "prefix", "lib", "node_modules", "pi-workbench");
  await mkdir(packageRoot, { recursive: true });
  assert.equal(installPrefixForPackageRoot(packageRoot), join(root, "prefix"));
  assert.deepEqual(uninstallArguments({ "stop-process": true, "purge-data": true, yes: true }, packageRoot), ["--prefix", join(root, "prefix"), "--stop-process", "--purge-data", "--yes"]);
  await assertPackageNotUninstalling(packageRoot);
  await mkdir(join(packageRoot, UNINSTALL_BARRIER_NAME));
  await assert.rejects(assertPackageNotUninstalling(packageRoot), /being uninstalled/);
  await rm(join(packageRoot, UNINSTALL_BARRIER_NAME), { recursive: true });
  await mkdir(join(root, "prefix", ".pi-workbench-installing"));
  await assert.rejects(assertPackageNotUninstalling(packageRoot), /being installed/);
});

test("Pi profile restoration preflight is read-only and refuses invalid cleanup paths", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-workbench-profile-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, "pi-agent"); const manifest = join(root, "baseline.json");
  await mkdir(profile); await writeFile(join(profile, "settings.json"), "{}\n");
  const environment = { ...process.env, HOME: root }; delete environment.NODE_TEST_CONTEXT;
  const run = (action) => execFileAsync(process.execPath, [join(projectRoot, "scripts", "pi-profile.mjs"), action, profile, manifest], { env: environment });
  await run("capture");
  await writeFile(join(profile, "generated.txt"), "preserve until explicitly restored\n");
  await run("validate");
  assert.equal(await readFile(join(profile, "generated.txt"), "utf8"), "preserve until explicitly restored\n");
  const baseline = JSON.parse(await readFile(manifest, "utf8"));
  baseline.entries.push({ path: "../outside", type: "file" });
  await writeFile(manifest, JSON.stringify(baseline));
  await assert.rejects(run("validate"), /unsafe path/);
  assert.equal(await readFile(join(profile, "settings.json"), "utf8"), "{}\n");
});

test("process scan identifies another command using the same Pi Workbench package", async (t) => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", join(projectRoot, "bin", "pi-work.js"), "serve", "--config", "/tmp/other-pi-work.yaml"], { stdio: "ignore" });
  const managed = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    env: {
      ...process.env,
      PI_WORK_MANAGED_PACKAGE_ROOT: projectRoot,
      PI_WORK_MANAGED_STATE_DIR: "/tmp/other-pi-work-state",
      PI_WORK_MANAGED_PROCESS_ID: "process_test",
    },
    stdio: "ignore",
  });
  t.after(() => { try { child.kill("SIGKILL"); } catch {} });
  t.after(() => { try { managed.kill("SIGKILL"); } catch {} });
  const found = await waitUntil(async () => (await scanPiWorkProcesses(projectRoot)).find((entry) => entry.pid === child.pid));
  const managedFound = await waitUntil(async () => (await scanPiWorkProcesses(projectRoot)).find((entry) => entry.pid === managed.pid));
  assert.equal(found.type, "cli");
  assert.equal(found.command, "serve");
  assert.equal(found.configPath, "/tmp/other-pi-work.yaml");
  assert.equal(managedFound.type, "managed-process");
  assert.equal(managedFound.managedProcessId, "process_test");
});
