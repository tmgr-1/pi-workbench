import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { resolve, join } from "node:path";
import { stdin as input, stdout as output } from "node:process";
import { createApplication } from "../app.js";
import { loadConfig, PROJECT_ROOT, redactConfig } from "../core/config.js";
import { StateStore } from "../store/state-store.js";
import { processIdentity, SandboxAdapter } from "../sandbox/sandbox-adapter.js";
import { readJson } from "../core/fs.js";
import { PiAdapter } from "../pi/pi-adapter.js";
import { runDoctor, formatDoctor } from "../doctor/doctor.js";
import { LocalApiClient } from "./http-client.js";
import { runUninstall } from "./uninstall.js";
import { assertPackageNotUninstalling } from "../install/lifecycle.js";

const VERSION = "0.3.0";

function parseArguments(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) { positional.push(value); continue; }
    const separator = value.indexOf("=");
    if (separator > 2) {
      flags[value.slice(2, separator)] = value.slice(separator + 1);
      continue;
    }
    const name = value.slice(2);
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) { flags[name] = next; index += 1; }
    else flags[name] = true;
  }
  return { positional, flags };
}

function print(value, json = false) {
  if (typeof value === "string" && !json) output.write(`${value}\n`);
  else output.write(`${JSON.stringify(value, null, 2)}\n`);
}

function usage() {
  return `Pi Workbench ${VERSION}

Usage:
  pi-work init
  pi-work serve
  pi-work uninstall [--purge-data --restore-pi-profile --yes] [--stop-process]
  pi-work status [--json]
  pi-work doctor [--json] [--quick]
  pi-work stop [--keep-process|--stop-process]
  pi-work config effective [--redact]
  pi-work goal new [--title T --prompt P --workspace PATH]
  pi-work goal list|show <goal-id>
  pi-work goal design <goal-id>
  pi-work goal message <goal-id> --message TEXT [--type GOAL_FEEDBACK]
  pi-work goal pause|resume|abort|abandon|reopen <goal-id>
  pi-work goal core-save <goal-id> --file FILE [--source USER_EDITED]
  pi-work goal core-activate <goal-id> <revision> --sha256 HASH
  pi-work supervisor <goal-id> [--message TEXT]
  pi-work approvals [--state PENDING] [--goal GOAL_ID]
  pi-work approval approve|deny <approval-id> [--comment TEXT]
  pi-work process status|log|stop
  pi-work process start --file SPEC.json
  pi-work tui <goal-id|work-item-id|session-id>
  pi-work logs [--goal GOAL_ID] [--limit N]
  pi-work repair [--json]
  pi-work open

Global options: --config FILE, --json, --help, --version`;
}

async function promptGoal(flags, config) {
  if (flags.title && flags.prompt && flags.workspace) return;
  if (!input.isTTY) throw new Error("goal new requires --title, --prompt, and --workspace in non-interactive use");
  const terminal = createInterface({ input, output });
  try {
    flags.title ||= await terminal.question("Title: ");
    flags.prompt ||= await terminal.question("Initial goal: ");
    flags.workspace ||= await terminal.question(`Workspace [${config.paths.workspaceRoot}]: `) || config.paths.workspaceRoot;
    flags.background ||= await terminal.question("Background (optional): ");
  } finally {
    terminal.close();
  }
}

async function waitForExit(child) {
  return new Promise((resolvePromise, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolvePromise({ code, signal }));
  });
}

async function resolveSession(store, selector) {
  for (const goal of await store.listGoals()) {
    if (selector === goal.id || selector === goal.supervisorSessionId) {
      return { goal, sessionId: goal.supervisorSessionId, sessionDir: join(store.goalDir(goal.id), "supervisor", "session") };
    }
    for (const item of await store.listWorkItems(goal.id)) {
      if (selector === item.id || selector === item.sessionId) {
        return { goal, item, sessionId: item.sessionId, sessionDir: join(store.goalDir(goal.id), "work-items", item.id, "session") };
      }
    }
  }
  throw new Error(`No Goal, Work Item, or Session matches '${selector}'`);
}

async function handleGoal(args, flags, client, config) {
  const action = args[0];
  if (action === "new") {
    await promptGoal(flags, config);
    return client.post("/api/v1/goals", {
      title: flags.title,
      initialPrompt: flags.prompt,
      background: flags.background ?? "",
      workspacePath: resolve(flags.workspace),
      priority: flags.priority === undefined ? 50 : Number(flags.priority),
    });
  }
  if (action === "list") {
    const query = flags.state ? `?state=${encodeURIComponent(flags.state)}` : "";
    return client.get(`/api/v1/goals${query}`);
  }
  if (action === "show") return client.get(`/api/v1/goals/${encodeURIComponent(args[1])}`);
  if (action === "design") {
    const goalId = encodeURIComponent(args[1]);
    const [cycles, messages] = await Promise.all([
      client.get(`/api/v1/goals/${goalId}/cycles?type=GOAL_DESIGN`),
      client.get(`/api/v1/goals/${goalId}/messages`),
    ]);
    return { cycles: cycles.items, messages: messages.items };
  }
  if (action === "message") {
    if (!flags.message) throw new Error("goal message requires --message TEXT");
    return client.post(`/api/v1/goals/${encodeURIComponent(args[1])}/messages`, { type: flags.type ?? "GOAL_FEEDBACK", content: flags.message, targetWorkItemId: flags["work-item"] ?? null });
  }
  if (["pause", "resume", "abort", "abandon", "reopen"].includes(action)) {
    return client.post(`/api/v1/goals/${encodeURIComponent(args[1])}/control`, { action, reason: flags.reason ?? `CLI ${action}` });
  }
  if (action === "core-save") {
    if (!flags.file) throw new Error("core-save requires --file FILE");
    return client.post(`/api/v1/goals/${encodeURIComponent(args[1])}/core-goal/revisions`, { markdown: await readFile(resolve(flags.file), "utf8"), source: flags.source ?? "USER_EDITED" });
  }
  if (action === "core-activate") {
    if (!flags.sha256) throw new Error("core-activate requires --sha256 HASH");
    return client.post(`/api/v1/goals/${encodeURIComponent(args[1])}/core-goal/revisions/${Number(args[2])}/activate`, { expectedSha256: flags.sha256 });
  }
  throw new Error("Unknown goal command");
}

async function stopService(config, client, flags) {
  const runtimePath = join(config.paths.stateDir, "service.json");
  const runtime = await readJson(runtimePath, null);
  if (!runtime) return { stopped: false, reason: "service is not running" };
  const identity = await processIdentity(runtime.pid);
  if (!identity || String(identity.startTimeTicks) !== String(runtime.processStartTime)) return { stopped: false, reason: "stale service record" };
  const slot = await client.get("/api/v1/process");
  if (slot.occupied && !flags["keep-process"] && !flags["stop-process"]) {
    throw new Error("Managed Process is active; choose --keep-process or --stop-process explicitly");
  }
  if (slot.occupied && flags["stop-process"]) await client.post("/api/v1/process/stop", { reason: "pi-work stop --stop-process" });
  process.kill(runtime.pid, "SIGTERM");
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && await processIdentity(runtime.pid)) await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  if (await processIdentity(runtime.pid)) throw new Error("Service did not stop within 15 seconds");
  return { stopped: true, managedProcessPreserved: Boolean(slot.occupied && flags["keep-process"]) };
}

export async function runCli(argv = process.argv.slice(2)) {
  const { positional, flags } = parseArguments(argv);
  if (flags.version || positional[0] === "version") { print(VERSION); return 0; }
  if (flags.help || !positional.length || positional[0] === "help") { print(usage()); return 0; }
  const command = positional[0];
  if (command === "uninstall") {
    if (positional.length !== 1) throw new Error("Usage: pi-work uninstall [options]");
    return runUninstall(flags);
  }
  if (command !== "stop" || process.env.PI_WORK_UNINSTALL_CONTROL !== "1") await assertPackageNotUninstalling(PROJECT_ROOT);
  const config = await loadConfig({ path: flags.config });
  const client = new LocalApiClient(config);

  if (command === "init") {
    const store = await new StateStore(config).initialize();
    print({ initialized: true, dataDir: store.dataDir, stateDir: store.stateDir, workspaceRoot: config.paths.workspaceRoot }, Boolean(flags.json));
    return 0;
  }
  if (command === "serve") {
    const application = await createApplication({ config });
    const address = await application.start();
    print(`Pi Workbench ${VERSION} listening on ${address.url}`);
    await new Promise((resolvePromise) => {
      let stopping = false;
      const stop = async () => {
        if (stopping) return;
        stopping = true;
        await application.close({ abortCurrent: true, stopManagedProcess: false, ignoreErrors: true });
        resolvePromise();
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  }
  if (command === "doctor") {
    const report = await runDoctor(config, { quick: Boolean(flags.quick) });
    print(flags.json ? report : formatDoctor(report), Boolean(flags.json));
    return report.overall === "FAIL" ? 1 : 0;
  }
  if (command === "config" && positional[1] === "effective") {
    print(flags.redact ? redactConfig(config) : config, true);
    return 0;
  }
  if (command === "status") {
    const status = await client.get("/api/v1/status");
    print(status, true);
    return 0;
  }
  if (command === "stop") { print(await stopService(config, client, flags), true); return 0; }
  if (command === "goal") { print(await handleGoal(positional.slice(1), flags, client, config), true); return 0; }
  if (command === "supervisor") {
    const goalId = positional[1];
    print(await client.post(`/api/v1/goals/${encodeURIComponent(goalId)}/messages`, { type: "GOAL_FEEDBACK", content: flags.message ?? "Run a Supervisor cycle using the latest authoritative state." }), true);
    return 0;
  }
  if (command === "approvals") {
    const query = new URLSearchParams();
    if (flags.state) query.set("state", flags.state);
    if (flags.goal) query.set("goalId", flags.goal);
    print(await client.get(`/api/v1/approvals?${query}`), true);
    return 0;
  }
  if (command === "approval") {
    const decision = positional[1];
    if (!["approve", "deny"].includes(decision) || !positional[2]) throw new Error("Usage: pi-work approval approve|deny <approval-id>");
    print(await client.post(`/api/v1/approvals/${encodeURIComponent(positional[2])}/decision`, { decision, comment: flags.comment ?? "" }), true);
    return 0;
  }
  if (command === "process") {
    const action = positional[1];
    if (action === "status") print(await client.get("/api/v1/process"), true);
    else if (action === "log") {
      const query = new URLSearchParams({ stream: flags.stream ?? "stdout", tailLines: String(flags.lines ?? 200) });
      if (flags.id) query.set("processId", flags.id);
      print(await client.get(`/api/v1/process/log?${query}`), true);
    } else if (action === "stop") print(await client.post("/api/v1/process/stop", { reason: flags.reason ?? "Stopped from CLI" }), true);
    else if (action === "start") {
      if (!flags.file) throw new Error("process start requires --file SPEC.json");
      print(await client.post("/api/v1/process/start", JSON.parse(await readFile(resolve(flags.file), "utf8"))), true);
    } else throw new Error("Unknown process command");
    return 0;
  }
  if (command === "tui") {
    const store = await new StateStore(config).initialize();
    const active = await store.activeAgentRun();
    if (active) throw new Error(`Agent Run ${active.id} is active; pause/abort it before TUI handoff`);
    const target = await resolveSession(store, positional[1]);
    if (target.goal.state !== "PAUSED" && target.goal.state !== "DESIGNING" && target.goal.state !== "WAITING_HUMAN") throw new Error(`Goal must be PAUSED, DESIGNING, or WAITING_HUMAN for TUI handoff (currently ${target.goal.state})`);
    const child = spawn(config.pi.executable, ["--session-dir", target.sessionDir, "--session-id", target.sessionId, "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--approve"], { cwd: target.goal.workspacePath, stdio: "inherit" });
    const ended = await waitForExit(child);
    if (ended.code !== 0) throw new Error(`Pi TUI exited with ${ended.code ?? ended.signal}`);
    return 0;
  }
  if (command === "logs") {
    const store = await new StateStore(config).initialize();
    print({ items: await store.readEvents({ goalId: flags.goal, limit: Number(flags.limit ?? 200) }) }, true);
    return 0;
  }
  if (command === "repair") {
    const store = await new StateStore(config).initialize();
    print({ repaired: await store.repair() }, true);
    return 0;
  }
  if (command === "open") {
    print(await client.endpoint());
    return 0;
  }
  throw new Error(`Unknown command '${command}'. Run pi-work --help.`);
}

export async function main(argv) {
  try {
    return await runCli(argv);
  } catch (error) {
    const code = error.code ? `${error.code}: ` : "";
    process.stderr.write(`${code}${error.message}\n`);
    if (error.details && Object.keys(error.details).length) process.stderr.write(`${JSON.stringify(error.details)}\n`);
    return 1;
  }
}

export { parseArguments, resolveSession, usage };
