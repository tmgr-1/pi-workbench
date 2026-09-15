import { join } from "node:path";
import { readJson } from "../core/fs.js";
import { processIdentity } from "../sandbox/sandbox-adapter.js";

export async function stopService(config, client, flags = {}) {
  if (flags["keep-process"] && flags["stop-process"]) throw new Error("--keep-process and --stop-process are mutually exclusive");
  const runtime = await readJson(join(config.paths.stateDir, "service.json"), null);
  if (!runtime) return { stopped: false, reason: "service is not running" };
  const sameProcess = async () => {
    const identity = await processIdentity(runtime.pid);
    return identity && !["Z", "X"].includes(identity.state) && String(identity.startTimeTicks) === String(runtime.processStartTime);
  };
  if (!await sameProcess()) return { stopped: false, reason: "stale service record" };
  const slot = await client.get("/api/v1/process");
  if (slot.occupied && !flags["keep-process"] && !flags["stop-process"]) throw new Error("Managed Process is active; choose --keep-process or --stop-process explicitly");
  if (slot.occupied && flags["stop-process"]) await client.post("/api/v1/process/stop", { reason: "pi-work stop --stop-process" });
  // Recheck after the HTTP call: PID reuse must never signal an unrelated process.
  if (!await sameProcess()) return { stopped: false, reason: "service already stopped" };
  process.kill(runtime.pid, "SIGTERM");
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && await sameProcess()) await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  if (await sameProcess()) throw new Error("Service did not stop within 15 seconds; uninstall refused (no forced kill)");
  return { stopped: true, managedProcessPreserved: Boolean(slot.occupied && flags["keep-process"]) };
}
