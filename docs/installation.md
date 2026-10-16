# Installation and uninstallation

English | [简体中文](installation.zh-CN.md) · [Documentation index](README.md)

This guide describes the supported Pi Workbench installation workflow. Run the initial installer from the repository root. Once installed, `pi-work` commands work from any directory.

[Project home](../README.md) · [User guide](user-guide.md) · [Changelog](../CHANGELOG.md)

## Contents

- [Prerequisites](#prerequisites)
- [Standard installation](#standard-installation)
- [Initial configuration](#initial-configuration)
- [Starting the service](#starting-the-service)
- [Regular uninstall](#regular-uninstall-keep-data)
- [Full cleanup and exact restoration](#full-cleanup-and-exact-restoration)
- [Environment variables](#environment-variables)
- [Troubleshooting](#troubleshooting)

## Prerequisites

Required:

- Linux x86_64 or arm64;
- Node.js 24.x and npm;
- an executable Pi Coding Agent `0.85.1`;
- `bwrap`;
- `/usr/bin/prlimit`;
- Goal workspaces under the configured `paths.workspaceRoot`.

Google Chrome or Chromium is also required when `browser.enabled` is enabled. Controlled remote Git tools require `/usr/bin/git`; see [Web and Git approval policy](network-policy.md) for their approval rules and supported operations. Pi manages model credentials itself. The installer does not read or copy API keys.

If Pi was installed with `npm install --global @earendil-works/pi-coding-agent`, check that these commands work in your current shell:

```bash
node --version
npm --version
command -v pi
pi --version
bwrap --version
```

Pi must report exactly `0.85.1`; the Node major version must be 24.

## Standard installation

Get the source:

```bash
git clone https://github.com/tmgr-1/pi-workbench.git
cd pi-workbench
```

Run from the repository root:

```bash
./scripts/install.sh
```

The installer discovers Pi in this order:

1. Explicit `--pi` / `PI_WORK_PI_EXECUTABLE` override.
2. `pi` in the current `PATH`.
3. `@earendil-works/pi-coding-agent` in the global npm root for the current Node/npm environment.
4. If no unique installation can be identified, fail and request an explicit path.

After discovery, it prints the Pi command path, resolved symlink target, npm package root, agent profile, and Workbench installation prefix. The default agent profile is `~/.pi/agent`; if Pi uses `PI_CODING_AGENT_DIR`, the installer uses that value. Configuration and the installation receipt record the absolute Pi executable path, so subsequent commands do not depend on the current directory.

Workbench defaults to Pi's discovered npm prefix, such as the current NVM Node version directory. Both `pi` and `pi-work` then share the same `bin/`, with no additional PATH setup. If that prefix is not writable, installation safely falls back to `~/.local` and prints a notice.

With NVM, mise, or a similar version manager, install in the Node 24 environment you intend to keep using. Switching Node/npm prefixes may remove both commands from PATH until you switch back.

Overrides are only needed when multiple Pi installations exist or PATH points to a different version:

```bash
./scripts/install.sh --pi /absolute/path/to/pi
./scripts/install.sh --pi-home /absolute/path/to/pi-prefix
```

Application data locations do not depend on the npm installation location:

| Content | Default path |
| --- | --- |
| CLI | `<discovered writable npm prefix>/bin/pi-work`; otherwise `~/.local/bin/pi-work` |
| npm package | `<same prefix>/lib/node_modules/pi-workbench` |
| Configuration | `~/.config/pi-work/config.yaml` |
| Data | `~/.local/share/pi-work` |
| State/logs | `~/.local/state/pi-work` |
| Cache | `~/.cache/pi-work` |
| Workspace root | `~/pi-workspaces` |

Initialization creates `workspaceRoot`. The Web UI displays its expanded absolute path in the New Goal dialog. Enter only a subdirectory beneath it; missing directories are created automatically. The CLI `pi-work goal new --workspace` instead requires an existing absolute directory.

Custom installation example:

```bash
./scripts/install.sh \
  --pi /absolute/path/to/pi \
  --prefix /absolute/user-prefix \
  --config /absolute/config.yaml \
  --pi-agent-dir /absolute/isolated-pi-agent
```

`--pi-agent-dir` registers the Pi Package only in the selected agent profile. The installer never overwrites an old installation directly: it asks to uninstall first, then uses the same uninstall script as `pi-work uninstall` before installing the replacement. Configuration, Token, Goal data, and workspaces are preserved by default. `--skip-checks` is only for release pipelines that have already checked the same commit; it still builds and runs the final doctor check.

### Reinstalling or updating

Safe stopping interrupts the current AI Run. Interrupted work may enter NEEDS_REVIEW and need review before continuing. Keeping Goal data does not mean blindly resuming unfinished external operations. Multi-instance uninstallation cleans owned data/state/cache only for the selected configuration; other instances' data is preserved by default.

Running `./scripts/install.sh` again in an interactive terminal first asks whether to uninstall the old version and reinstall. This does not authorize stopping active services: the shared uninstaller asks separately for safe service stopping, and Managed Processes require separate consent. Declining any required confirmation leaves the old installation and services unchanged.

Non-interactive use requires explicit authorization:

```bash
./scripts/install.sh --replace                 # No service is using the old installation
./scripts/install.sh --replace --stop-service  # Also authorize safely stopping services using it
./scripts/install.sh --replace --stop-process  # Also authorize stopping Managed Processes
```

Alternatively, run `pi-work uninstall` from any directory, then run the installer from the new source tree. Reinstallation checks and packages the replacement before uninstalling the old version, so build failures do not disturb the installed version. Uninstall failures, active TUI/unverifiable processes, or leftover package directories block replacement. If the old version is removed but the new installation fails, the new registration/package is rolled back; the old version is not automatically restored. Configuration, Goals, and workspaces remain available for a retry.

The installation workflow:

1. Checks exact versions and required commands.
2. Runs `npm ci` using the lockfile.
3. Runs `npm run check` and packages the build.
4. If needed, confirms and reuses the shared uninstall workflow; then records the pre-install Pi profile/settings.
5. Installs the npm package in the selected prefix.
6. Registers the local Package with the official `pi install` command.
7. Writes default configuration if absent; existing configuration migrates only known old defaults and retains other settings.
8. Initializes private directories with ownership markers and a `0600` token.
9. Runs the full `pi-work doctor`.
10. Performs bounded rollback of completed steps if installation fails.

The Web/Git policy upgrade needs no manual configuration changes. Missing `network`, `web`, and `git` sections use the new defaults; the old requirement to approve every form submission/input no longer applies. Restart the service after upgrading to use the new tools and policies in subsequent Workers. This is not a hot update to already running old processes. See [Web and Git approval policy](network-policy.md).

Approval-policy upgrades also need no manual edits: effective human waiting TTL is always `0` and equivalent pending-request deduplication is always enabled, including old configurations. Reinstallation writes these settings to the configuration. Starting the updated service removes old deadlines from still-pending requests; it does not revive historical `EXPIRED` requests or widen older approved grants. The inbox then offers **This time**, **Always in this Goal**, **Reject**, and **Reject because**; CLI equivalents are in the [user guide](user-guide.md#pi-work-approvals-and-pi-work-approval).

Only a fallback to `~/.local` whose `bin` is missing from PATH requires a PATH adjustment. The installer prints instructions; add this to your shell configuration:

```bash
export PATH="${HOME}/.local/bin:${PATH}"
```

## Initial configuration

Edit `~/.config/pi-work/config.yaml` and check at least:

```yaml
pi:
  executable: /home/alice/.nvm/versions/node/v24.19.0/bin/pi
  requiredVersion: "0.85.1"
  autoCompaction: true
  provider: null
  model: null

context:
  disablePiAutomaticCompaction: false

paths:
  workspaceRoot: ~/pi-workspaces
```

Leave `provider` and `model` at `null` to use Pi's own configured defaults. Explicit values must be recognized by the installed Pi version.

Pi automatic context compaction is enabled for both Supervisor and Worker by default; the existing context hook continues injecting task and project state. Reinstalling migrates the old `autoCompaction: false` / `disablePiAutomaticCompaction: true` combination, including configurations containing only one old switch. To intentionally disable compaction, set `pi.autoCompaction: false` and keep `context.disablePiAutomaticCompaction: false`; this combination is retained on reinstall. Restart the Controller after configuration changes.

If ordinary Pi has no usable default model, Goal Design reports the failure and preserves drafts/feedback. Configure Pi's model and credentials, then use the AI design retry button; no new Goal is necessary.

Configuration is a security boundary and supports a restricted YAML subset: aliases, anchors, tags, and merge keys are rejected. Inspect the effective configuration with:

```bash
pi-work config effective --redact
pi-work doctor
```

## Starting the service

Start in the background (default; `-b` is optional):

```bash
pi-work serve
```

With a custom configuration:

```bash
PI_WORK_CONFIG=/absolute/config.yaml pi-work serve
```

The launcher returns only after the detached Controller is ready and prints its PID, local URL, log file, token-file path, Token source, and effective `apiToken`. Closing the CLI or terminal does not stop it. `pi-work serve --set-token 'YOUR_LONG_RANDOM_TOKEN'` selects a temporary Token for this process only, even when a file Token exists; it never overwrites `service.tokenFile`. The next launch without the option uses the original file again. The minimum is 12 bearer-token characters (maximum 4096); longer random values are recommended. Stop the old Controller before starting another. Token-bearing command arguments and startup output are sensitive; use `--hide-token` to suppress startup display and do not share shell history. Background children receive supplied Tokens through private IPC, not argv/environment.

```bash
pi-work logs --console --limit 100
pi-work logs --console --follow   # Ctrl-C closes only the viewer
pi-work status --json
pi-work stop --keep-process
pi-work serve --front             # -f: foreground, after stopping the old instance
```

Both foreground and background startup print the effective Token unless `--hide-token` is set. Only the launching CLI prints it; the daemon's captured stdout/stderr in `stateDir/logs/serve.log` (`0600`) omits the startup Token. Temporary Tokens stay in memory; a private same-user `0600` Unix socket lets local CLI and safe-uninstall checks manage this process without modifying the file Token. The socket closes on exit and verified stale sockets are recovered after crashes. Retain/remove old console logs while stopped as needed. The original `pi-work logs` still reads structured events, not console output. No systemd service, login/boot startup, or automatic crash restart is installed. External service wrappers should use `serve --front --hide-token` and preserve the same configuration environment.

New configurations listen on `0.0.0.0:43117`; existing explicit `service.host` values remain unchanged during upgrade. Use `--host 0.0.0.0` for one launch or edit `service.host` for a persistent change; `--host 127.0.0.1` restricts access to this machine. Remote browsers use the server's IP or hostname. Wildcard binds still print a loopback URL for local CLI/Agent connections. Tokens do not encrypt HTTP: restrict the port with a firewall and use HTTPS, a VPN, or an SSH tunnel on untrusted networks. See the [security model](security.md).

## Regular uninstall: keep data

Run from any directory:

```bash
pi-work uninstall
```

No need to return to the source tree or re-enter Pi, npm prefix, or agent profile paths. The installation receipt supplies these values; missing fields in old receipts trigger automatic Pi discovery.

Uninstallation first establishes an atomic barrier in the package: new `pi-work` commands fail closed. It then scans the current user's `/proc` entries for processes using the same Pi Workbench npm package:

- Every Controller's PID/start time, configuration, and runtime state are verified before requesting authorization to stop services. Multiple configurations and environment-selected instances are included.
- Interactive terminals without stop flags ask for authorization; non-interactive use refuses without explicit `--stop-service` (service/current AI Run) or `--stop-process` (also Managed Processes).
- `--yes` confirms purge/profile restoration only; it does not authorize safe service stopping.
- Active TUI/other CLI processes, unverifiable services, and unmanaged orphan processes block uninstallation before any instance is stopped or files are removed. They are not forcibly killed; exit them manually or safely stop them with their original configuration.
- Managed Processes started by this version and retained through `--keep-process` carry package/stateDir markers and are also detected.
- Stopping Managed Processes needs separate consent; neither `--stop-service` nor `--yes` implies it.
- Only after authorization does the shared `pi-work stop` logic stop all verified services. PID reuse or timeout blocks package deletion.

After an explicitly authorized Managed Process stop, the uninstaller waits up to five seconds inside the barrier for the process group's namespace/child records to disappear completely from `/proc`. A timeout still prevents package deletion.

For example:

```bash
PI_WORK_CONFIG=/path/to/other.yaml pi-work stop --stop-process
pi-work uninstall
```

Regular uninstallation:

- unregisters the Package through Pi's official remove capability;
- removes the npm package and launcher from the user prefix;
- uses `lstat/readlink` to remove residual symlinks still pointing to this package, including dangling links; it refuses to alter `bin/pi-work` if another installation or an ordinary file occupies it;
- deletes rebuildable caches with valid ownership markers;
- preserves configuration, Goal data, Sessions, Context, events, and state logs;
- restores pre-install Pi settings byte-for-byte only if they have not changed concurrently since installation; otherwise preserves the user's changes.

An occupied Managed Process slot blocks uninstallation until its stop is authorized.

## Full cleanup and exact restoration

In an isolated test environment, or when all Workbench data is definitely no longer needed:

```bash
pi-work uninstall \
  --stop-process \
  --purge-data \
  --restore-pi-profile \
  --yes
```

This is destructive. It deletes only the exact configured data/state/cache directories with valid `.pi-workbench-owned.json` markers, removes paths added to the selected Pi profile after installation, and restores recorded settings. Across repeated `--replace` reinstalls, this explicit cleanup mode retains the first installation's profile/settings baseline. Regular uninstall still preserves Pi files and concurrent settings changes created during use.

Do not use this mode as “cache cleanup” on a personal profile: it also removes paths you added after the first installation. Root directories, HOME, symlinks, unmarked directories, and overlapping paths are rejected.

`--purge-data` does not delete configuration files or workspaces outside data/state/cache. For tests, put HOME, configuration, prefix, Pi agent directory, and workspace under a dedicated temporary root.

After success, `pi-work` disappears with the npm package. Use the source-tree recovery entry point only if the installed CLI is damaged and cannot start:

```bash
./scripts/uninstall.sh --config /absolute/config.yaml
```

## Environment variables

Supported deployment overrides:

- `PI_WORK_CONFIG`
- `PI_WORK_DATA_DIR`
- `PI_WORK_STATE_DIR`
- `PI_WORK_CACHE_DIR`
- `PI_WORK_WORKSPACE_ROOT`
- `PI_WORK_TOKEN_FILE`
- `PI_WORK_HOST`
- `PI_WORK_PORT`
- `PI_WORK_PI_EXECUTABLE`
- `PI_WORK_PREFIX` (installation/uninstallation scripts)
- `PI_CODING_AGENT_DIR` (Pi profile)

Environment variables override corresponding deployment values in configuration. Setting `PI_WORK_DATA_DIR` also moves the isolated browser `profileRoot` beneath that directory's `browser-profiles/`. Do not pass large permission policies or model credentials through environment variables.

## Troubleshooting

Keep complete terminal output after an installation failure, then run:

```bash
PI_WORK_CONFIG=/absolute/config.yaml ./scripts/doctor.sh --json
```

Common causes include mismatched versions, `bwrap` blocked by kernel policy, missing Chrome, token permissions other than `0600`, unknown files in custom directories, or a workspace outside `workspaceRoot`. See [Operations](operations.md) for further recovery guidance.
