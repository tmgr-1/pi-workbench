import test from "node:test";
import assert from "node:assert/strict";
import { chmod, lstat, readFile, writeFile } from "node:fs/promises";
import { fixture } from "../helpers.js";
import { StateStore } from "../../src/store/state-store.js";
import { processIdentity } from "../../src/sandbox/sandbox-adapter.js";
import { clearStaleRuntimeSocket, readRuntimeToken, RuntimeCredentials, runtimeTokenSocketPath } from "../../src/core/runtime-credentials.js";

test("private runtime credential channel is 0600, bound to a live PID, and removed without changing the file Token", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  await new StateStore(fx.config).initialize();
  const original = await readFile(fx.config.service.tokenFile, "utf8");
  const channel = new RuntimeCredentials(fx.config, () => "TempToken_12");
  t.after(() => channel.close());
  await channel.start();
  const path = runtimeTokenSocketPath(fx.config);
  const identity = await processIdentity(process.pid);
  const runtime = { pid: process.pid, processStartTime: identity.startTimeTicks, localTokenSocket: path };
  assert.ok((await lstat(path)).isSocket(), "socket file contains no Token bytes");
  assert.equal((await lstat(path)).mode & 0o777, 0o600);
  assert.equal(await readRuntimeToken(fx.config, runtime), "TempToken_12");
  await assert.rejects(readRuntimeToken(fx.config, { ...runtime, processStartTime: `${runtime.processStartTime}0` }), { code: "AUTH_REQUIRED" });
  await assert.rejects(readRuntimeToken(fx.config, { ...runtime, localTokenSocket: `${path}.other` }), { code: "AUTH_REQUIRED" });
  await chmod(path, 0o666);
  await assert.rejects(readRuntimeToken(fx.config, runtime), { code: "AUTH_REQUIRED" });
  await chmod(path, 0o600);
  await assert.rejects(clearStaleRuntimeSocket(fx.config), /still in use/);
  await channel.close();
  await assert.rejects(lstat(path), { code: "ENOENT" });
  assert.equal(await readFile(fx.config.service.tokenFile, "utf8"), original);
});

test("runtime credential recovery refuses an unrelated regular file", async t => {
  const fx = await fixture(); t.after(() => fx.cleanup());
  await new StateStore(fx.config).initialize();
  const path = runtimeTokenSocketPath(fx.config);
  await writeFile(path, "not a pi-work credential channel");
  await assert.rejects(clearStaleRuntimeSocket(fx.config), { code: "REVISION_CONFLICT" });
  assert.equal(await readFile(path, "utf8"), "not a pi-work credential channel");
});
