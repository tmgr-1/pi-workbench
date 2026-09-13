import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { discoverPi } from "../../scripts/pi-discovery.mjs";
import { scanPiWorkProcesses } from "../../scripts/process-scan.mjs";
import { installPrefixForPackageRoot, uninstallArguments } from "../../src/cli/uninstall.js";
import { assertPackageNotUninstalling, UNINSTALL_BARRIER_NAME } from "../../src/install/lifecycle.js";

const projectRoot = resolve(new URL("../..", import.meta.url).pathname);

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
