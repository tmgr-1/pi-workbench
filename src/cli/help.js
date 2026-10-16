export const CLI_VERSION = "0.3.1";

const CONFIG_OPTION = ["--config FILE", "Load FILE instead of PI_WORK_CONFIG or ~/.config/pi-work/config.yaml."];

function topic(command, summary, details = {}) {
  return { command, summary, ...details };
}

const topics = {
  "": topic(`Pi Workbench ${CLI_VERSION} (pi-work)`, "operate the local Pi Workbench control plane", {
    usage: [
      "pi-work <command> [options]",
      "pi-work help [command [subcommand]]",
      "pi-work <command> [subcommand] --help",
    ],
    description: [
      "Pi Workbench runs one local Supervisor/Worker workflow at a time and keeps its Goals, approvals, sessions, events, and optional Managed Process on disk.",
      "Run init once after installing, start serve in a long-lived terminal, and use the remaining commands from another terminal. Help never requires an initialized profile or a running service.",
    ],
    commands: [
      ["init", "Create or repair the local data layout and API token."],
      ["serve", "Start the detached background Controller; use --front/-f for foreground execution."],
      ["status", "Show service, Goal, Agent Run, and Managed Process status."],
      ["doctor", "Check Pi, npm, sandbox, browser, state, and host readiness."],
      ["stop", "Stop the Controller with an explicit Managed Process policy."],
      ["config", "Inspect the effective merged configuration."],
      ["goal", "Create, inspect, message, and control Goals and Core Goals."],
      ["supervisor", "Request a Supervisor cycle for a Goal."],
      ["approvals", "List approval requests."],
      ["approval", "Approve or deny one request."],
      ["process", "Inspect, start, read, or stop the single Managed Process."],
      ["tui", "Open a paused Supervisor or Worker Pi session interactively."],
      ["logs", "Read structured events or view/follow background console output."],
      ["repair", "Repair incomplete JSONL tails in the local state store."],
      ["open", "Print the current local web UI URL."],
      ["uninstall", "Safely remove the package while preserving data by default."],
      ["version", "Print the Pi Workbench version."],
      ["help", "Show top-level or command-specific help."],
    ],
    options: [
      CONFIG_OPTION,
      ["--json", "Request machine-readable output on commands that support it."],
      ["-h, --help", "Show help. It may appear after a command or subcommand."],
      ["-V, --version", "Print the version and exit."],
    ],
    examples: [
      ["pi-work init", "Initialize local state."],
      ["pi-work serve", "Start in the background and return after readiness."],
      ["pi-work logs --console --follow", "Follow the background Controller's console output."],
      ["pi-work help goal new", "Read detailed help for creating a Goal."],
      ["pi-work process log --help", "Read options for Managed Process logs."],
    ],
    notes: [
      "Commands that query or mutate Goals, approvals, or Managed Processes require pi-work serve to be running.",
      "See docs/user-guide.md for a complete tutorial and command reference.",
    ],
  }),

  help: topic("pi-work help", "show command-specific guidance", {
    usage: ["pi-work help [COMMAND [SUBCOMMAND]]", "pi-work COMMAND [SUBCOMMAND] --help"],
    arguments: [["COMMAND [SUBCOMMAND]", "Optional help topic, such as goal new or process log."]],
    examples: [
      ["pi-work help", "Show the command index."],
      ["pi-work help init", "Explain initialization and its side effects."],
      ["pi-work goal help core-activate", "Show nested help from inside a command group."],
      ["pi-work uninstall --help", "Show uninstall safety behavior and options."],
    ],
    notes: ["Help is resolved before configuration is loaded, so it works before init and while the service is stopped."],
  }),

  version: topic("pi-work version", "print the installed Pi Workbench version", {
    usage: ["pi-work version", "pi-work --version", "pi-work -V"],
    description: ["Writes only the semantic version to stdout and exits successfully."],
    examples: [["pi-work --version", "Print the version for a script or support report."]],
  }),

  init: topic("pi-work init", "initialize or repair the local Workbench state", {
    usage: ["pi-work init [--config FILE] [--json]"],
    description: [
      "Claims the configured data, state, and cache directories; creates the workspace root and state schema; creates a random 0600 API token when absent; and repairs incomplete JSONL tails.",
      "The operation is idempotent and does not start the Controller or overwrite an existing token. The standard installer runs it automatically, but it is also useful after restoring data or intentionally deleting the token to rotate it.",
    ],
    options: [CONFIG_OPTION, ["--json", "Print the initialized paths as JSON. This is also the default structured output."]],
    examples: [
      ["pi-work init", "Initialize the default profile."],
      ["pi-work init --config /srv/pi-work/config.yaml", "Initialize a profile selected by an explicit config file."],
    ],
    notes: ["Directory ownership checks fail closed: existing non-empty, unclaimed, unsafe, or overlapping paths are rejected."],
  }),

  serve: topic("pi-work serve", "run the Controller and Scheduler in the foreground or background", {
    usage: ["pi-work serve [--config FILE] [--host ADDRESS] [--set-token TOKEN] [--front|-f | --background|-b] [--hide-token]"],
    description: [
      "Starts the authenticated API, web UI, Scheduler, Pi RPC integration, and recovery monitors. New configurations bind to 0.0.0.0 (all IPv4 interfaces); existing explicit host settings remain in effect. The printed URL is a local client URL; remote browsers use the server's IP or hostname.",
      "Background execution is the default (--background/-b is optional). It starts a detached Linux process in a new session, disconnects terminal input, and redirects stdout/stderr to stateDir/logs/serve.log. The launcher returns only after startup succeeds. Closing the CLI or terminal does not stop the Controller.",
      "Both modes print the effective API token unless --hide-token is supplied. Background startup includes apiToken in the launcher's JSON; the daemon's console log never includes that startup Token. Use --front (-f) to keep the Controller in the current terminal instead.",
      "Only one Controller may use a given stateDir. SIGINT or SIGTERM closes the current Agent Run and Controller cleanly; an independent Managed Process is preserved unless it is stopped explicitly first.",
    ],
    options: [
      CONFIG_OPTION,
      ["--host ADDRESS", "Override the bind IP for this launch: 0.0.0.0 for all IPv4 interfaces, 127.0.0.1 for local-only. PI_WORK_HOST is the environment equivalent."],
      ["--set-token TOKEN", "Use TOKEN only for this Controller process, overriding but never modifying service.tokenFile. Requires 12–4096 bearer-token characters; prefer a long random token. After exit, a launch without this option uses the original file Token. Stop the existing Controller first."],
      ["-b, --background", "Detach from the CLI/terminal, wait for readiness, then print PID, local URL, log path, and token-file path. Linux only; no startup service or automatic restart."],
      ["-f, --front", "Run in the foreground until Ctrl-C or SIGTERM. Cannot be combined with --background/-b."],
      ["--hide-token", "Suppress the effective Token in foreground or background startup output. The daemon log always omits it."],
    ],
    examples: [
      ["pi-work serve", "Start the default profile in the background."],
      ["pi-work serve -b --host 0.0.0.0 --set-token 'REPLACE_WITH_A_LONG_RANDOM_TOKEN'", "Start in the background with a temporary Token for this process only."],
      ["pi-work serve --host 127.0.0.1", "Keep this launch local-only."],
      ["pi-work serve -f", "Run in the current terminal and print the connection token."],
      ["pi-work logs --console --follow", "View console history and follow new background output."],
      ["pi-work status --json", "Inspect a foreground or background Controller."],
      ["pi-work stop --keep-process", "Safely stop the Controller while preserving an independent Managed Process."],
      ["PI_WORK_PORT=43118 pi-work serve --config /srv/pi-work/second.yaml", "Start a separately configured profile on another port."],
    ],
    notes: [
      "HTTP does not encrypt the token or project data. Use HTTPS, a VPN, or an SSH tunnel on untrusted networks, and restrict the port with a firewall. A token alone is not transport security.",
      "--set-token may appear in shell history and in the launcher's process arguments. Do not use a short password or publish the command. In background mode the token is delivered to the child through private IPC, not child arguments/environment/logs.",
      "Temporary Tokens stay in memory, not the original token file or service.json. Local CLI/status/stop/uninstall checks use a 0600 same-user Unix socket verified against the Controller's PID/start identity; it closes on exit. Do not manually delete service locks. Other instances, including those sharing the original Token file, are unaffected.",
      "When pi.provider/model are null, Pi's own defaults are used. Configure a usable model and credentials in ordinary Pi or in the workbench config. Never share terminal output containing the token.",
    ],
  }),

  status: topic("pi-work status", "show the current runtime summary", {
    usage: ["pi-work status [--config FILE] [--json]"],
    description: ["Queries the running service and returns system, queue, Goal, active Agent Run, approval, and Managed Process summary data."],
    options: [CONFIG_OPTION, ["--json", "Retained for explicit scripting intent; status output is always JSON."]],
    examples: [["pi-work status --json", "Read the default service status."], ["pi-work status --config ./lab.yaml", "Read another configured service."]],
    notes: ["The Controller must be running and its token file must be readable."],
  }),

  doctor: topic("pi-work doctor", "validate the installation and host capabilities", {
    usage: ["pi-work doctor [--config FILE] [--quick] [--json]"],
    description: ["Checks Node, npm, the lockfile, exact Pi compatibility, RPC/Extension capabilities, resource limits, bubblewrap mounts, optional browser availability, token permissions, state repair, single-Agent policy, Core Goal gates, and free disk space."],
    options: [
      CONFIG_OPTION,
      ["--quick", "Skip the live Pi RPC, prlimit, bubblewrap capability, and sandbox mount probes; skipped checks become WARN."],
      ["--json", "Print the complete machine-readable report instead of the compact PASS/WARN/FAIL table."],
    ],
    examples: [["pi-work doctor", "Run the full readiness check."], ["pi-work doctor --quick --json", "Produce a fast diagnostic report."]],
    notes: ["doctor initializes/repairs the configured state layout before checking it and exits nonzero when the overall result is FAIL."],
  }),

  stop: topic("pi-work stop", "stop one configured Controller safely", {
    usage: ["pi-work stop [--config FILE] [--keep-process|--stop-process]"],
    description: ["Uses the PID and Linux process start time recorded in the selected stateDir, asks the service about its Managed Process slot, and then sends SIGTERM only to the matching Controller."],
    options: [
      CONFIG_OPTION,
      ["--keep-process", "Stop the Controller but deliberately leave the active Managed Process running for later recovery."],
      ["--stop-process", "Ask the service to stop the active Managed Process group before stopping the Controller."],
    ],
    examples: [["pi-work stop", "Stop when no Managed Process is active."], ["pi-work stop --stop-process", "Stop both the Managed Process and Controller."], ["pi-work stop --keep-process", "Preserve a long-running job across Controller shutdown."]],
    notes: ["If a Managed Process is active, exactly one of --keep-process or --stop-process is required. Another config/stateDir is never stopped implicitly."],
  }),

  config: topic("pi-work config", "inspect Workbench configuration", {
    usage: ["pi-work config effective [--config FILE] [--redact]"],
    commands: [["effective", "Print defaults merged with the user config and deployment environment overrides."]],
    examples: [["pi-work config effective --redact", "Inspect the safe effective configuration."], ["pi-work help config effective", "Read the effective subcommand details."]],
  }),

  "config effective": topic("pi-work config effective", "print the validated effective configuration", {
    usage: ["pi-work config effective [--config FILE] [--redact]"],
    description: ["Loads package defaults, overlays the selected YAML file, applies supported PI_WORK_* deployment overrides, expands paths, validates all hard safety invariants, and prints the result as JSON."],
    options: [CONFIG_OPTION, ["--redact", "Replace the API token file path with <redacted-path> before printing."]],
    examples: [["pi-work config effective --redact", "Inspect the default profile without exposing its token path."], ["pi-work config effective --config ./config.yaml --redact", "Validate and inspect a specific profile."]],
    notes: ["This command prints configuration, not the token contents, and does not require a running service."],
  }),

  goal: topic("pi-work goal", "create, inspect, message, and control Goals", {
    usage: ["pi-work goal <subcommand> [arguments] [options]", "pi-work goal help [subcommand]"],
    commands: [
      ["new", "Create a Goal and queue Goal Design."],
      ["list", "List Goals, optionally filtered by state."],
      ["show", "Show one Goal summary."],
      ["design", "Show Goal Design cycles and messages."],
      ["message", "Persist feedback or steer the current Work Item."],
      ["core-save", "Create an immutable Core Goal revision from Markdown."],
      ["core-activate", "Activate a revision after verifying its SHA-256."],
      ["pause", "Pause the Goal and abort its current Agent Run."],
      ["resume", "Resume a stopped Goal after checking its answer, recovery state, and Agent Run."],
      ["abort", "Abort the current Agent Run and require review."],
      ["abandon", "Close a Goal as abandoned."],
      ["reopen", "Reopen an eligible closed/review state."],
    ],
    examples: [["pi-work goal help new", "Read creation requirements."], ["pi-work goal list --state ACTIVE", "List active Goals."]],
    notes: ["All goal subcommands require the selected Controller to be running."],
  }),

  "goal new": topic("pi-work goal new", "create a Goal and queue its design cycle", {
    usage: ["pi-work goal new --title TEXT --prompt TEXT --workspace PATH [options]"],
    description: ["Creates a Goal in DESIGNING state and queues the Supervisor to propose a Core Goal. In an interactive terminal, omitted title, prompt, workspace, and background values are prompted for; non-interactive use must provide the three required options."],
    options: [
      ["--title TEXT", "Required title, at most 200 characters."],
      ["--prompt TEXT", "Required initial outcome or problem statement."],
      ["--workspace PATH", "Required existing absolute directory inside configured paths.workspaceRoot."],
      ["--background TEXT", "Optional context supplied to Goal Design."],
      ["--priority N", "Scheduling priority from 0 through 100; default 50."],
      CONFIG_OPTION,
    ],
    examples: [["pi-work goal new --title \"Audit parser\" --prompt \"Find and fix parser correctness issues\" --workspace \"$HOME/pi-workspaces/parser\"", "Create a non-interactive Goal."]],
    notes: ["Creating a Goal does not authorize implementation. A user must save and activate a Core Goal revision first."],
  }),

  "goal list": topic("pi-work goal list", "list Goals", {
    usage: ["pi-work goal list [--state STATE] [--config FILE]"],
    options: [["--state STATE", "Return only the exact lifecycle state, for example DESIGNING, ACTIVE, PAUSED, WAITING_HUMAN, SATISFIED, DORMANT, NEEDS_REVIEW, or ABANDONED."], CONFIG_OPTION],
    examples: [["pi-work goal list", "List every Goal."], ["pi-work goal list --state PAUSED", "List paused Goals."]],
  }),

  "goal show": topic("pi-work goal show", "show one Goal summary", {
    usage: ["pi-work goal show <goal-id> [--config FILE]"],
    arguments: [["<goal-id>", "Required Goal identifier returned by goal new or goal list."]],
    options: [CONFIG_OPTION],
    examples: [["pi-work goal show goal_0123456789ABCDEF", "Inspect lifecycle state, active Core Goal revision, current Work Item, priority, and revisions."]],
  }),

  "goal design": topic("pi-work goal design", "show the editable draft, AI replies, feedback, and design status", {
    usage: ["pi-work goal design <goal-id> [--config FILE]"],
    arguments: [["<goal-id>", "Required Goal in or formerly in the design phase."]],
    options: [CONFIG_OPTION],
    examples: [["pi-work goal design goal_0123456789ABCDEF", "Read Goal Design cycles and persisted messages."]],
    notes: ["The Web UI offers a directly editable draft and multi-round AI chat. Use goal message to refine it from the CLI. Finish with the UI's explicit start-research button, or core-save/core-activate for an exact file revision. Saving a draft never starts research."],
  }),

  "goal message": topic("pi-work goal message", "send durable feedback or steering", {
    usage: ["pi-work goal message <goal-id> --message TEXT [--type TYPE] [--work-item ID] [--config FILE]"],
    arguments: [["<goal-id>", "Required receiving Goal."]],
    options: [
      ["--message TEXT", "Required message body."],
      ["--type TYPE", "GOAL_FEEDBACK (default), STEER_CURRENT, or CONTROL."],
      ["--work-item ID", "Target Work Item. Required or inferred from the current item for STEER_CURRENT."],
      CONFIG_OPTION,
    ],
    examples: [["pi-work goal message goal_... --message \"Add an offline acceptance check\"", "Queue durable Supervisor feedback."], ["pi-work goal message goal_... --type STEER_CURRENT --work-item work_item_... --message \"Do not edit generated files\"", "Steer the current Worker and retain the message for Review."]],
    notes: ["While a Goal Design round is queued, running, or stopping, another message is rejected with GOAL_DESIGN_BUSY rather than queued. Wait for the reply or use the Web design interrupt button, then send again after stopping finishes.", "A live steer is never removed from the audit trail and is not silently replayed as an external side effect."],
  }),

  "goal core-save": topic("pi-work goal core-save", "save an immutable Core Goal revision", {
    usage: ["pi-work goal core-save <goal-id> --file FILE [--source SOURCE] [--config FILE]"],
    arguments: [["<goal-id>", "Required Goal identifier."]],
    options: [
      ["--file FILE", "Required UTF-8 Markdown file containing the complete Core Goal."],
      ["--source SOURCE", "USER_CREATED, USER_EDITED (default), or USER_ACCEPTED_SUPERVISOR_CANDIDATE."],
      CONFIG_OPTION,
    ],
    examples: [["pi-work goal core-save goal_... --file ./core-goal.md --source USER_EDITED", "Create a revision and receive its revision number and SHA-256."]],
    notes: ["Saving alone does not start work and never overwrites an earlier revision."],
  }),

  "goal core-activate": topic("pi-work goal core-activate", "activate an exact Core Goal revision", {
    usage: ["pi-work goal core-activate <goal-id> <revision> --sha256 HASH [--config FILE]"],
    arguments: [["<goal-id>", "Required Goal identifier."], ["<revision>", "Positive revision number returned by core-save."]],
    options: [["--sha256 HASH", "Required 64-character digest returned by core-save; prevents activating changed or mistaken content."], CONFIG_OPTION],
    examples: [["pi-work goal core-activate goal_... 1 --sha256 0123...cdef", "Activate revision 1 and queue the first Plan cycle."]],
    notes: ["Activation is the user authorization boundary. It creates a permission snapshot and moves the Goal to ACTIVE."],
  }),

  supervisor: topic("pi-work supervisor", "request another Supervisor cycle", {
    usage: ["pi-work supervisor <goal-id> [--message TEXT] [--config FILE]"],
    arguments: [["<goal-id>", "Required Goal identifier."]],
    options: [["--message TEXT", "Optional durable instruction; default asks the Supervisor to use the latest authoritative state."], CONFIG_OPTION],
    examples: [["pi-work supervisor goal_...", "Queue a review using current state."], ["pi-work supervisor goal_... --message \"Re-evaluate the failed verification\"", "Queue a review with explicit feedback."]],
    notes: ["The command queues work and returns the accepted message; it does not wait for the cycle to finish."],
  }),

  approvals: topic("pi-work approvals", "list approval requests", {
    usage: ["pi-work approvals [--state STATE] [--goal GOAL_ID] [--config FILE]"],
    options: [["--state STATE", "Filter by PENDING, APPROVED, DENIED, EXPIRED, or CANCELLED."], ["--goal GOAL_ID", "Return requests belonging to one Goal."], CONFIG_OPTION],
    examples: [["pi-work approvals --state PENDING", "Show the inbox requiring a decision."], ["pi-work approvals --goal goal_...", "Show the approval history for one Goal."]],
  }),

  approval: topic("pi-work approval", "decide one approval request", {
    usage: ["pi-work approval approve <approval-id> [--once | --always] [--comment TEXT] [--config FILE]", "pi-work approval deny <approval-id> [--because TEXT] [--comment TEXT] [--config FILE]"],
    commands: [["approve", "Authorize the exact requested scope for a future permission snapshot."], ["deny", "Reject the requested scope."]],
    examples: [["pi-work help approval approve", "Read approval semantics."], ["pi-work approval deny approval_... --comment \"Not required\"", "Deny with an audit comment."]],
  }),

  "approval approve": topic("pi-work approval approve", "approve one exact requested scope", {
    usage: ["pi-work approval approve <approval-id> [--once | --always] [--comment TEXT] [--config FILE]"],
    arguments: [["<approval-id>", "Required pending approval identifier."]],
    options: [["--once", "This time (default): one execution attempt by the next newly created Worker only. Unused permission does not pass to a later Worker."], ["--always", "Always in this Goal: reuse this exact approved scope in future Workers of this Goal, never globally."], ["--comment TEXT", "Optional audit comment, at most 2000 characters."], CONFIG_OPTION],
    examples: [["pi-work approval approve approval_... --once", "Allow one attempt by the next new Worker."], ["pi-work approval approve approval_... --always", "Allow the exact requested scope throughout this Goal."]],
    notes: ["Pending requests never expire; there is no duration or period approval. --once and --always are mutually exclusive. A one-shot is consumed before the protected attempt; failure or interruption never causes automatic replay. Another attempt needs a new request.", "Approval never resumes or replays the failed call. It creates a grant for a future Work Item permission snapshot and queues Supervisor Review."],
  }),

  "approval deny": topic("pi-work approval deny", "deny one approval request", {
    usage: ["pi-work approval deny <approval-id> [--because TEXT] [--comment TEXT] [--config FILE]"],
    arguments: [["<approval-id>", "Required pending approval identifier."]],
    options: [["--because TEXT", "Reject because: tell the Supervisor and later Workers how to adapt. Nonempty, at most 2000 characters."], ["--comment TEXT", "Optional audit explanation, also visible to Agents, at most 2000 characters."], CONFIG_OPTION],
    examples: [["pi-work approval deny approval_...", "Reject without a reason."], ["pi-work approval deny approval_... --because \"Use public documentation instead of reading this shared file\"", "Reject and give planning guidance."]],
    notes: ["The decision and reason are durable and enter Supervisor and Worker context. Supervisor Review can adapt the plan; rejection never grants permission."],
  }),

  process: topic("pi-work process", "operate the single Managed Process slot", {
    usage: ["pi-work process <status|start|log|stop> [options]", "pi-work process help [subcommand]"],
    commands: [["status", "Show the current global slot and active job summary."], ["start", "Start a user-requested long-running job from a JSON spec."], ["log", "Read bounded stdout or stderr from the active or selected job."], ["stop", "Stop the active job's verified process group."]],
    examples: [["pi-work process status", "Inspect the slot."], ["pi-work process log --help", "Read log selection and bounds."]],
    notes: ["There is exactly one slot across all Goals in a configured profile."],
  }),

  "process status": topic("pi-work process status", "show the Managed Process slot", {
    usage: ["pi-work process status [--config FILE]"],
    options: [CONFIG_OPTION],
    examples: [["pi-work process status", "Show occupancy, revision, and the active process summary."]],
  }),

  "process start": topic("pi-work process start", "start a user-authorized long-running job", {
    usage: ["pi-work process start --file SPEC.json [--config FILE]"],
    description: ["Reads a JSON object and asks the running service to occupy the single Managed Process slot. The job runs offline in bubblewrap with a read-only Goal workspace, a private temporary directory, bounded resources, logs, a hard timeout, and a dedicated artifact directory."],
    options: [["--file SPEC.json", "Required process spec with goalId, argv, cwd, purpose, hardTimeoutSeconds, and optional environment."], CONFIG_OPTION],
    examples: [["pi-work process start --file ./examples/process-spec.example.json", "Start a spec after replacing its placeholder Goal and path values."]],
    notes: ["Disabled by default. Set service.userProcessStartEnabled: true deliberately; cwd must be inside the selected Goal workspace and environment names must be allowlisted."],
  }),

  "process log": topic("pi-work process log", "read bounded Managed Process logs", {
    usage: ["pi-work process log [--id PROCESS_ID] [--stream stdout|stderr] [--lines N] [--config FILE]"],
    options: [["--id PROCESS_ID", "Read a historical or active job by ID; otherwise select the active slot."], ["--stream STREAM", "stdout (default) or stderr."], ["--lines N", "Return the newest N lines, clamped to 1 through 5000; default 200."], CONFIG_OPTION],
    examples: [["pi-work process log", "Tail active stdout."], ["pi-work process log --id process_... --stream stderr --lines 500", "Inspect a selected job's stderr."]],
    notes: ["Reads are also capped by managedProcess.maxLogReadBytes and may report truncated output or a Context Ref."],
  }),

  "process stop": topic("pi-work process stop", "stop the active Managed Process group", {
    usage: ["pi-work process stop [--reason TEXT] [--config FILE]"],
    options: [["--reason TEXT", "Audit reason; default is 'Stopped from CLI'."], CONFIG_OPTION],
    examples: [["pi-work process stop --reason \"Enough samples collected\"", "Request graceful group termination, followed by SIGKILL after the configured grace period if necessary."]],
    notes: ["PID, start time, and PGID must still match. Identity mismatch fails closed as NEEDS_REVIEW rather than risking an unrelated process."],
  }),

  tui: topic("pi-work tui", "open one managed Pi session for manual inspection", {
    usage: ["pi-work tui <goal-id|work-item-id|session-id> [--config FILE]"],
    arguments: [["<selector>", "A Goal, Work Item, Supervisor Session, or Worker Session identifier."]],
    options: [CONFIG_OPTION],
    examples: [["pi-work tui goal_...", "Open the Goal's Supervisor session."], ["pi-work tui work_item_...", "Open one Work Item's Worker session."]],
    notes: ["No Agent Run may be active, and the Goal must be PAUSED, DESIGNING, or WAITING_HUMAN. Workbench extensions, skills, prompt templates, and context files are disabled in the handoff TUI."],
  }),

  logs: topic("pi-work logs", "read structured events or background console output", {
    usage: ["pi-work logs [--goal GOAL_ID] [--limit N] [--config FILE]", "pi-work logs --console [--follow] [--limit N] [--config FILE]"],
    description: ["Without --console, reads persisted Workbench audit events as JSON. With --console, reads stdout/stderr captured from background serve runs as plain text. These are separate logs; console output is not a substitute for Goal events or Managed Process logs."],
    options: [
      ["--goal GOAL_ID", "Read the selected Goal event stream instead of the global stream; cannot be combined with --console."],
      ["--console", "Read stateDir/logs/serve.log. Does not initialize or modify state; works even after the Controller stops."],
      ["--follow", "Keep following console appends until Ctrl-C; requires --console. Stopping this viewer does not stop the Controller."],
      ["--limit N", "Return the newest positive number of event records or console lines; default 200. Console history is capped at 1 MiB."],
      CONFIG_OPTION,
    ],
    examples: [["pi-work logs --limit 50", "Read recent system-wide events."], ["pi-work logs --goal goal_... --limit 300", "Inspect one Goal's recent audit trail."], ["pi-work logs --console --limit 100", "View recent background console output."], ["pi-work logs --console --follow", "View history, then follow new console output; Ctrl-C exits only the viewer."]],
    notes: ["Structured-event mode initializes/repairs state under init rules before reading files. No Controller is needed for either mode. Foreground console output stays in its terminal; it is not copied to serve.log. Background logs append across restarts and are not automatically rotated; manage retention when the Controller is stopped."],
  }),

  repair: topic("pi-work repair", "repair incomplete JSONL tails", {
    usage: ["pi-work repair [--config FILE] [--json]"],
    description: ["Initializes the selected state layout, scans global and per-Goal JSONL files, and truncates only incomplete trailing records left by an interrupted write."],
    options: [CONFIG_OPTION, ["--json", "Retained for explicit scripting intent; repair output is always JSON."]],
    examples: [["pi-work repair --json", "Repair the default profile and list changed files."]],
    notes: ["Stop the Controller before manual repair so no writer is appending concurrently. Complete historical records are not rewritten."],
  }),

  open: topic("pi-work open", "print the configured web UI endpoint", {
    usage: ["pi-work open [--config FILE]"],
    description: ["Prints the URL recorded in service.json when present, otherwise prints the configured host and port. It does not launch a browser or validate that the recorded PID is still alive."],
    options: [CONFIG_OPTION],
    examples: [["pi-work open", "Print a URL such as http://127.0.0.1:43117."]],
    notes: ["Printing a URL does not prove that the service is reachable; use status for connectivity and doctor for installation diagnostics."],
  }),

  uninstall: topic("pi-work uninstall", "remove Pi Workbench safely from any directory", {
    usage: ["pi-work uninstall [options]"],
    description: ["Uses the installed package and receipt to locate npm, Pi, and data paths. Scans all services using this package, obtains safe-stop approval, removes the Pi registration, then removes npm code and the owned CLI symlink."],
    options: [
      CONFIG_OPTION,
      ["--stop-service", "Approve safely stopping all verified services using this npm package, including current AI runs. Does not authorize stopping Managed Processes."],
      ["--stop-process", "Approve safely stopping active Managed Processes and their services using this package."],
      ["--purge-data", "Also remove the exact owned data, state, and cache directories; requires --yes."],
      ["--restore-pi-profile", "Restore the first-install baseline (preserved across --replace) and remove later-added Pi profile paths; requires --yes and is intended only for isolated acceptance environments."],
      ["--yes", "Confirm destructive purge/profile restoration options."],
      ["--pi FILE", "Recovery override for the Pi executable."],
      ["--pi-home DIR", "Recovery override containing bin/pi, or the Pi executable itself."],
      ["--pi-agent-dir DIR", "Recovery override for the Pi agent profile."],
      ["--prefix DIR", "Recovery override for the Workbench npm prefix."],
    ],
    examples: [["pi-work uninstall", "Remove code and cache while preserving config, Goals, state, logs, and workspaces."], ["pi-work uninstall --stop-process", "Approve stopping the active Managed Processes and services using this package, then uninstall."], ["pi-work uninstall --stop-process --purge-data --restore-pi-profile --yes", "Fully clean an isolated test installation."]],
    notes: ["Without explicit stop flags, an interactive terminal asks for approval; non-interactive use refuses. --yes alone never authorizes stopping. CLI/TUI sessions, unverifiable services, or orphan processes cause refusal before any stop. No forced kill. Config and workspace data are preserved by default."],
  }),
};

const goalControls = {
  pause: ["pause an active Goal", "Move the Goal to PAUSED and abort its current Agent Run. A Managed Process is not stopped implicitly."],
  resume: ["resume a stopped Goal", "Resume PAUSED or WAITING_HUMAN only after checking the active Core Goal, workspace, previous Agent Run, and any required human answer or recovery review. A new Plan cycle is queued; interrupted model output is not replayed."],
  abort: ["abort the current Goal run", "Abort the current Agent Run and move the Goal to NEEDS_REVIEW. A Managed Process is not stopped implicitly."],
  abandon: ["permanently abandon a Goal", "Move the Goal to ABANDONED and abort its current Agent Run. This is NOT completion or pause and cannot be undone. Drafts, conversation, artifacts, and its workspace reservation are preserved."],
  reopen: ["reopen an eligible Goal", "Move a SATISFIED, DORMANT, or NEEDS_REVIEW Goal back to ACTIVE and queue planning."],
};

for (const [action, [summary, description]] of Object.entries(goalControls)) {
  topics[`goal ${action}`] = topic(`pi-work goal ${action}`, summary, {
    usage: [`pi-work goal ${action} <goal-id> [--reason TEXT]${action === "resume" ? " [--decision continue] [--reviewed-work-item ID]" : ""} [--config FILE]`],
    description: [description],
    arguments: [["<goal-id>", "Required Goal identifier."]],
    options: [["--reason TEXT", `Optional audit reason; default is 'CLI ${action}'.`], ...(action === "resume" ? [["--decision continue", "Required to continue after an AI completion/abandonment proposal. For an AI question, first send an answer to the current question in the Web UI."], ["--reviewed-work-item ID", "Required if the interrupted Work Item is NEEDS_REVIEW; supply its ID only after inspecting the Work Item and recovery record."]] : []), CONFIG_OPTION],
    examples: [[`pi-work goal ${action} goal_... --reason \"Operator decision\"`, `${summary[0].toUpperCase()}${summary.slice(1)} with a durable reason.`]],
    notes: ["The current lifecycle state must allow this transition; invalid or duplicate transitions fail without rewriting the Goal."],
  });
}

function appendRows(lines, heading, rows) {
  if (!rows?.length) return;
  lines.push(`${heading}:`);
  for (const [name, description] of rows) {
    lines.push(`  ${name}`);
    lines.push(`      ${description}`);
  }
  lines.push("");
}

function appendParagraphs(lines, heading, paragraphs) {
  if (!paragraphs?.length) return;
  lines.push(`${heading}:`);
  for (const paragraph of paragraphs) lines.push(`  ${paragraph}`);
  lines.push("");
}

function render(topicValue, key) {
  const lines = [`${topicValue.command} - ${topicValue.summary}`, ""];
  appendParagraphs(lines, "Usage", topicValue.usage);
  appendParagraphs(lines, "Description", topicValue.description);
  appendRows(lines, "Arguments", topicValue.arguments);
  appendRows(lines, "Commands", topicValue.commands);
  appendRows(lines, "Options", topicValue.options);
  appendRows(lines, "Examples", topicValue.examples);
  if (topicValue.notes?.length) {
    lines.push("Notes:");
    for (const note of topicValue.notes) lines.push(`  - ${note}`);
    lines.push("");
  }
  lines.push("Help:");
  lines.push("  -h, --help");
  lines.push("      Show this help and exit.");
  if (key) lines.push(`  pi-work help ${key}`);
  else lines.push("  pi-work help COMMAND [SUBCOMMAND]");
  lines.push("      Show the same help using the explicit help command.");
  return `${lines.join("\n").trimEnd()}\n`;
}

export const HELP_TOPIC_KEYS = Object.freeze(Object.keys(topics));

export function helpFor(path = []) {
  const key = path.filter(Boolean).join(" ");
  const selected = topics[key];
  if (!selected) {
    const shown = key || "<empty>";
    throw new Error(`Unknown help topic '${shown}'. Run 'pi-work help' to list commands.`);
  }
  return render(selected, key);
}

export function helpRequest(positional, flags) {
  if (positional[0] === "help") return positional.slice(1);
  const embedded = positional.indexOf("help");
  if (embedded >= 0) return [...positional.slice(0, embedded), ...positional.slice(embedded + 1)];
  if (flags.help) return positional;
  return null;
}

export function usageHint(...path) {
  return `Run 'pi-work help ${path.filter(Boolean).join(" ")}' for usage.`;
}
