import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ToolService } from "../../src/tools/tool-service.js";
import { StateStore } from "../../src/store/state-store.js";
import { fixture } from "../helpers.js";

test("Worker /tmp file and Shell paths map to one private Run directory", async (t) => {
  const fx = await fixture();
  t.after(() => fx.cleanup());
  const store = await new StateStore(fx.config).initialize();
  let shellOptions = null;
  const sandbox = {
    async run(_command, options) {
      shellOptions = options;
      return { exitCode: 0, signal: null, stdout: "", stderr: "", truncated: false, timedOut: false };
    },
  };
  const tools = new ToolService(fx.config, store, sandbox);
  const context = {
    role: "WORKER",
    goalId: "goal_00000000000000ABCD",
    workItemId: "work_00000000000000ABCD",
    sessionId: "session_000000000000ABCD",
    runId: "run_00000000000000ABCD",
    permission: { workspace: fx.workspace, readableRoots: [fx.workspace, "/tmp"], writableRoots: [fx.workspace, "/tmp"], allowShell: true, network: { domains: [] }, grants: [] },
  };
  const written = await tools.write({ path: "/tmp/private.txt", content: "private" }, context);
  assert.equal(written.path, "/tmp/private.txt");
  const privateRoot = join(fx.config.paths.stateDir, "tmp", context.runId, "root");
  assert.equal(await readFile(join(privateRoot, "private.txt"), "utf8"), "private");
  await tools.bash({ command: "pwd", cwd: "/tmp" }, context);
  assert.equal(shellOptions.cwd, privateRoot);
  assert.equal(shellOptions.temporary, privateRoot);
  assert.equal(shellOptions.cleanupTemporary, false);
});

test("loopback web fetch requires an exact Approval and pins the approved address", async () => {
  let approvals = 0;
  const store = {
    async requestApproval() { approvals += 1; return { id: "approval_0000000000ABCD" }; },
    async createContext(_goalId, input) { return { id: "context_000000000000ABCD", mediaType: "text/plain", byteLength: Buffer.byteLength(input.content) }; },
  };
  const config = {
    context: { objectizeToolOutputAfterBytes: 1024 },
  };
  const tools = new ToolService(config, store, null);
  const context = {
    role: "WORKER",
    goalId: "goal_00000000000000ABCD",
    workItemId: "work_00000000000000ABCD",
    sessionId: "session_000000000000ABCD",
    runId: "run_00000000000000ABCD",
    permission: { network: { domains: ["127.0.0.1"] }, grants: [] },
  };
  await assert.rejects(tools.allowedNetworkTarget("http://127.0.0.1/", context), { code: "APPROVAL_REQUIRED" });
  assert.equal(approvals, 1);

  context.permission.grants = [{ type: "network.access", expiresAt: new Date(Date.now() + 60000).toISOString(), requestedScope: { origin: "http://127.0.0.1", addresses: ["127.0.0.1"] } }];
  const target = await tools.allowedNetworkTarget("http://127.0.0.1/probe", context);
  assert.equal(target.url.hostname, "127.0.0.1");
  assert.equal(target.endpoint.address, "127.0.0.1");
});
