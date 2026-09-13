import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandWithLimits, SandboxAdapter } from "../../src/sandbox/sandbox-adapter.js";

test("sandbox resource limits are argv-safe and applied through prlimit", () => {
  assert.deepEqual(commandWithLimits(["/bin/echo", "a b"], {}), ["/bin/echo", "a b"]);
  assert.deepEqual(commandWithLimits(["/bin/echo", "a b"], { maxProcesses: 8, maxMemoryMb: 64, maxFileBytes: 1024 }), [
    "/usr/bin/prlimit", "--core=0", "--nproc=8", "--as=67108864", "--fsize=1024", "--", "/bin/echo", "a b",
  ]);
});

test("sandbox workload stays in the outer detached process group", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-work-sandbox-argv-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  const temporary = join(root, "temporary");
  await mkdir(workspace);
  const sandbox = new SandboxAdapter({
    sandbox: { linuxBackend: "bubblewrap" },
    permissions: { environmentAllowlist: [] },
  });

  const arguments_ = await sandbox.buildArguments({
    workspace,
    cwd: workspace,
    temporary,
    network: false,
  });

  assert.equal(arguments_.includes("--new-session"), false);
  assert.equal(arguments_.includes("--die-with-parent"), true);
});
