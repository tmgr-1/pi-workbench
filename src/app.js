import { rm } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "./core/config.js";
import { atomicJson, DirectoryLock, readJson } from "./core/fs.js";
import { StateStore } from "./store/state-store.js";
import { SandboxAdapter, processIdentity } from "./sandbox/sandbox-adapter.js";
import { ProcessManager } from "./process/process-manager.js";
import { BrowserAdapter } from "./browser/browser-adapter.js";
import { ContextManager } from "./context/context-manager.js";
import { ToolService } from "./tools/tool-service.js";
import { AgentToolRouter } from "./tools/agent-tool-router.js";
import { PiAdapter } from "./pi/pi-adapter.js";
import { Scheduler } from "./scheduler/scheduler.js";
import { HttpController } from "./controller/http-server.js";
import { assertPackageNotUninstalling } from "./install/lifecycle.js";
import { validateApiToken } from "./core/api-token.js";
import { clearStaleRuntimeSocket, RuntimeCredentials } from "./core/runtime-credentials.js";

export async function createApplication(options = {}) {
  if (options.apiToken !== undefined) validateApiToken(options.apiToken);
  const config = options.config ?? await loadConfig(options.configOptions);
  const store = new StateStore(config);
  const sandbox = new SandboxAdapter(config);
  const processManager = new ProcessManager(config, store, sandbox);
  const browser = new BrowserAdapter(config, store, sandbox);
  const contextManager = new ContextManager(config, store);
  const pi = options.pi ?? new PiAdapter(config);
  const toolService = new ToolService(config, store, sandbox, browser, processManager);
  const agentTools = new AgentToolRouter(store, toolService, contextManager);
  const scheduler = new Scheduler(config, { store, pi, contextManager, browser });
  const controller = new HttpController(config, { store, scheduler, processManager, agentTools, contextManager, apiToken: options.apiToken });
  const effectiveToken = () => options.apiToken ?? store.token();
  const credentials = options.apiToken === undefined ? null : new RuntimeCredentials(config, effectiveToken);
  const runtimePath = join(config.paths.stateDir, "service.json");
  const serviceLock = new DirectoryLock(join(config.paths.stateDir, "locks", "service.lock"));
  let started = false;
  let closing = null;

  const application = {
    config,
    store,
    sandbox,
    processManager,
    browser,
    contextManager,
    pi,
    scheduler,
    controller,
    runtimePath,
    token: effectiveToken,

    async start() {
      if (started) return controller.address();
      await assertPackageNotUninstalling(config.meta.projectRoot);
      await store.initialize();
      await serviceLock.acquire({ timeoutMs: 1500, staleMs: 0 });
      try {
        const stale = await readJson(runtimePath, null);
        if (stale?.pid) {
          const identity = await processIdentity(stale.pid);
          if (identity && String(identity.startTimeTicks) === String(stale.processStartTime)) {
            throw new Error(`Pi Workbench service is already running as PID ${stale.pid}`);
          }
        }
        await clearStaleRuntimeSocket(config);
        await store.forceRecoverAgentSlot();
        await assertPackageNotUninstalling(config.meta.projectRoot);
        const localTokenSocket = await credentials?.start();
        const address = await controller.start();
        const identity = await processIdentity(process.pid);
        await atomicJson(runtimePath, {
          schemaVersion: 1,
          version: "0.3.1",
          pid: process.pid,
          processStartTime: identity?.startTimeTicks ?? null,
          url: address.url,
          startedAt: new Date().toISOString(),
          tokenSource: options.apiToken === undefined ? "file" : "temporary",
          ...(localTokenSocket ? { localTokenSocket } : {}),
        });
        scheduler.start(address.url);
        started = true;
        return address;
      } catch (error) {
        await credentials?.close().catch(() => {});
        await controller.close({ abortCurrent: false }).catch(() => {});
        await serviceLock.release();
        throw error;
      }
    },

    async close(closeOptions = {}) {
      if (closing) return closing;
      closing = (async () => {
        await browser.closeAll().catch(() => {});
        await controller.close({
          abortCurrent: closeOptions.abortCurrent ?? true,
          stopManagedProcess: closeOptions.stopManagedProcess ?? false,
        }).catch((error) => {
          if (!closeOptions.ignoreErrors) throw error;
        });
        await credentials?.close();
        const runtime = await readJson(runtimePath, null);
        if (runtime?.pid === process.pid) await rm(runtimePath, { force: true });
        await serviceLock.release();
        started = false;
      })();
      return closing;
    },
  };
  return application;
}
