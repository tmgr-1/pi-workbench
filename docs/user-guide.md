# Pi Workbench user guide

English | [简体中文](user-guide.zh-CN.md) · [Documentation index](README.md)

This guide covers every Pi Workbench command and option, plus a complete walkthrough from initialization and Goal creation to Core Goal activation, monitoring, and safe stopping. Start with the [tutorial](#tutorial-complete-a-goal-from-start-to-finish), then return to the command reference when you need parameters.

[Project home](../README.md) · [Installation](installation.md) · [Operations and recovery](operations.md)

## Contents

- [Using help](#using-help)
- [Command overview](#command-overview)
- [Complete command reference](#complete-command-reference)
- [Tutorial: complete a Goal from start to finish](#tutorial-complete-a-goal-from-start-to-finish)
- [Runtime concepts and security boundaries](#runtime-concepts-and-security-boundaries)
- [Frequently asked questions](#frequently-asked-questions)

## Using help

Help does not load configuration, require initialization, or need a running Controller. These forms are equivalent:

```bash
pi-work init --help
pi-work help init

pi-work goal new --help
pi-work help goal new
pi-work goal help new
```

View the main entry point:

```bash
pi-work --help
pi-work -h
pi-work help
```

The main help lists every top-level command and identifies commands with subcommands. Parameter errors suggest the relevant `pi-work help ...` path rather than leaving you to infer syntax from abbreviated main help.

### Global options

| Option | Purpose |
| --- | --- |
| `--config FILE` | Use the selected configuration; otherwise use `PI_WORK_CONFIG`, then `~/.config/pi-work/config.yaml` |
| `--json` | Request machine-readable output where supported; some commands always output JSON |
| `-h`, `--help` | Show help for the current command/subcommand and exit |
| `-V`, `--version` | Print the version and exit |

`--config` works before or after the command:

```bash
pi-work --config /srv/pi-work/lab.yaml status
pi-work status --config /srv/pi-work/lab.yaml
```

Each configuration instance needs separate data/state/cache/token paths and a port. `--config` selects an entire runtime instance, not just a display preference.

### Which commands need the service?

These commands operate on local files without a running `pi-work serve`:

- `help` and `version`;
- `init`, `config effective`, and `doctor`;
- `logs`, `repair`, and `open`;
- `tui`, provided no Agent Run is active;
- `uninstall`.

`status`, `goal ...`, `supervisor`, `approvals`, `approval ...`, and `process ...` use the local authenticated API. Start the Controller for the same configuration first.

## Command overview

| Command | Purpose | Controller required? |
| --- | --- | --- |
| [`pi-work init`](#pi-work-init) | Initialize directories, state files, and API token | No |
| [`pi-work serve`](#pi-work-serve) | Start Controller, Scheduler, API, and UI in the background; `-f` for foreground | Starts the service |
| [`pi-work status`](#pi-work-status) | Summarize system, Goals, Agent Run, and Process | Yes |
| [`pi-work doctor`](#pi-work-doctor) | Check Pi, sandbox, browser, state, and host capabilities | No |
| [`pi-work stop`](#pi-work-stop) | Safely stop the selected Controller | Yes, or at least a valid service record |
| [`pi-work config effective`](#pi-work-config) | Show merged, expanded, validated configuration | No |
| [`pi-work goal ...`](#pi-work-goal) | Create, inspect, communicate with, and control Goals | Yes |
| [`pi-work supervisor`](#pi-work-supervisor) | Request Supervisor Review/Plan | Yes |
| [`pi-work approvals`](#pi-work-approvals-and-pi-work-approval) | List approvals | Yes |
| [`pi-work approval ...`](#pi-work-approvals-and-pi-work-approval) | Decide one approval | Yes |
| [`pi-work process ...`](#pi-work-process) | Manage the single Managed Process slot | Yes |
| [`pi-work tui`](#pi-work-tui) | Inspect a managed Pi Session interactively | No, but no Run may be active |
| [`pi-work logs`](#pi-work-logs) | Read persisted events or view/follow console output | No |
| [`pi-work repair`](#pi-work-repair) | Repair incomplete JSONL tails | No |
| [`pi-work open`](#pi-work-open) | Print the UI URL without opening a browser | No |
| [`pi-work uninstall`](#pi-work-uninstall) | Safely uninstall from any directory | No |
| [`pi-work version`](#pi-work-help-and-pi-work-version) | Print the version | No |
| [`pi-work help`](#pi-work-help-and-pi-work-version) | View main or command-specific help | No |

## Complete command reference

### `pi-work init`

```bash
pi-work init [--config FILE] [--json]
```

This command:

1. Validates and claims the exact configured data, state, and cache directories.
2. Creates the workspace root, indexes, queue, Process slot, and log directories.
3. Generates a random token if absent and sets its permissions to `0600`.
4. Repairs incomplete JSONL tail records left by interrupted writes.

It is repeatable, does not overwrite an existing token, and does not start the service. The standard installer already runs it once. Run it again after manual data recovery or intentional token deletion.

```bash
pi-work init --config /srv/pi-work/config.yaml
pi-work init --help
```

Initialization fails closed for nonempty directories without a valid Workbench ownership marker or unsafe overlaps with HOME, root directories, or internal directories.

### `pi-work serve`

```bash
pi-work serve [--config FILE] [--host ADDRESS] [--set-token TOKEN] [--front|-f | --background|-b] [--hide-token]
```

Starts these components in the background by default (`-b` / `--background` explicitly selects the same mode). Use `-f` / `--front` for foreground execution; the modes cannot be combined:

- local authenticated API and Web UI;
- serial Scheduler;
- Pi RPC, Supervisor, and Worker lifecycle;
- Agent Run and Managed Process recovery monitors.

The Web New Goal dialog reads and displays `paths.workspaceRoot` from authenticated system state. Its path field accepts only a relative subdirectory, such as `tutorial` or `team/tutorial`; the Controller safely creates missing directories. Absolute paths, `.`, `..`, repeated `/`, and backslashes are rejected. See `goal new` for CLI path rules; both entry points enforce the same workspace-root boundary.

In background mode, the launcher waits for readiness, prints JSON containing the Controller PID, bind address, local URL, `logFile`, `tokenFile`, `tokenSource`, and effective `apiToken`, then exits. `--hide-token` omits `apiToken` from this output. The Controller has its own session/process group, no terminal input, and stdout/stderr redirected to `stateDir/logs/serve.log`; the daemon never prints the startup Token into that file. It survives launcher exit and terminal closure, and ignores SIGHUP. No systemd unit, login/boot startup, crash restart, or reboot survival is provided.

New configurations bind to `0.0.0.0:43117` (all IPv4 interfaces). Existing explicit `service.host` values are unchanged. `--host ADDRESS` overrides `PI_WORK_HOST` and the config for this launch; use `127.0.0.1` for local-only access or `::` for an IPv6 wildcard. The printed URL uses loopback for wildcard binds so local CLI and Agent RPC work correctly; remote browsers use the server's real IP or hostname, not `0.0.0.0`. Restrict the exposed port and use HTTPS, a VPN, or SSH tunneling on untrusted networks; a bearer token does not encrypt HTTP.

`--set-token TOKEN` overrides authentication only for this Controller's lifetime. It takes precedence over `service.tokenFile` but never changes that file, even when a file Token already exists. The file Token is not accepted by this Controller while a different override is active; other instances are unaffected. After the process exits (including a crash), the next launch without `--set-token` uses the original file Token again. The minimum length is **12 characters**, maximum 4096, using ASCII bearer-token characters (letters, digits, `._~+/-`, optional trailing `=`); longer random values are recommended. Stop the existing Controller before starting another. The supplied value may appear in shell history/launch arguments, and startup prints the effective Token unless hidden; never share either. A background child receives it over private IPC, not through its own arguments/environment/logs.

The temporary Token stays in memory, not `service.json` or a temporary credential file. Local `status`, `stop`, and uninstall checks continue to work without re-entering it, using a private same-user Unix socket (`stateDir/cli-token.sock`, mode `0600`) after verifying the Controller's PID/start identity. Normal exit removes the socket; crash recovery removes a verified stale socket. The socket stores no Token bytes, and does not expose an HTTP credential-retrieval endpoint. If no Token file exists at first launch, initialization creates an independent random file Token for future default launches, not a copy of the override.

Foreground mode prints its local URL and API Token unless `--hide-token` is supplied. Never share token-bearing output. Only one Controller may use a stateDir; another configuration needs a separate stateDir and port.

```bash
pi-work serve
pi-work serve -b --host 0.0.0.0 --set-token 'YOUR_LONG_RANDOM_TOKEN'
pi-work logs --console --follow
pi-work stop --keep-process
pi-work serve -f --host 127.0.0.1
PI_WORK_PORT=43118 pi-work serve --config /srv/pi-work/lab.yaml
```

`Ctrl-C` or `SIGTERM` cleans up the active Agent Run and closes the Controller, but does not silently terminate an independent Managed Process. When `pi.provider/model` are `null`, ordinary Pi defaults are inherited. Pi needs a usable model and credentials; otherwise the design page reports the error and offers retry without losing drafts/messages.

### `pi-work status`

```bash
pi-work status [--config FILE] [--json]
```

Queries the running service for system revision, queue, Goal summaries, active Agent Run, approval counts, and the Managed Process slot. Output is always JSON; `--json` explicitly signals script use.

```bash
pi-work status --json
```

The command fails if the service is stopped, the port differs, or the token is unreadable. Use `pi-work open` if you only need the expected URL.

### `pi-work doctor`

```bash
pi-work doctor [--config FILE] [--quick] [--json]
```

Full checks include:

- Node 24, npm, and the lockfile;
- exact Pi version and RPC/Extension capabilities;
- `prlimit`, bubblewrap capabilities, and actual mount isolation;
- optional Chrome/Chromium;
- token permissions, state repair, single-Agent policy, Core Goal gates, and disk space.

```bash
pi-work doctor
pi-work doctor --quick --json
```

`--quick` skips real Pi RPC, resource-limit, and sandbox probes; skipped checks show `WARN`. It is useful for diagnosis, not a substitute for full release checks. `--json` returns the complete structured report. Overall `FAIL` means a nonzero exit code. Doctor first initializes and repairs the selected state directories.

### `pi-work stop`

```bash
pi-work stop [--config FILE] [--keep-process|--stop-process]
```

Reads PID and process start time from the selected stateDir's `service.json` and signals only the Controller whose identity still matches.

Without a Managed Process:

```bash
pi-work stop
```

With a Managed Process, choose explicitly:

```bash
pi-work stop --keep-process
pi-work stop --stop-process
```

- `--keep-process`: stop the Controller but retain the long-running task. Restarting the same configuration verifies PID/start time/PGID and reattaches monitoring.
- `--stop-process`: stop the entire Managed Process group through the API before stopping the Controller.

The options are mutually exclusive. This command does not stop an instance belonging to another configuration.

### `pi-work config`

The only current subcommand is `effective`:

```bash
pi-work config effective [--config FILE] [--redact]
```

Merges package defaults, user YAML, supported `PI_WORK_*` deployment overrides, and expanded paths, then performs full security validation and outputs JSON.

```bash
pi-work config effective --redact
pi-work config effective --config ./lab.yaml --redact
```

`--redact` hides the API token file path. The command does not read token contents or require the service.

Help entry points:

```bash
pi-work config --help
pi-work config effective --help
```

### `pi-work goal`

View the Goal command index:

```bash
pi-work goal --help
pi-work goal help new
```

#### `goal new`

```bash
pi-work goal new \
  --title TEXT \
  --prompt TEXT \
  --workspace PATH \
  [--background TEXT] \
  [--priority N] \
  [--config FILE]
```

- `--title`: required, at most 200 characters;
- `--prompt`: required, describes the initial goal/question;
- `--workspace`: required, an existing directory under `paths.workspaceRoot`;
- `--background`: optional background;
- `--priority`: 0–100, default 50.

Interactive terminals ask for missing values. Non-interactive use must supply title, prompt, and workspace. New Goals enter `DESIGNING` and queue Goal Design only, not implementation.

This CLI/API-compatible `--workspace` takes an absolute path and does not create directories. To create a subdirectory beneath the configured root automatically, use Web **New Goal**: the full root appears outside the field, and you enter only the relative subdirectory.

#### `goal list`

```bash
pi-work goal list [--state STATE] [--config FILE]
```

Without filtering, lists all Goals. `--state` takes an exact state: `DESIGNING`, `ACTIVE`, `WAITING_HUMAN`, `PAUSED`, `DORMANT`, `SATISFIED`, `ABANDONED`, or `NEEDS_REVIEW`.

```bash
pi-work goal list --state ACTIVE
```

#### `goal show`

```bash
pi-work goal show <goal-id> [--config FILE]
```

Shows lifecycle, priority, revision, active Core Goal revision, Direction, Work Item, and Supervisor Session ID.

#### `goal design`

```bash
pi-work goal design <goal-id> [--config FILE]
```

Shows `draft` (current Markdown, revision, source), `cycles` (AI replies, candidates, and draft-update results), `messages` (feedback and processing state), `status` (QUEUED/RUNNING/FAILED/READY), and `error` on failure. Read-only; send messages with `goal message`.

#### `goal message`

```bash
pi-work goal message <goal-id> \
  --message TEXT \
  [--type GOAL_FEEDBACK|STEER_CURRENT|CONTROL] \
  [--work-item WORK_ITEM_ID] \
  [--config FILE]
```

The default `GOAL_FEEDBACK` type contributes to Goal Design or queues Supervisor Review:

While Goal Design is queued, replying, or stopping, the command returns `GOAL_DESIGN_BUSY` without saving the message or adding a job. Wait for the reply, or interrupt the round in Web and send again after stopping finishes.

```bash
pi-work goal message <goal-id> --message "Add offline acceptance criteria"
```

`STEER_CURRENT` targets the current Worker. Specify `--work-item` explicitly or let the service infer it from the Goal:

```bash
pi-work goal message <goal-id> \
  --type STEER_CURRENT \
  --work-item <work-item-id> \
  --message "Do not modify files outside the generated directory"
```

Messages are persisted before live delivery is attempted. Even a successfully delivered steer remains in the audit and future Review context.

#### `goal core-save`

```bash
pi-work goal core-save <goal-id> \
  --file FILE \
  [--source USER_CREATED|USER_EDITED|USER_ACCEPTED_SUPERVISOR_CANDIDATE] \
  [--config FILE]
```

Reads UTF-8 Markdown and creates an immutable Core Goal revision. `--source` defaults to `USER_EDITED`. Returns revision and SHA-256. Saving does not activate it or start a Worker.

#### `goal core-activate`

```bash
pi-work goal core-activate <goal-id> <revision> \
  --sha256 HASH \
  [--config FILE]
```

Activation succeeds only if the digest exactly matches the saved revision. This is the user's authorization boundary: it creates a permission snapshot, moves the Goal to `ACTIVE`, and queues the first Plan Cycle.

```bash
pi-work goal core-activate <goal-id> 1 --sha256 <64-character-hash-from-core-save>
```

#### `goal pause`

```bash
pi-work goal pause <goal-id> [--reason TEXT] [--config FILE]
```

Moves to `PAUSED` and attempts to terminate this Goal's active Agent Run. It does not implicitly stop a Managed Process.

`WAITING_HUMAN` is already a stopped state and cannot be overlaid with pause. For both stop reasons, the Web UI shows a single resume-task action.

#### `goal resume`

```bash
pi-work goal resume <goal-id> [--reason TEXT] [--decision continue] [--reviewed-work-item ID] [--config FILE]
```

Returns an eligible `PAUSED` or `WAITING_HUMAN` Goal to `ACTIVE`, retains Goal State, and queues a **new** Plan rather than continuing interrupted model output. Before changing state, the backend checks the formal Core Goal, workspace conflicts, whether the old Agent Run has exited, whether a related Managed Process needs identity review, and whether an interrupted Work Item needs human review. Failure leaves state and queue unchanged.

If AI asked a question, save a response in Web **Answer current question** before resuming; the answer is bound to that question's cycle. If AI proposed completion/abandonment but you want more research, specify `--decision continue`. If the current Work Item was interrupted and is `NEEDS_REVIEW`, inspect its records and recovery information, confirm its side effects, and pass `--reviewed-work-item <current-work-item-id>` to acknowledge review. A normally running independent Managed Process does not itself block resumption.

#### `goal abort`

```bash
pi-work goal abort <goal-id> [--reason TEXT] [--config FILE]
```

Immediately interrupts the Agent Run and changes the Goal to `NEEDS_REVIEW`. Decide separately what to do with a Managed Process.

#### `goal abandon`

```bash
pi-work goal abandon <goal-id> [--reason TEXT] [--config FILE]
```

Closes an eligible Goal as `ABANDONED` and terminates its active Agent Run. `ABANDONED` is irreversible and cannot be reopened.

Abandonment preserves files and history. For permanent deletion, open this abandoned Goal's Web detail page and choose **Permanently delete Goal and files**; see the full explanation below.

#### `goal reopen`

```bash
pi-work goal reopen <goal-id> [--reason TEXT] [--config FILE]
```

Returns an eligible `SATISFIED`, `DORMANT`, or `NEEDS_REVIEW` Goal to `ACTIVE` and queues planning. Invalid or duplicate transitions fail rather than silently rewriting state.

All control commands default the reason to `CLI <action>`; provide a meaningful reason for manual actions.

### `pi-work supervisor`

```bash
pi-work supervisor <goal-id> [--message TEXT] [--config FILE]
```

Persists durable Goal feedback and queues a Supervisor cycle. Without `--message`, the default requests a cycle based on the latest authoritative state.

```bash
pi-work supervisor <goal-id> --message "Reassess the failed verification"
```

Returns the accepted message without waiting for the cycle to finish. Watch results with `status`, `goal show`, and `logs`.

### `pi-work approvals` and `pi-work approval`

List approvals:

```bash
pi-work approvals [--state STATE] [--goal GOAL_ID] [--config FILE]
```

States are `PENDING`, `APPROVED`, `DENIED`, `EXPIRED`, and `CANCELLED`.

Human decisions have **no deadline**. `permissions.approvals.defaultTtlMinutes` is fixed at `0`, meaning unlimited waiting, not immediate expiration. Loading an old configuration automatically applies this rule; reinstallation also writes the setting as zero. On service startup, existing `PENDING` requests lose their old deadline. Historical `EXPIRED` requests are not revived, and older approved grants retain their original limits.

The Web inbox offers four choices:

| Choice | Meaning |
| --- | --- |
| **This time** | One protected execution attempt by the next Worker **created after approval**. Bound to that Work Item, never the old Worker or a later one. |
| **Always in this Goal** | Reusable authorization for this exact resource/action/scope in future Workers of this Goal. Not a global or all-actions grant. |
| **Reject** | Deny the request without creating permission. |
| **Reject because…** | Deny and describe the reason or alternative approach. The Supervisor and later Workers receive your guidance. |

There is no period/duration option. A one-shot is recorded as used **before** its protected attempt, so failure, cancellation, or a crash cannot silently replay a payment, publication, or similar operation. Another attempt needs a new request. If its assigned Worker never uses it, it still does not pass to later Workers. URL checks that do not send a request do not consume browser-network permission; actual browser requests cannot reuse it for background or repeated traffic. Multiple checks inside one controlled Web/Git operation share the same execution attempt. For example, a Goal-wide Git push approval still binds the exact commit; another commit needs a different approval.

Every new Worker receives the Goal's pending approval IDs, scopes, and reasons, plus the latest decisions for each scope. It should reference an existing pending ID in its Handoff and continue independent work. The backend atomically deduplicates equivalent pending requests, including requests from different Work Items; references may never cross Goals. Rejection guidance is planning input, not permission to bypass the Brief or security policy.

Historical `EXPIRED` cards remain collapsed by default. Click their disclosure arrow or heading to inspect them. Refreshes and language changes preserve opened cards; reloading starts collapsed again. Older grants' expiration never replays an action or resumes a stopped Goal.

There is no single-approval deletion command/API. Do not delete approval JSON or indexes manually: Handoffs and audit records reference their IDs, and missing records can break lookups or Handoff publication. Permanent deletion of an abandoned Goal removes its approvals together with the rest of its owned records.

```bash
pi-work approvals --state PENDING
pi-work approvals --goal <goal-id>
```

Approve one request:

```bash
pi-work approval approve <approval-id> [--once | --always] [--comment TEXT] [--config FILE]
```

Deny one request:

```bash
pi-work approval deny <approval-id> [--because TEXT] [--comment TEXT] [--config FILE]
```

Examples:

```bash
pi-work approval approve <approval-id> --once
pi-work approval approve <approval-id> --always
pi-work approval deny <approval-id>
pi-work approval deny <approval-id> --because "Use public documentation instead of uploading project source"
```

`--once` is the default; it cannot be combined with `--always`. `--because` must be nonempty and at most 2,000 characters; `--comment` is optional audit text, also visible to Agents. Approval grants future permission. It does not automatically replay the failed call or resume the old Worker or a stopped Goal. Decisions are persisted and queue Supervisor Review to arrange future Work Items when the Goal is runnable.

Command-specific help:

```bash
pi-work approval approve --help
pi-work approval deny --help
```

### `pi-work process`

There is one Managed Process slot for the whole system. View its command index:

```bash
pi-work process --help
```

#### `process status`

```bash
pi-work process status [--config FILE]
```

Shows slot revision, occupancy, active job summary, and identity state.

#### `process start`

```bash
pi-work process start --file SPEC.json [--config FILE]
```

Direct user startup is disabled by default. Explicitly enable it in configuration first:

```yaml
service:
  userProcessStartEnabled: true
```

Spec format:

```json
{
  "goalId": "goal_REPLACE_ME",
  "argv": ["/usr/bin/node", "script.mjs"],
  "cwd": "/absolute/path/beneath/the-goal-workspace",
  "purpose": "Run a bounded verification job",
  "hardTimeoutSeconds": 3600,
  "environment": {
    "LANG": "C.UTF-8"
  }
}
```

`cwd` must belong to the specified Goal workspace, and environment variable names must be allowlisted. The process runs in offline bubblewrap with a read-only workspace, private `/tmp`, dedicated artifact directory, hard timeout, and resource limits.

Workers may start a process internally only when the Brief grants `allowManagedProcessStart` and frozen constraints. That is a separate authorization path from the user CLI switch.

#### `process log`

```bash
pi-work process log \
  [--id PROCESS_ID] \
  [--stream stdout|stderr] \
  [--lines N] \
  [--config FILE]
```

Without `--id`, selects the active slot; an explicit ID reads a historical job. Defaults to `stdout` and 200 lines. The line count is bounded to 1–5000, also subject to `managedProcess.maxLogReadBytes`.

```bash
pi-work process log --id <process-id> --stream stderr --lines 500
```

#### `process stop`

```bash
pi-work process stop [--reason TEXT] [--config FILE]
```

Verifies PID, Linux start time, and PGID before sending `SIGTERM` to the entire group. Sends `SIGKILL` only if the group still exists after the grace period. An identity mismatch enters `NEEDS_REVIEW`, without risking an unrelated process that reused the PID.

```bash
pi-work process stop --reason "Enough samples collected"
```

### `pi-work tui`

```bash
pi-work tui <goal-id|work-item-id|session-id> [--config FILE]
```

A Goal ID or Supervisor Session ID opens the Supervisor Session. A Work Item ID or Worker Session ID opens that Worker's Session.

Requirements:

- no active Agent Run;
- Goal in `PAUSED`, `DESIGNING`, or `WAITING_HUMAN`.

TUI disables the Workbench Extension, skills, prompt templates, and context files to prevent two writers operating on a managed Session concurrently. Exit first, then decide whether to `resume` or use another Goal control.

### `pi-work logs`

```bash
pi-work logs [--goal GOAL_ID] [--limit N] [--config FILE]
pi-work logs --console [--follow] [--limit N] [--config FILE]
```

Ensures the state layout exists using `init` rules, then reads persisted JSONL events directly; no service is required. Reads global events without `--goal`, otherwise that Goal's audit stream. Returns the latest 200 records by default. `--limit` must be a positive integer. Output is always JSON.

```bash
pi-work logs --limit 50
pi-work logs --goal <goal-id> --limit 300
pi-work logs --console --limit 100
pi-work logs --console --follow
```

`--console` reads captured background stdout/stderr as plain text, not JSON events, without initializing state. It reads `stateDir/logs/serve.log`, including previous runs; `--limit` selects lines (default 200, at most 1 MiB of initial history). `--follow` continues across appends, truncation, or log replacement; Ctrl-C exits only the viewer, not the Controller. `--follow` requires `--console`, and `--goal` cannot be combined with `--console`. Both log modes work while the Controller is stopped. Foreground output stays in its terminal and is not recorded here. Console logs append across restarts without automatic rotation; manage retention after stopping the Controller. Use `pi-work process log` for Managed Process stdout/stderr.

### `pi-work repair`

```bash
pi-work repair [--config FILE] [--json]
```

Initializes the selected layout and scans global, Goal, and Work Item JSONL files. Truncates only incomplete final records caused by interrupted writes; complete history is not rewritten. Output lists files actually repaired.

```bash
pi-work stop
pi-work repair --json
```

Stop the Controller before manual repair to avoid racing an active append writer.

### `pi-work open`

```bash
pi-work open [--config FILE]
```

Prints the URL in `service.json` if present, otherwise the configured host/port. Does not launch a graphical browser or verify the recorded PID is alive, so the URL is not guaranteed reachable.

```bash
pi-work open
```

Use the round translation icon in the Web header to choose **简体中文** or **English** from the page's own menu. This changes UI text/date formatting only, not Goal content, AI replies, paths, or original diagnostics. Language preference is stored locally in the browser; the API Token stays only in the current tab's `sessionStorage`. Unsaved design drafts and event connections survive language switching.

The **Connected / Disconnected** pill is also the Token settings button; there is no separate Token button. Click it in either state to enter or replace this tab's Token. Hover, or focus it with the keyboard, to inspect the Controller address, authentication result, last successful connection and failure reason. Token contents are never shown. This changes only the browser's credential, not the server's Token. Connected means the local Controller API was authenticated, not that a model provider is ready. Failed authentication and a broken event connection show Disconnected; a restored authenticated event stream restores Connected.

On phones, the brand, primary navigation, connection button and two icon buttons stay on one line. Spacing and fonts shrink on narrow screens (verified down to 320px in both languages); menu options keep larger touch targets. A compact pending badge may be visually shortened; System still shows the exact total. The browser tab uses the same green π identity as the page.

#### Workbench navigation

The first row contains the primary **Goals / Process / System** sections. **Goals** shows cards with each Goal's title, state, initial-goal summary, workspace, active Core Goal revision, and pending approval count. **New Goal** is also here. Approvals are no longer a primary tab; the global pending badge is beside **System**.

Opening a card keeps the primary navigation and enters that Goal's detail workspace. **Back to all Goals**, the title, state, ID, and brief revision data sit above the left navigation, not in a full-width second header. The right side starts directly with the selected panel. Goal record, active Core Goal, and Goal State revisions are not software versions. Long IDs are visually shortened; hover to see the full ID, whose original text remains selectable/copyable.

The left navigation selects a single panel on the right:

| Panel | Content and actions |
| --- | --- |
| 01 Core Goal & design | Draft and AI discussion, save draft and complete design; after research starts, read the active goal, edit/save new revisions, inspect/activate revisions, and expand read-only design history |
| 02 Approvals | Only this Goal's requests and grant history, pending first; This time, Always in this Goal, Reject, and Reject because. Its navigation badge shows this Goal's pending count |
| 03 Status & messages | State, stop reason, pause/resume and other task controls, Goal State document, answers or messages to Agents, and message history; permanent deletion appears here only for abandoned Goals |
| 04 Directions | Current and historical directions, failure counts, and associated planning/review records with raw details |
| 05 Work & history | Work Item Brief, Handoff, permission/budget details, context references, and Supervisor planning/review history |
| 06 Logs | This Goal's latest 200 structured events with raw details, plus stdout/stderr tails for its current or historical Managed Processes |

Designing Goals open **Core Goal & design** by default; other Goals open **Status & messages**. Navigation refreshes the selected panel in place, without stacking every section into one long page. The URL retains the Goal and panel, supporting browser back/forward and returning to the same panel after reload. Panel changes, language changes, and live updates preserve unsaved drafts and messages in page memory. **Reloading or closing the page still loses unsaved text**; save important edits first.

On narrow screens, Goal identity and a horizontally scrollable section bar move above the panel. Swipe the bar to find other sections; navigation keeps the current section visible without scrolling the document.

Handle **Approvals** inside the corresponding Goal's **section 02**. The UI requests Goal-scoped data and checks ownership again, without mixing other Goals' requests. Grants remain restricted to this Goal and the exact scope; approval does not automatically resume a Goal. Historical expired records start collapsed, preserving opened disclosures across refreshes and language changes. **Process** remains grouped by Goal. The active Managed Process appears in its group, without being duplicated as history. Inspect details, read stdout/stderr, or safely stop the active process group. A group title links directly to its Goal.

**System** adds a **Pending approvals** metric matching the badge beside its primary tab, counting only PENDING requests. The “Goals awaiting approval” summary links directly to each Goal's section 02; System has no cross-Goal decision buttons. The old `#approvals` address redirects to System. Global slots, runtime information, recent system events, and the OpenAPI link remain. Goal logs use a Goal-scoped event stream and do not mix in another Goal's events. They are not the complete raw Pi conversation transcript.

#### Goal Design controls

During Goal Design, only one AI round may be outstanding. **Send to AI and update draft** stays disabled while the round is queued, replying, editing, or stopping. You can keep editing your input; live refreshes preserve it. The backend also rejects additional messages while busy rather than creating extra design jobs.

**Interrupt AI thinking and editing** cancels a queued round or stops the current design Agent, and cancels this Goal's other pending design jobs. Sending remains disabled until stopping finishes. Then edit and send again, or explicitly choose **Retry AI design**. Saved drafts, conversation, and unsaved edits in the current page remain; late output from the canceled round cannot overwrite the draft. Interruption never automatically retries, abandons the Goal, or starts research. Closing the page still loses unsaved page-local edits.

#### Appearance

The round palette icon in the header opens a custom **Light / Dark / System theme** menu, defaulting to the system. Automatic mode follows OS appearance changes immediately; an explicit Light or Dark choice is not overridden by the OS. Themes cover content, editors, approvals, logs, dialogs, and notifications. Switching never reloads the Goal or discards unsaved input.

Header controls share the connection indicator's pill shape and height; theme and language use circular icon buttons. Click or hover to open their page-drawn menus (tap on touchscreens); a check marks the current choice. Clicking pins a hovered menu until a choice, an outside click, or Escape closes it. Keyboard users can use Enter/Space or Up/Down to open, arrows and Home/End to move, Enter/Space to choose, and Escape or Tab to leave. Hover does not steal editor focus. Menus stay within the viewport and use the current theme; no native select popup, image download, or icon dependency is involved.

The choice is saved in this browser origin's `localStorage`, survives reloads, and synchronizes with other tabs on the same origin. It does not change pi-work configuration or other devices' preferences. Clearing browser site data also clears this preference.

### `pi-work uninstall`

```bash
pi-work uninstall [options]
```

Works from any directory without the source tree. The installed package and receipt identify the Pi executable, agent profile, npm prefix, configuration, and state paths.

Regular uninstall:

```bash
pi-work uninstall
```

Removes the Pi Package registration, Workbench npm package, and rebuildable cache under valid ownership markers. Preserves configuration, Goal data, state/logs, and workspaces.

Options:

| Option | Purpose |
| --- | --- |
| `--stop-service` | Authorize safely stopping all verified services/current AI Runs using the npm installation; excludes Managed Processes |
| `--stop-process` | Also authorize stopping Managed Processes using the installation and their services |
| `--purge-data` | Delete exact, owned data/state/cache directories; requires `--yes` |
| `--restore-pi-profile` | Restore the first-install baseline and remove later-added paths; `--replace` preserves the baseline. Requires `--yes`; recommended only for isolated tests |
| `--yes` | Confirm the destructive cleanup options above |
| `--pi FILE` | Override the Pi executable when recovering a damaged installation |
| `--pi-home DIR` | Specify a directory containing `bin/pi`, or an executable, for recovery |
| `--pi-agent-dir DIR` | Override Pi profile for recovery |
| `--prefix DIR` | Override npm prefix for recovery |
| `--config FILE` | Select configuration/stateDir for uninstallation |

Safety rules:

- An atomic package barrier prevents new CLI/Controller startups first.
- All Controllers and marked processes using the package are verified and all stop authorizations obtained before any safe stopping begins.
- Without explicit stop flags, interactive terminals ask and non-interactive use refuses. `--yes` alone never authorizes stopping.
- TUI/other CLI, unverifiable services, and orphan Managed Processes block uninstallation; none are forcibly killed.
- If a process group does not fully disappear within the bounded wait, package deletion is refused.

Complete cleanup for an isolated test environment:

```bash
pi-work uninstall \
  --stop-process \
  --purge-data \
  --restore-pi-profile \
  --yes
```

See [Installation](installation.md) for recovery details.

### `pi-work help` and `pi-work version`

```bash
pi-work help [COMMAND [SUBCOMMAND]]
pi-work COMMAND [SUBCOMMAND] --help
pi-work version
pi-work --version
pi-work -V
```

`version` prints only the semantic version, suitable for scripts and support reports. `help` without a topic shows all top-level commands. An unknown topic returns nonzero and points back to the main help.

## Tutorial: complete a Goal from start to finish

This tutorial assumes installation with `./scripts/install.sh` and both `pi` and `pi-work` on PATH. Replace `<...>` placeholders with actual output from preceding steps.

### Step 1: check help and initialization

```bash
pi-work --help
pi-work init --help
pi-work init
```

The installer normally initializes already; repeating is safe. Inspect actual paths:

```bash
pi-work config effective --redact
```

Confirm `paths.workspaceRoot`, the Pi executable, data/state/cache paths, and port.

### Step 2: configure the model and run doctor

If ordinary Pi already has a usable default model, leave Workbench's `pi.provider` and `pi.model` at `null` to inherit it. Only edit `~/.config/pi-work/config.yaml` when selecting a different model, using provider/model values that Pi already supports:

```yaml
pi:
  provider: "your-provider"
  model: "your-model"
```

Workbench does not copy model keys; Pi still handles authentication. Verify:

```bash
pi-work doctor
```

Resolve every `FAIL`. A disabled/missing browser may produce its associated `WARN`, but unattended execution requires passing Pi RPC and bubblewrap checks.

### Step 3: start the service and connect the UI

Terminal A:

```bash
pi-work serve --front
```

Keep it running. Terminal B:

```bash
pi-work open
pi-work status --json
```

Use the `API Token` printed in terminal A. With `--hide-token`, use the value supplied to `--set-token` if present; otherwise read the original `service.tokenFile` securely (default: `${HOME}/.config/pi-work/api-token`).

Choose **Set API Token** in the UI. The browser keeps it only in the current tab's `sessionStorage`. Health checks and OpenAPI permit anonymous access; other public API endpoints require a bearer token.

### Step 4: create a workspace and Goal

In the Web UI, choose **New Goal**. The dialog displays a workspace root such as `/home/alice/pi-workspaces`; enter `tutorial` in the project subdirectory field. The resulting `/home/alice/pi-workspaces/tutorial` is created if absent. `/tmp/tutorial`, `../tutorial`, and `team//tutorial` are rejected.

Or use the CLI, which requires an explicit absolute path. Create the directory first:

```bash
mkdir -p "${HOME}/pi-workspaces/tutorial"

pi-work goal new \
  --title "Generate and verify a tutorial artifact" \
  --prompt "Generate a deterministic text artifact in the workspace and verify its contents" \
  --background "Work entirely offline without external services" \
  --workspace "${HOME}/pi-workspaces/tutorial"
```

Copy the returned `id`, for example:

```bash
GOAL_ID=goal_0123456789ABCDEF
```

The Goal is now `DESIGNING`. Observe design progress:

```bash
pi-work goal show "${GOAL_ID}"
pi-work goal design "${GOAL_ID}"
pi-work logs --goal "${GOAL_ID}" --limit 100
```

### Step 5: provide Goal Design feedback

The recommended path is the Web UI. A new Goal has an editable Core Goal Markdown draft containing the initial objective, alongside a design conversation. Edit Markdown and choose **Save draft**, or tell AI what to change. Sending a message first saves current edits; each AI round shows its reply and updates the full draft. Continue across rounds to answer questions, narrow scope, and refine acceptance criteria.

You may leave feedback while AI is running; it is retained for the next safe round. Failures show their cause and preserve all content. Fix Pi configuration/credentials, then choose **Retry AI design**. If an AI reply arrives after you saved a newer draft, its candidate remains in the conversation without overwriting your edits. Copy/merge it or explicitly select **Use this AI candidate**. Event refreshes do not clear unsaved drafts or messages being typed.

If the candidate lacks specificity:

```bash
pi-work goal message "${GOAL_ID}" \
  --type GOAL_FEEDBACK \
  --message "Acceptance must include a file path, exact contents, and a local verification command"
```

Wait for the next Goal Design cycle, then inspect it:

```bash
pi-work goal design "${GOAL_ID}"
```

### Step 6: save the user-approved Core Goal

Web path: review objective, scope, exclusions, deliverables, and acceptance/stop criteria, then choose **Save draft**. A draft is editable design material; saving it does not create a Worker. Once the current AI round finishes, choose **Complete design and start research** and confirm. This saves an immutable formal Core Goal revision, activates it, and starts the first planning cycle. Skip directly to Step 8; no file copy or additional CLI command is needed.

The equivalent explicit file/CLI path is useful if you prefer your own Markdown editor:

Copy the candidate into `${HOME}/pi-workspaces/tutorial/core-goal.md` and edit it to something like:

```markdown
# Core Goal

## Outcome

Create `result.txt` in the workspace containing exactly `tutorial-ok` and a trailing newline.

## Constraints

- Work entirely offline.
- Do not modify anything except `result.txt` and necessary verification files.

## Acceptance

- `result.txt` exists.
- `node -e` or an equivalent local command verifies the bytes equal `tutorial-ok\n`.
- The Handoff records execution commands and observations.
```

Save a revision:

```bash
pi-work goal core-save "${GOAL_ID}" \
  --file "${HOME}/pi-workspaces/tutorial/core-goal.md" \
  --source USER_EDITED
```

Copy `revision` and `sha256` from the output:

```bash
CORE_REVISION=1
CORE_SHA256='REPLACE_WITH_64_CHARACTER_HASH'
```

### Step 7: activate explicitly

```bash
pi-work goal core-activate "${GOAL_ID}" "${CORE_REVISION}" \
  --sha256 "${CORE_SHA256}"
```

Only activation moves the Goal to `ACTIVE` and queues Plan. The Supervisor must reread the current Core Goal for every Plan/Review. If the user activates a new revision, decisions based on an older revision are rejected.

### Step 8: observe Plan → Worker → Handoff → Review

```bash
pi-work status --json
pi-work goal show "${GOAL_ID}"
pi-work logs --goal "${GOAL_ID}" --limit 200
```

The UI displays Direction, Work Item Brief, Worker Session, Handoff, Context Refs, and Review. There is only one Agent Run slot, so Supervisor and Worker run serially.

If `goal show` has an `activeWorkItemId`, you may steer it when necessary:

```bash
WORK_ITEM_ID=work_item_REPLACE_ME

pi-work goal message "${GOAL_ID}" \
  --type STEER_CURRENT \
  --work-item "${WORK_ITEM_ID}" \
  --message "Report the actual byte count read during verification"
```

### Step 9: handle Approval

List pending requests:

```bash
pi-work approvals --state PENDING --goal "${GOAL_ID}"
```

Review each exact scope. Approve:

```bash
pi-work approval approve <approval-id> \
  --once --comment "Allow one attempt by the next newly created Worker"
```

Or deny:

```bash
pi-work approval deny <approval-id> \
  --because "This access is outside the Core Goal; use public information instead"
```

You may wait as long as needed before deciding. Choose `--always` instead of `--once` only if the same exact scope should remain authorized for this Goal. Approval does not replay the original operation. The Supervisor receives the decision and your reason and uses them to create a future Work Item. A paused or waiting-for-human Goal remains stopped until its resume prerequisites are met.

### Step 10: pause and inspect with TUI (optional)

```bash
pi-work goal pause "${GOAL_ID}" --reason "Inspect the Session manually"
pi-work tui "${GOAL_ID}"
pi-work goal resume "${GOAL_ID}" --reason "Manual inspection complete"
```

TUI refuses while an Agent Run remains active. Wait for pause/abort cleanup before retrying.

### Step 11: Managed Process (optional advanced step)

The basic tutorial needs no long-running process. If needed and you have explicitly enabled the user startup interface, create a spec using `examples/process-spec.example.json`:

```bash
pi-work process start --file ./process-spec.json
pi-work process status
pi-work process log --stream stdout --lines 200
pi-work process stop --reason "Tutorial long-running task finished"
```

A second process is rejected while the unique slot is occupied.

### Step 12: check results and stop safely

```bash
pi-work goal show "${GOAL_ID}"
pi-work logs --goal "${GOAL_ID}" --limit 300
pi-work process status
```

Without a Managed Process:

```bash
pi-work stop
```

If the slot remains occupied, explicitly choose to retain or stop it:

```bash
pi-work stop --keep-process
# Or:
pi-work stop --stop-process
```

Run `pi-work serve` again when returning to work. If you no longer need the software, use `pi-work uninstall`; tutorial Goals and logs are preserved by default.

## Runtime concepts and security boundaries

### Core Goal, Direction, Work Item, and Handoff

Only the user may save/activate Core Goal revisions. Each Supervisor Cycle may stage at most one Direction, update full Goal State once, and create one Work Item or submit one non-Work-Item decision.

A Work Item Brief freezes the boundary for one Worker Run: role, scope, exclusions, exit criteria, Context Refs, capabilities, budgets, and Managed Process authorization. Each Work Item has an independent Pi Session. Workers cannot read the Core Goal body or create the next Work Item.

Default Worker budgets are 30 model turns, 150 tool calls, and 3,600 seconds (60 minutes), with `tokenLimit: null`. Each Goal allows 25 automatic Supervisor Cycles per UTC day and 50 over its lifetime. A Cycle is a planning/review round, not a Worker model turn. Reinstallation migrates the recognized old defaults (15 turns, 100 calls, 1,800 seconds, 20 daily Cycles); other configured values remain unchanged. Restart the Controller after configuration changes. Existing Goals use the updated defaults for future Work Items; completed Work Items retain their historical budgets, and Goal counters are not reset. A Brief can request a smaller per-Worker budget, but cannot raise the configured ceiling.

Both Supervisor and Worker enable Pi automatic context compaction by default. As execution history grows within the same Session, Pi can summarize old messages and continue. Before each model call, the context hook still injects the current task, Goal State, and permissions. New Work Items still get new Worker Sessions. Pi controls its compaction threshold using model windows/settings. `context.reserveOutputTokens` affects pi-work's input projection only; it is not the model's maximum-output parameter.

Compaction makes model calls and may omit details in summaries. Verify evidence against original Sessions, Handoffs, and Context Refs.

Before finishing, Workers must atomically publish a Handoff distinguishing observations, inferences, unverified claims, and counterevidence, and recording failed attempts, blockers, Approvals, Context/Artifacts, external side effects, and resources needing cleanup.

Successful Handoff publication and durable Review enqueue finish the Worker; no additional model response is required. Subsequent Pi process cleanup has a separate short grace period, not another working turn. Genuine pre-publication budget failures and manual stops are preserved. See [Worker completion and Review scheduling](review-scheduling.md#when-does-the-worker-finish) for failure and upgrade behavior.

### Context Ref

Long tool output, logs, screenshots, research material, and recovery reports are stored as Context Refs. Resident context carries only summaries, sizes, hashes, and references; open content in bounded chunks when needed. Referencing evidence does not elevate its permissions. External pages remain untrusted.

### Web fetch, search, and browser

These are Worker tools, not `pi-work` CLI subcommands. Browser use also requires configuration and role permission. See [Web and Git approval policy](network-policy.md) for complete examples and rules:

- `web-cli-fetch` / `web_cli_fetch`: bounded HTTP(S) text/JSON reading with GET, HEAD, POST, and other methods;
- `web-cli-search` / `web_cli_search`: results from an explicit search endpoint;
- `browser_navigate`, `browser_structure`, `browser_screenshot`;
- `browser_click`, `browser_input`;
- `web_download`: save to an exact new file path after approval;
- `git_clone`, `git_fetch`, `git_pull`, `git_push`: controlled HTTP(S) Git operations with separate approval.

Git clone/fetch support branches and tags, including an optional full SHA-1 `commit` pin verified before workspace changes. Omitting `commit` can reuse a unique eligible existing pin from the Worker's snapshot; explicit `null` selects an unpinned scope. Existing pinned approvals and Goals remain usable after upgrade. For a Goal stopped by the old mismatch, answer its current question to reuse the approved pin, then resume; a broader old pending request need not be approved. See the [Git rules and upgrade notes](network-policy.md#git-has-a-separate-policy).

Public reads, ordinary search, and non-sensitive read-only POST are allowed by default. Sensitive transfers, external changes such as payment/publishing/deletion, private-network hops including redirects, and downloads need their respective approvals. General Agent tools cannot access management ports. Git downloads and push are approved separately; local Git uses offline Shell. Approvals apply only to future Runs, not automatic replay of current calls.

### API

Runtime OpenAPI:

```text
GET /api/v1/openapi.yaml
```

All mutation endpoints require `Idempotency-Key`; resources subject to concurrent updates use `If-Match` revision. SSE events support resumption through `Last-Event-ID`. The CLI handles the local token and random mutation-request idempotency keys automatically.

## Frequently asked questions

### Does help require an existing configuration file?

Help never loads configuration. If `pi-work init --help` reports a configuration error, you are not running this version. Check `pi-work --version` and look for an older installation on PATH.

### INTERNAL_ERROR: Pi Workbench service is not reachable

Ensure `pi-work serve` is running with the matching configuration:

```bash
pi-work open --config /path/to/config.yaml
pi-work config effective --config /path/to/config.yaml --redact
```

### Why is there no Worker after creating a Goal?

Complete Goal Design, then choose **Complete design and start research**, or explicitly run `core-save` and `core-activate`. Only an activated revision authorizes Plan/Worker execution. **Save draft** does not authorize execution.

### Why cannot a workspace be reused?

A Goal owns its workspace for as long as the Goal exists. ABANDONED/SATISFIED alone does not release it. The same directory, symlink aliases, and parent/child overlaps are rejected to prevent two Goals writing into one project. Permanent deletion of an abandoned Goal through its detail page releases the path. Historical directory conflicts are not automatically migrated or deleted.

### How do I permanently delete a project?

1. Choose **Permanently abandon Goal** first. Other states have no delete button; the backend also rejects deletion with an instruction to abandon first.
2. Wait for Agent/tool requests to stop, then choose **Permanently delete Goal and files** in the abandoned Goal's detail page.
3. Review the full project path and cleanup scope in the confirmation, then confirm. This is irreversible and does not use a trash folder.

Cleanup follows fixed rules, without per-file selections:

- Delete the entire project directory, including pre-existing files, Git history, dependencies, and build artifacts. A symlink inside it pointing outside is removed without deleting its external target.
- Delete this Goal's conversations, Core Goal, planning, Handoffs, approvals, Pi Sessions, Context contents, logs/indexes, and attributable request-result caches.
- Delete this Goal's browser profiles, Managed Process artifacts/temp directories, and attributable Run temp directories, including new Git temp files.
- Stop and verify exit of a still-running Managed Process belonging to this Goal when its identity can be verified. Other Goals' processes are untouched.
- **Do not delete external user files**, even if the Goal had permission to modify them. Do not roll back external actions such as Git push. Preserve Pi installation, pi-work configuration, API Token, other Goals, and system-shared caches.

After success, the Goal and its records disappear from the workbench and the workspace path can be reused. Only a minimal system deletion audit with Goal ID and deletion-request receipt remain. Open pages clear the Goal through events.

Deletion refuses replaced paths, overlaps, nested mounts, unknown process identities, or directories still held by other sessions. No force-skip option is provided. Disk failures may leave partial cleanup: the UI does not claim success and retains the Goal/progress. Fix the cause and retry the same action. A retry will not delete a new directory placed at the original path.

After upgrading and restarting, refresh the Web UI to use the feature. Existing ABANDONED Goals need no recreation/configuration changes. Old Git crashes may leave shared `/tmp/pi-work-git-*` directories without ownership markers; they are not deleted based on their names. Shared cache metadata without provable ownership is preserved too.

### Can permanent abandonment finish design?

No. It is the irreversible ABANDONED terminal state: future tasks stop, while saved drafts, conversation, history, and artifacts remain read-only. Use chat to continue designing, **Complete design and start research** to start research, and pause if temporarily stepping away after research has begun.

### Why does pi-work stop need an extra option?

Managed Processes are independent of the Controller. Workbench does not guess whether a long-running task should continue or stop. Explicitly choose `--keep-process` or `--stop-process`.

### Why does uninstall report another pi-work process?

Another configuration is still using the same npm package. Use the PID/configuration details in the error and stop that instance with its own configuration:

```bash
pi-work stop --config /path/to/other.yaml --stop-process
```

Confirm every relevant instance is stopped before uninstalling. Do not delete the npm package directory directly.
