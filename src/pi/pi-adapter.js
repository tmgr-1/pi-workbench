import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { access, readFile } from "node:fs/promises";
import { PiWorkError, invariant } from "../core/errors.js";
import { ensureDir } from "../core/fs.js";
import { processIdentity } from "../sandbox/sandbox-adapter.js";
import { RpcClient } from "./rpc-client.js";

const execFileAsync = promisify(execFile);

function filteredPiEnvironment(extra) {
  const environment = { ...process.env, ...extra };
  delete environment.PI_WORK_API_TOKEN;
  delete environment.SSH_AUTH_SOCK;
  delete environment.DOCKER_HOST;
  delete environment.CONTAINER_HOST;
  delete environment.DBUS_SESSION_BUS_ADDRESS;
  for (const [name, value] of Object.entries(environment)) {
    if (value === undefined || value === null) delete environment[name];
  }
  return environment;
}

export class PiAdapter {
  constructor(config) {
    this.config = config;
    this.executable = config.pi.executable;
    this.extension = resolve(config.meta.projectRoot, "extensions", "index.ts");
  }

  async version() {
    try {
      const { stdout } = await execFileAsync(this.executable, ["--version"], { timeout: 5000, env: filteredPiEnvironment({ PI_OFFLINE: "1" }) });
      return stdout.trim();
    } catch (error) {
      throw new PiWorkError("INTERNAL_ERROR", "Pi executable is unavailable", { cause: error, details: { executable: this.executable } });
    }
  }

  async probe(options = {}) {
    const version = await this.version();
    const report = {
      schemaVersion: 1,
      pi: { package: this.config.pi.packageName, version, executable: this.executable },
      node: process.version,
      capabilities: {
        packageInstall: false,
        contextHook: false,
        autoCompaction: false,
        disableAutoCompaction: false,
        rpc: false,
        steer: false,
        followUp: false,
        abort: false,
        sessionResume: false,
        toolOverride: false,
        roleToolProfiles: false,
      },
      warnings: [],
      testedAt: new Date().toISOString(),
    };
    if (version !== this.config.pi.requiredVersion) report.warnings.push(`Expected Pi ${this.config.pi.requiredVersion}, found ${version}`);
    const directory = options.directory ?? join(this.config.paths.cacheDir, "doctor-pi");
    await ensureDir(directory);
    const rpc = await new RpcClient(this.executable, ["--mode", "rpc", "--no-session", "--offline", "--no-tools", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files"], {
      cwd: directory,
      env: filteredPiEnvironment({ PI_CODING_AGENT_DIR: options.piAgentDir ?? join(directory, "agent") }),
    }).start();
    try {
      const state = await rpc.command("get_state");
      report.capabilities.rpc = Boolean(state && "isStreaming" in state);
      await rpc.command("set_auto_compaction", { enabled: false });
      const after = await rpc.command("get_state");
      report.capabilities.disableAutoCompaction = after.autoCompactionEnabled === false;
      await rpc.command("set_auto_compaction", { enabled: true });
      const enabled = await rpc.command("get_state");
      report.capabilities.autoCompaction = enabled.autoCompactionEnabled === true;
      await rpc.command("set_steering_mode", { mode: "one-at-a-time" });
      await rpc.command("set_follow_up_mode", { mode: "one-at-a-time" });
      report.capabilities.steer = true;
      report.capabilities.followUp = true;
      report.capabilities.abort = true;
      report.capabilities.sessionResume = true;
      try { await access(this.extension); report.capabilities.contextHook = true; report.capabilities.toolOverride = true; report.capabilities.roleToolProfiles = true; } catch {}
    } finally {
      await rpc.stop(1000);
    }
    return report;
  }

  argumentsFor(run) {
    const args = [
      "--mode", "rpc",
      "--session-dir", run.sessionDir,
      "--session-id", run.sessionId,
      "--name", run.name,
      "--no-builtin-tools",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      "--no-extensions",
      "--extension", this.extension,
    ];
    for (const extension of this.config.pi.extraExtensions) args.push("--extension", extension);
    args.push("--approve");
    if (run.provider ?? this.config.pi.provider) args.push("--provider", run.provider ?? this.config.pi.provider);
    if (run.model ?? this.config.pi.model) args.push("--model", run.model ?? this.config.pi.model);
    if (run.thinking ?? this.config.pi.thinking) args.push("--thinking", run.thinking ?? this.config.pi.thinking);
    return args;
  }

  async run(run) {
    run.signal?.throwIfAborted();
    await ensureDir(run.sessionDir);
    const client = await new RpcClient(this.executable, this.argumentsFor(run), {
      cwd: run.cwd,
      env: filteredPiEnvironment({
        PI_WORK_CONTROLLER_URL: run.controllerUrl,
        PI_WORK_RUN_TOKEN: run.token,
        PI_WORK_ROLE: run.role,
        PI_CODING_AGENT_DIR: run.piAgentDir ?? process.env.PI_CODING_AGENT_DIR,
        PI_OFFLINE: run.offline ? "1" : process.env.PI_OFFLINE,
        PI_SKIP_VERSION_CHECK: "1",
        PI_TELEMETRY: "0",
      }),
    }).start();
    let budgetError = null;
    let providerError = null;
    let turns = 0;
    let completedTokens = 0;
    let currentTokens = 0;
    let aborting = false;
    let handoff = null;
    let workDeadline = null;
    let cleanupDeadline = null;
    let cleanupWarning = null;
    let settledSeen = false;
    let workWaitError = null;
    let resolveHandoff;
    const handedOff = new Promise((resolve) => { resolveHandoff = resolve; });
    const eventWait = new AbortController();
    const cleanupWait = new AbortController();
    let rejectInterrupted;
    const interrupted = run.signal ? new Promise((resolve, reject) => { rejectInterrupted = reject; }) : null;
    interrupted?.catch(() => {});
    const wait = (operation) => interrupted ? Promise.race([operation, interrupted]) : operation;
    const abort = () => {
      if (!aborting) { aborting = true; client.abort().catch(() => {}); }
    };
    const onAbort = () => {
      rejectInterrupted(run.signal.reason);
      abort();
    };
    run.signal?.addEventListener("abort", onAbort, { once: true });
    if (run.signal?.aborted) onAbort();
    const exhaust = (message) => {
      if (budgetError) return;
      budgetError = new PiWorkError("BUDGET_EXHAUSTED", message);
      Promise.resolve(run.onBudgetExhausted?.(budgetError)).catch(() => {});
      abort();
    };
    const onHandoff = () => {
      if (run.role !== "WORKER" || handoff) return;
      // Only the Scheduler supplies this signal, after host validation, file
      // publication and durable Review enqueue. Model text/tool names cannot
      // create this boundary. A late Handoff cannot undo an earlier timeout.
      if (workDeadline !== null && performance.now() >= workDeadline) {
        workWaitError ??= new PiWorkError("BUDGET_EXHAUSTED", "Worker timed out before its Handoff was committed");
      }
      handoff = run.handoffSignal.reason;
      cleanupDeadline = performance.now() + this.config.pi.stopGraceMs;
      resolveHandoff();
    };
    run.handoffSignal?.addEventListener("abort", onHandoff, { once: true });
    if (run.handoffSignal?.aborted) onHandoff();
    const onMessage = (message) => {
      if (message.type === "agent_settled") settledSeen = true;
      if (handoff) {
        // Let the accepted HTTP tool response finish first. The extension's
        // terminate hint normally settles Pi without another model call; this
        // abort is also a fallback for mixed tool batches/older Pi behavior.
        if (message.type === "turn_start" || (message.type === "tool_execution_end" && message.toolName === "handoff_submit")) abort();
        return;
      }
      if (message.type === "message_end" && message.message?.role === "assistant") {
        const { stopReason, errorMessage } = message.message;
        if (stopReason === "error") providerError = errorMessage || "Pi provider failed to generate a response";
        // Pi may compact and retry after an error. A successful response clears
        // that attempt's error; aborted or truncated retries do not.
        else if (stopReason === "stop" || stopReason === "toolUse") providerError = null;
      }
      if (!run.budget) return;
      if (message.type === "turn_start") {
        turns += 1;
        if (turns > run.budget.maxTurns) exhaust(`Agent Run reached its ${run.budget.maxTurns} turn limit`);
      }
      if (message.type === "message_update" && Number.isFinite(message.usage?.totalTokens)) {
        currentTokens = message.usage.totalTokens;
        if (run.budget.tokenLimit !== null && completedTokens + currentTokens > run.budget.tokenLimit) exhaust(`Agent Run reached its ${run.budget.tokenLimit} token limit`);
      }
      if (message.type === "message_end" && message.message?.role === "assistant") {
        const total = message.message.usage?.totalTokens ?? message.message.usage?.total ?? currentTokens;
        if (Number.isFinite(total)) completedTokens += total;
        currentTokens = 0;
        if (run.budget.tokenLimit !== null && completedTokens > run.budget.tokenLimit) exhaust(`Agent Run reached its ${run.budget.tokenLimit} token limit`);
      }
    };
    client.on("message", onMessage);
    try {
      run.signal?.throwIfAborted();
      const identity = await processIdentity(client.child.pid);
      await run.onSpawn?.({ pid: client.child.pid, processStartTime: identity?.startTimeTicks ?? null, client });
      run.signal?.throwIfAborted();
      const initialState = await wait(client.command("get_state"));
      invariant(initialState?.model, "VALIDATION_FAILED", "Pi has no default model. Select a model in ordinary Pi, or configure pi.provider and pi.model in the workbench config, then retry Goal Design");
      await wait(client.command("set_auto_compaction", { enabled: this.config.pi.autoCompaction && !this.config.context.disablePiAutomaticCompaction }));
      await wait(client.command("set_steering_mode", { mode: "one-at-a-time" }));
      await wait(client.command("set_follow_up_mode", { mode: "one-at-a-time" }));
      run.signal?.throwIfAborted();
      workDeadline = performance.now() + run.timeoutMs;
      const settled = client.waitForEvent("agent_settled", run.timeoutMs, { signal: run.signal ? AbortSignal.any([run.signal, eventWait.signal]) : eventWait.signal });
      settled.catch((error) => { if (!eventWait.signal.aborted) workWaitError ??= error; });
      await wait(client.command("prompt", { message: run.prompt }, 15000));
      await wait(Promise.race([settled, handedOff]));
      run.signal?.throwIfAborted();
      if (budgetError) throw budgetError;
      if (workWaitError) throw workWaitError;
      if (providerError) throw new PiWorkError("INTERNAL_ERROR", providerError);
      if (handoff) {
        // Work is complete. The working timeout must not become a cleanup
        // failure; cleanup has its own bounded, non-model grace period.
        eventWait.abort();
        if (!settledSeen && !client.closed) {
          try {
            await wait(client.waitForEvent("agent_settled", Math.max(1, cleanupDeadline - performance.now()), { signal: cleanupWait.signal }));
          } catch (error) {
            run.signal?.throwIfAborted();
            cleanupWarning = "Pi did not settle within the post-Handoff cleanup grace period; its Run process was stopped";
            cleanupDeadline = 0;
            abort();
          }
        }
      }
      const remaining = () => handoff ? Math.max(0, cleanupDeadline - performance.now()) : 10000;
      const query = (type, fallback) => client.closed || remaining() <= 0 ? Promise.resolve(fallback) : client.command(type, {}, remaining()).catch(() => fallback);
      const [assistant, stats, state] = await wait(Promise.all([
        query("get_last_assistant_text", { text: null }),
        query("get_session_stats", null),
        query("get_state", null),
      ]));
      run.signal?.throwIfAborted();
      return { assistantText: assistant?.text ?? null, stats, state, stderr: client.stderr, ...(handoff ? { acceptedHandoff: handoff, cleanupWarning } : {}) };
    } finally {
      run.signal?.removeEventListener("abort", onAbort);
      run.handoffSignal?.removeEventListener("abort", onHandoff);
      eventWait.abort();
      cleanupWait.abort();
      client.off("message", onMessage);
      await client.stop(cleanupDeadline === null ? this.config.pi.stopGraceMs : Math.max(0, cleanupDeadline - performance.now()));
    }
  }
}
