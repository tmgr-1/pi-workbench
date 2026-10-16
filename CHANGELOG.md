# Changelog

English | [简体中文](CHANGELOG.zh-CN.md) · [Documentation](docs/README.md)

User-facing changes are recorded here. Run `pi-work --version` to inspect your installation; see [installation and removal](docs/installation.md) for updates.

## Unreleased

### Added

- `pi-work serve --set-token TOKEN` uses a temporary, memory-only Token (minimum 12 characters) for the current process without changing the original Token file. Local CLI and safe-uninstall checks use a private same-user, PID-verified Unix socket; the next launch without an override uses the original file. `--host` / `PI_WORK_HOST` supports network binding; local CLI and Agent RPC still use loopback for wildcard listeners.
- `pi-work logs --console [--follow] [--limit N]` displays captured background stdout/stderr separately from existing structured event logs.
- A local, green π SVG favicon matching the workbench identity.
- English-first GitHub documentation, complete English and Simplified Chinese guides, paired language links, and documentation indexes.
- Permanent deletion in abandoned Goal details: remove the workspace, Goal records, and attributable internal data while protecting other Goals and system configuration. Existing Goals are supported; unsafe paths and unfinished tasks block cleanup.
- MIT License, with npm metadata, API licensing information, and third-party notices.
- Contributing guide and reorganized README and documentation navigation.
- English/Chinese language switching in the Web UI.

### Changed

- `pi-work serve` now starts a detached background Controller by default (`--background` / `-b` remains explicit); use `--front` / `-f` for foreground execution and update external service wrappers accordingly. Startup waits for readiness and prints PID/URL/log/token-file paths plus the effective Token (`--hide-token` suppresses it). Only the launcher displays it; daemon logs omit it. Background execution survives CLI exit and SIGHUP. Existing PID/start-identity stop and uninstall checks apply; no systemd unit or crash/boot restart is installed.
- New configurations bind to `0.0.0.0`, while existing explicit `service.host` values remain unchanged. Remote access still requires the API Token; HTTP must be protected with HTTPS, a VPN, or tunneling on untrusted networks.
- The connection indicator and Token settings are one Connected/Disconnected button with private-safe connection details on hover or keyboard focus. Replacing the tab's Token cancels the former authenticated stream; failed authentication or stream loss cannot keep a false Connected label. Phone headers remain on one row with compact bilingual controls down to 320px.
- Header controls now share a pill style; theme/language use round, locally drawn palette/translation icons and custom radio menus instead of a native select or language toggle. Menus support hover, click/touch, keyboard navigation, focus-safe dismissal, current-choice marks, and viewport clamping without new dependencies.
- Goal identity, Back, and revision data now sit above the left section navigation, freeing the right panel from a full-width second header. Approvals move to each Goal's section 02 with strict Goal filtering; System owns the global pending badge, overview metric, and per-Goal links. Light, Dark, and system-adaptive themes cover the full UI, persist locally, and follow OS/tab changes without replacing draft inputs.
- The Web UI now uses first-row primary navigation and a full Goal list. Each Goal opens its own workspace with Back, identity/revisions, left section navigation, and one right-hand panel. Approvals and Managed Processes are grouped by Goal; Goal logs use a dedicated scoped event stream. Deep links, browser history, bilingual labels, and page-local unsaved input are preserved across panel/live refreshes.
- Default Worker budgets are now 30 model turns, 150 tool calls and 60 minutes; each Goal allows 25 automatic Supervisor Cycles per UTC day. The lifetime ceiling remains 50 Cycles and the Worker token limit remains null. Reinstallation migrates recognized previous defaults without rewriting historical Work Items.
- Goal Design permits only one outstanding AI round: Web submission stays disabled and the backend rejects more messages until the round ends. A scoped interrupt button stops thinking/editing and pending design jobs, preserves drafts and conversation, and rejects late output without retrying automatically.
- Human approval waiting is unlimited (`defaultTtlMinutes: 0`), including old pending requests after startup migration. New approvals offer This time (one protected attempt by the next new Worker), Always in this Goal (exact scope only), Reject, and Reject because (planning guidance for both Agent roles). Web, CLI, API, and help describe the same semantics; no period/duration grant.
- Historical expired approval cards remain collapsed by default, with expandable details. List refreshes and language changes preserve opened cards. Existing finite approved grants retain their original limits.
- `PAUSED` and `WAITING_HUMAN` both display as stopped in the UI, with a stop reason and one resume action that checks prerequisites.
- The default Worker `tokenLimit` is `null`, replacing the former 50,000-token cap. Reinstallation migrates recognized old defaults.
- Input projection budget `context.hardInputBudgetTokens` is 1,000,000 and output reserve `context.reserveOutputTokens` is 128,000. These are Workbench projection settings, not model capabilities or server quotas.
- The Supervisor reads and summarizes the complete Handoff instead of truncating the summary input to its first 16,000 characters.
- Pi automatic context compaction is enabled by default for both Supervisor and Worker, alongside task context injection. Reinstallation migrates the old disabled default combination and preserves an explicit opt-out.

### Fixed

- Installation checks no longer mistake a slow idle queue poll for an unfinished Goal Design interruption. Regression tests verify durable cancellation and Agent-slot release instead of transient scheduler activity.
- A committed Worker Handoff now ends execution without a closing model round. Post-Handoff process cleanup cannot falsely exhaust the working budget; real earlier failures and manual stops remain authoritative, and a saved report is recoverable if Review enqueue fails.
- Pending Reviews for the same Goal/Work Item coalesce approval and Handoff notifications, retain all input receipts, and skip acknowledged replays without extra model calls or Cycle charges. Notifications arriving after input capture remain queued; old reason-only queues are supported.
- Git downloads accept commit pins consistently with approval scopes, support branch/tag references, and verify the peeled commit before workspace integration. Existing eligible pinned grants remain usable without reapproval; ambiguous names or moved pins fail closed. Agent instructions correct stale pre-upgrade capability summaries.
- Pending requests deduplicate atomically across Work Items with canonical scope fingerprints. New Worker context includes pending IDs/scopes/reasons and latest user decisions; Handoffs may reuse same-Goal approvals without crossing Goal boundaries. One-shot grants are bound and consumed durably, including across concurrency and service restarts.
- Recursive find/grep recheck traversed directories and read files, so an exact nonrecursive directory grant cannot silently authorize its children.
- Idle or locked queues wait for the next scheduled poll, avoiding a busy loop that could monopolize the queue lock and cause Goal deletion to time out.
- A successful Pi compaction or retry no longer leaves a Run incorrectly marked failed because of an earlier recovered model error.

## 0.3.1

### Added and fixed

- Collaborative Goal Design with multiple AI conversation rounds, an editable Core Goal draft, saving, and explicit activation.
- Drafts and feedback survive model configuration errors, with design retries after configuration is repaired.
- Unsaved input and newer drafts are protected from asynchronous replies and refreshes.
- Reinstallation uses the shared uninstaller, checks other instances using the same package, and requests each required stop authorization.
- Safe workspace subdirectory creation, exclusive ownership checks, uninstall protection, and Pi profile restoration.

See the [release notes](docs/release-notes-0.3.1.md) for workflow changes, upgrade considerations, and the validation recorded for that release.
