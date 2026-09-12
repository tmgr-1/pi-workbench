import test from "node:test";
import assert from "node:assert/strict";
import { commandWithLimits } from "../../src/sandbox/sandbox-adapter.js";

test("sandbox resource limits are argv-safe and applied through prlimit", () => {
  assert.deepEqual(commandWithLimits(["/bin/echo", "a b"], {}), ["/bin/echo", "a b"]);
  assert.deepEqual(commandWithLimits(["/bin/echo", "a b"], { maxProcesses: 8, maxMemoryMb: 64, maxFileBytes: 1024 }), [
    "/usr/bin/prlimit", "--core=0", "--nproc=8", "--as=67108864", "--fsize=1024", "--", "/bin/echo", "a b",
  ]);
});
