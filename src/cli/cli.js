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
import { stopService } from "./stop-service.js";
import { assertPackageNotUninstalling } from "../install/lifecycle.js";
import { CLI_VERSION, helpFor, helpRequest, usageHint } from "./help.js";
import { BACKGROUND_CHILD, backgroundStartup, notifyBackground, startBackground } from "./background.js";
import { readConsoleLog } from "./console-log.js";

const BOOLEAN_FLAGS = new Set(["help", "version", "json", "quick", "redact", "keep-process", "stop-service", "stop-process", "hide-token", "purge-data", "restore-pi-profile", "yes", "once", "always", "front", "console", "follow"]);
const COMMAND_GROUPS = new Set(["config", "goal", "approval", "process"]);
const INVOCATIONS = Object.freeze({
  init: { positionals: 1, flags: ["config", "json"] },
  serve: { positionals: 1, flags: ["config", "hide-token", "host", "set-token", "background", "front"] },
  status: { positionals: 1, flags: ["config", "json"] },
  doctor: { positionals: 1, flags: ["config", "quick", "json"] },
  stop: { positionals: 1, flags: ["config", "keep-process", "stop-process"] },
  "config effective": { positionals: 2, flags: ["config", "redact"] },
  "goal new": { positionals: 2, flags: ["config", "title", "prompt", "workspace", "background", "priority"] },
  "goal list": { positionals: 2, flags: ["config", "state"] },
  "goal show": { positionals: 3, flags: ["config"] },
  "goal design": { positionals: 3, flags: ["config"] },
  "goal message": { positionals: 3, flags: ["config", "message", "type", "work-item"] },
  "goal core-save": { positionals: 3, flags: ["config", "file", "source"] },
  "goal core-activate": { positionals: 4, flags: ["config", "sha256"] },
  "goal pause": { positionals: 3, flags: ["config", "reason"] },
  "goal resume": { positionals: 3, flags: ["config", "reason", "decision", "reviewed-work-item"] },
  "goal abort": { positionals: 3, flags: ["config", "reason"] },
  "goal abandon": { positionals: 3, flags: ["config", "reason"] },
  "goal reopen": { positionals: 3, flags: ["config", "reason"] },
  supervisor: { positionals: 2, flags: ["config", "message"] },
  approvals: { positionals: 1, flags: ["config", "state", "goal"] },
  "approval approve": { positionals: 3, flags: ["config", "comment", "once", "always"] },
  "approval deny": { positionals: 3, flags: ["config", "comment", "because"] },
  "process status": { positionals: 2, flags: ["config"] },
  "process start": { positionals: 2, flags: ["config", "file"] },
  "process log": { positionals: 2, flags: ["config", "id", "stream", "lines"] },
  "process stop": { positionals: 2, flags: ["config", "reason"] },
  tui: { positionals: 2, flags: ["config"] },
  logs: { positionals: 1, flags: ["config", "goal", "limit", "console", "follow"] },
  repair: { positionals: 1, flags: ["config", "json"] },
  open: { positionals: 1, flags: ["config"] },
  uninstall: { positionals: 1, flags: ["config", "pi", "pi-home", "pi-agent-dir", "prefix", "purge-data", "restore-pi-profile", "stop-service", "stop-process", "yes"] },
});

function parseArguments(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--") { positional.push(...argv.slice(index + 1)); break; }
    if (value === "-h") { flags.help = true; continue; }
    if (value === "-V") { flags.version = true; continue; }
    if (value === "-b") { flags.background = true; continue; }
    if (value === "-f") { flags.front = true; continue; }
    if (!value.startsWith("--")) { positional.push(value); continue; }
    const separator = value.indexOf("=");
    if (separator > 2) {
      flags[value.slice(2, separator)] = value.slice(separator + 1);
      continue;
    }
    const name = value.slice(2);
    // goal new --background TEXT is an existing text option. Only serve's
    // --background is boolean, including its common pre-command forms.
    if (name === "background" && (positional[0] === "serve" || !positional.length && (argv[index + 1] === "serve" || argv[index + 1] === undefined || argv[index + 1].startsWith("--")))) { flags.background = true; continue; }
    if (BOOLEAN_FLAGS.has(name)) { flags[name] = true; continue; }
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
  return helpFor([]).trimEnd();
}

function commandPath(positional) {
  if (COMMAND_GROUPS.has(positional[0]) && positional[1]) return positional.slice(0, 2);
  return positional.slice(0, 1);
}

function validateInvocation(positional, flags) {
  const path = commandPath(positional);
  const key = path.join(" ");
  const rule = INVOCATIONS[key];
  if (!rule) {
    if (COMMAND_GROUPS.has(positional[0])) throw new Error(`Unknown ${positional[0]} subcommand '${positional[1] ?? ""}'. ${usageHint(positional[0])}`);
    throw new Error(`Unknown command '${positional[0]}'. Run 'pi-work help' to list commands.`);
  }
  if (positional.length !== rule.positionals) throw new Error(`Invalid positional arguments for '${key}'. ${usageHint(...path)}`);
  const allowed = new Set(rule.flags);
  const unknown = Object.keys(flags).filter((name) => !allowed.has(name));
  if (unknown.length) throw new Error(`Unknown option(s) for '${key}': ${unknown.map((name) => `--${name}`).join(", ")}. ${usageHint(...path)}`);
  return path;
}

function requireArgument(value, name, path) {
  if (typeof value !== "string" || !value.length) throw new Error(`${name} is required. ${usageHint(...path)}`);
  return value;
}

function optionValue(flags, name, path, options = {}) {
  const value = flags[name];
  if (value === true) throw new Error(`--${name} requires a value. ${usageHint(...path)}`);
  if (value !== undefined && (typeof value !== "string" || (!value.length && !options.allowEmpty))) throw new Error(`--${name} requires a value. ${usageHint(...path)}`);
  if (options.required && value === undefined) throw new Error(`--${name} is required. ${usageHint(...path)}`);
  return value;
}

async function promptGoal(flags, config) {
  if (flags.title && flags.prompt && flags.workspace) return;
  if (!input.isTTY) throw new Error(`goal new requires --title, --prompt, and --workspace in non-interactive use. ${usageHint("goal", "new")}`);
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
    for (const name of ["title", "prompt", "workspace", "priority"]) optionValue(flags, name, ["goal", "new"]);
    optionValue(flags, "background", ["goal", "new"], { allowEmpty: true });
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
    optionValue(flags, "state", ["goal", "list"]);
    const query = flags.state ? `?state=${encodeURIComponent(flags.state)}` : "";
    return client.get(`/api/v1/goals${query}`);
  }
  if (action === "show") return client.get(`/api/v1/goals/${encodeURIComponent(requireArgument(args[1], "<goal-id>", ["goal", "show"]))}`);
  if (action === "design") {
    const goalId = encodeURIComponent(requireArgument(args[1], "<goal-id>", ["goal", "design"]));
    return client.get(`/api/v1/goals/${goalId}/design`);
  }
  if (action === "message") {
    const goalId = requireArgument(args[1], "<goal-id>", ["goal", "message"]);
    const message = optionValue(flags, "message", ["goal", "message"], { required: true });
    optionValue(flags, "type", ["goal", "message"]);
    optionValue(flags, "work-item", ["goal", "message"]);
    return client.post(`/api/v1/goals/${encodeURIComponent(goalId)}/messages`, { type: flags.type ?? "GOAL_FEEDBACK", content: message, targetWorkItemId: flags["work-item"] ?? null });
  }
  if (["pause", "resume", "abort", "abandon", "reopen"].includes(action)) {
    const goalId = requireArgument(args[1], "<goal-id>", ["goal", action]);
    optionValue(flags, "reason", ["goal", action]);
    if (action === "resume") {
      optionValue(flags, "decision", ["goal", action]);
      optionValue(flags, "reviewed-work-item", ["goal", action]);
    }
    return client.post(`/api/v1/goals/${encodeURIComponent(goalId)}/control`, { action, reason: flags.reason ?? `CLI ${action}`, ...(action === "resume" ? { decision: flags.decision, reviewedRecoveryWorkItemId: flags["reviewed-work-item"] } : {}) });
  }
  if (action === "core-save") {
    const goalId = requireArgument(args[1], "<goal-id>", ["goal", "core-save"]);
    const file = optionValue(flags, "file", ["goal", "core-save"], { required: true });
    optionValue(flags, "source", ["goal", "core-save"]);
    return client.post(`/api/v1/goals/${encodeURIComponent(goalId)}/core-goal/revisions`, { markdown: await readFile(resolve(file), "utf8"), source: flags.source ?? "USER_EDITED" });
  }
  if (action === "core-activate") {
    const goalId = requireArgument(args[1], "<goal-id>", ["goal", "core-activate"]);
    const revision = Number(requireArgument(args[2], "<revision>", ["goal", "core-activate"]));
    if (!Number.isInteger(revision) || revision < 1) throw new Error(`<revision> must be a positive integer. ${usageHint("goal", "core-activate")}`);
    const sha256 = optionValue(flags, "sha256", ["goal", "core-activate"], { required: true });
    return client.post(`/api/v1/goals/${encodeURIComponent(goalId)}/core-goal/revisions/${revision}/activate`, { expectedSha256: sha256 });
  }
  throw new Error(`Unknown goal subcommand '${action ?? ""}'. ${usageHint("goal")}`);
}

export async function runCli(argv = process.argv.slice(2)) {
  const { positional, flags } = parseArguments(argv);
  const requestedHelp = helpRequest(positional, flags);
  if (requestedHelp !== null || !positional.length && !flags.version) { output.write(helpFor(requestedHelp ?? [])); return 0; }
  if (flags.version || positional[0] === "version") { print(CLI_VERSION); return 0; }
  const command = positional[0];
  const path = validateInvocation(positional, flags);
  optionValue(flags, "config", path);
  if (command === "uninstall") {
    return runUninstall(flags);
  }
  if (command !== "stop" || process.env.PI_WORK_UNINSTALL_CONTROL !== "1") await assertPackageNotUninstalling(PROJECT_ROOT);
  optionValue(flags, "host", path);
  optionValue(flags, "set-token", path);
  const config = await loadConfig({ path: flags.config, environment: flags.host === undefined ? {} : { PI_WORK_HOST: flags.host } });
  const client = new LocalApiClient(config);

  if (command === "init") {
    const store = await new StateStore(config).initialize();
    print({ initialized: true, dataDir: store.dataDir, stateDir: store.stateDir, workspaceRoot: config.paths.workspaceRoot }, Boolean(flags.json));
    return 0;
  }
  if (command === "serve") {
    if (flags.background !== undefined && flags.background !== true) throw new Error(`--background does not take a value. ${usageHint("serve")}`);
    if (flags.front !== undefined && flags.front !== true) throw new Error(`--front does not take a value. ${usageHint("serve")}`);
    if (flags.front && flags.background) throw new Error("--front/-f and --background/-b are mutually exclusive");
    if (!flags.front) {
      if (process.env[BACKGROUND_CHILD] === "1") throw new Error("Recursive background launch is forbidden");
      print(await startBackground(config, flags), true);
      return 0;
    }
    const startup = process.env[BACKGROUND_CHILD] === "1" ? await backgroundStartup() : {};
    if (process.env[BACKGROUND_CHILD] === "1") process.on("SIGHUP", () => {});
    const application = await createApplication({ config, apiToken: startup.apiToken ?? flags["set-token"] });
    const address = await application.start();
    print(`Pi Workbench ${CLI_VERSION} listening on ${address.url}`);
    print(`Bind address: ${address.host}:${address.port}`);
    if (!["127.0.0.1", "::1"].includes(address.host)) print("Network access is enabled. Use this machine's IP/hostname remotely. HTTP does not encrypt tokens; use HTTPS, a VPN, or an SSH tunnel on untrusted networks.");
    if (!flags["hide-token"] && process.env[BACKGROUND_CHILD] !== "1") {
      print(`API Token: ${await application.token()}`);
      print("Use this token to connect the Web UI. It grants local API access; do not share terminal logs. Use --hide-token to suppress it.");
    }
    await new Promise((resolvePromise, reject) => {
      let stopping = false;
      const stop = async () => {
        if (stopping) return;
        stopping = true;
        await application.close({ abortCurrent: true, stopManagedProcess: false, ignoreErrors: true });
        resolvePromise();
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      (async () => {
        const apiToken = startup.revealToken ? await application.token() : undefined;
        await notifyBackground({ type: "pi-work.ready", address, ...(apiToken !== undefined ? { apiToken } : {}) });
      })().catch(async error => { await stop(); reject(error); });
    });
    return 0;
  }
  if (command === "doctor") {
    const report = await runDoctor(config, { quick: Boolean(flags.quick) });
    print(flags.json ? report : formatDoctor(report), Boolean(flags.json));
    return report.overall === "FAIL" ? 1 : 0;
  }
  if (command === "config") {
    if (positional[1] === "effective") {
      print(flags.redact ? redactConfig(config) : config, true);
      return 0;
    }
    throw new Error(`Unknown config subcommand '${positional[1] ?? ""}'. ${usageHint("config")}`);
  }
  if (command === "status") {
    const status = await client.get("/api/v1/status");
    print(status, true);
    return 0;
  }
  if (command === "stop") { print(await stopService(config, client, flags), true); return 0; }
  if (command === "goal") { print(await handleGoal(positional.slice(1), flags, client, config), true); return 0; }
  if (command === "supervisor") {
    const goalId = requireArgument(positional[1], "<goal-id>", ["supervisor"]);
    optionValue(flags, "message", ["supervisor"]);
    print(await client.post(`/api/v1/goals/${encodeURIComponent(goalId)}/messages`, { type: "GOAL_FEEDBACK", content: flags.message ?? "Run a Supervisor cycle using the latest authoritative state." }), true);
    return 0;
  }
  if (command === "approvals") {
    optionValue(flags, "state", ["approvals"]);
    optionValue(flags, "goal", ["approvals"]);
    const query = new URLSearchParams();
    if (flags.state) query.set("state", flags.state);
    if (flags.goal) query.set("goalId", flags.goal);
    print(await client.get(`/api/v1/approvals?${query}`), true);
    return 0;
  }
  if (command === "approval") {
    const decision = positional[1];
    if (!["approve", "deny"].includes(decision)) throw new Error(`Unknown approval subcommand '${decision ?? ""}'. ${usageHint("approval")}`);
    const approvalId = requireArgument(positional[2], "<approval-id>", ["approval", decision]);
    optionValue(flags, "comment", ["approval", decision], { allowEmpty: true });
    const body = { decision, comment: flags.comment ?? "" };
    if (decision === "approve") {
      for (const flag of ["once", "always"]) if (flags[flag] !== undefined && flags[flag] !== true) throw new Error(`--${flag} takes no value. ${usageHint("approval", "approve")}`);
      if (flags.once && flags.always) throw new Error(`Choose --once or --always, not both. ${usageHint("approval", "approve")}`);
      body.grantMode = flags.always ? "goal" : "once";
    } else {
      optionValue(flags, "because", ["approval", "deny"]);
      if (flags.because !== undefined) body.rejectionReason = flags.because;
    }
    print(await client.post(`/api/v1/approvals/${encodeURIComponent(approvalId)}/decision`, body), true);
    return 0;
  }
  if (command === "process") {
    const action = positional[1];
    if (action === "status") print(await client.get("/api/v1/process"), true);
    else if (action === "log") {
      optionValue(flags, "id", ["process", "log"]);
      const stream = optionValue(flags, "stream", ["process", "log"]);
      const rawLines = optionValue(flags, "lines", ["process", "log"]);
      if (stream !== undefined && !["stdout", "stderr"].includes(stream)) throw new Error(`--stream must be stdout or stderr. ${usageHint("process", "log")}`);
      if (rawLines !== undefined && (!Number.isInteger(Number(rawLines)) || Number(rawLines) < 1)) throw new Error(`--lines must be a positive integer. ${usageHint("process", "log")}`);
      const query = new URLSearchParams({ stream: flags.stream ?? "stdout", tailLines: String(flags.lines ?? 200) });
      if (flags.id) query.set("processId", flags.id);
      print(await client.get(`/api/v1/process/log?${query}`), true);
    } else if (action === "stop") {
      optionValue(flags, "reason", ["process", "stop"]);
      print(await client.post("/api/v1/process/stop", { reason: flags.reason ?? "Stopped from CLI" }), true);
    } else if (action === "start") {
      const file = optionValue(flags, "file", ["process", "start"], { required: true });
      print(await client.post("/api/v1/process/start", JSON.parse(await readFile(resolve(file), "utf8"))), true);
    } else throw new Error(`Unknown process subcommand '${action ?? ""}'. ${usageHint("process")}`);
    return 0;
  }
  if (command === "tui") {
    const store = await new StateStore(config).initialize();
    const active = await store.activeAgentRun();
    if (active) throw new Error(`Agent Run ${active.id} is active; pause/abort it before TUI handoff`);
    const target = await resolveSession(store, requireArgument(positional[1], "<goal-id|work-item-id|session-id>", ["tui"]));
    if (target.goal.state !== "PAUSED" && target.goal.state !== "DESIGNING" && target.goal.state !== "WAITING_HUMAN") throw new Error(`Goal must be PAUSED, DESIGNING, or WAITING_HUMAN for TUI handoff (currently ${target.goal.state})`);
    const child = spawn(config.pi.executable, ["--session-dir", target.sessionDir, "--session-id", target.sessionId, "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--approve"], { cwd: target.goal.workspacePath, stdio: "inherit" });
    const ended = await waitForExit(child);
    if (ended.code !== 0) throw new Error(`Pi TUI exited with ${ended.code ?? ended.signal}`);
    return 0;
  }
  if (command === "logs") {
    optionValue(flags, "goal", ["logs"]);
    const rawLimit = optionValue(flags, "limit", ["logs"]);
    if (rawLimit !== undefined && (!Number.isInteger(Number(rawLimit)) || Number(rawLimit) < 1)) throw new Error(`--limit must be a positive integer. ${usageHint("logs")}`);
    if (flags.follow && !flags.console) throw new Error("--follow requires --console; ordinary logs reads structured events");
    if (flags.console) {
      if (flags.goal) throw new Error("--console is the Controller's shared stdout/stderr log; --goal filters structured events only");
      await readConsoleLog(config, { limit: Number(rawLimit ?? 200), follow: Boolean(flags.follow) });
      return 0;
    }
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
  throw new Error(`Unknown command '${command}'. Run 'pi-work help' to list commands.`);
}

export async function main(argv) {
  try {
    return await runCli(argv);
  } catch (error) {
    await notifyBackground({ type: "pi-work.failed", message: `${error.code ? `${error.code}: ` : ""}${error.message}` }).catch(() => {});
    if (process.env[BACKGROUND_CHILD] === "1" && process.connected) process.disconnect();
    const code = error.code ? `${error.code}: ` : "";
    process.stderr.write(`${code}${error.message}\n`);
    if (error.details && Object.keys(error.details).length) process.stderr.write(`${JSON.stringify(error.details)}\n`);
    return 1;
  }
}

export { parseArguments, resolveSession, usage, validateInvocation };
