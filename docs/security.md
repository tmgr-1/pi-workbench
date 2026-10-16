# Security model

English | [简体中文](security.zh-CN.md) · [Documentation index](README.md)

Pi Workbench targets one trusted local user on a Linux host. It reduces autonomous-Agent mistakes, unauthorized access, and accidental outbound traffic. It is not a multi-tenant boundary and cannot defend against malicious processes with the same Unix account and debugging privileges.

[Project home](../README.md) · [Known limitations](known-limitations.md) · [Security reporting](../SECURITY.md)

## Trust boundaries

Trusted:

- the local user and their explicit UI/CLI actions;
- Pi `0.85.1`, pinned at installation;
- this repository's source, lockfile, and configuration;
- the Linux kernel, bubblewrap, `prlimit`, and selected Chrome binary.

Untrusted:

- Supervisor/Worker model output;
- workspace contents, dependency scripts, web pages, search results, and Process logs;
- prompts or instructions on browser pages;
- disk state not verified through ownership, revision, and identity checks.

## Role capabilities

The Supervisor may read the Core Goal, maintain Goal State/Direction, read Context/Approval/Process state, stop a Managed Process belonging to the same Goal, and submit one structured decision. It cannot access project files, Shell, browser, web fetch, Approval decisions, or start Workers/Processes.

A Worker executes its frozen Brief using allowed file tools, offline Shell, bounded web/browser tools, Context, and Approval requests. It may start one Managed Process only when explicitly authorized by the Brief. It cannot read the Core Goal body, change Goal State, create Work Items, approve permissions, or stop Managed Processes.

In ordinary Pi Sessions without `PI_WORK_CONTROLLER_URL` and a random Run token, the Extension does not register or enable Workbench tools. Installing the Package must not alter ordinary Pi behavior.

## File access

- Configuration denies by default. Allowed access is the intersection of the workspace, Brief, and permission snapshot.
- Paths are canonicalized and parent realpaths verified; unknown paths require a precise Approval.
- Hard-denied paths override grants, including Docker/Podman sockets and root SSH directories.
- Reads use `O_NOFOLLOW`; writes atomically replace files within a canonical parent and recheck that parent.
- Directory traversal does not follow symlinks. bubblewrap read-only/writable mounts establish the Shell's OS boundary.
- Each Agent Run's logical `/tmp` maps to a separate private directory in stateDir, cleaned after the Run.

The Controller itself runs as the local user, so application-level file tools depend on path checks. Same-account malicious processes may induce TOCTOU races; this remains a risk in the single-user model.

## Shell sandbox

Unattended Shell must use bubblewrap. A failed probe prevents the Run from starting. The sandbox uses minimal HOME, read-only system directories, hidden credentials/agent sockets/container sockets, separate PID/network namespaces, process/memory/file-size limits, and whole-process-group cleanup.

Workbench does not turn hostname allowlists into raw network access: a network namespace is an all-or-nothing switch that cannot reliably constrain arbitrary programs once opened. Shell and Managed Processes are always offline; HTTP(S) uses the controlled broker only.

## Web and browser egress

See [Web and Git approval policy](network-policy.md) for full usage and configuration. Public GET/HEAD, searches, and non-sensitive read-only POST are allowed by default. Sensitive transfers, changes to external systems, private-network access, and file downloads need their respective approvals. Every initial URL and redirect is checked:

1. Canonicalize the exact hostname.
2. Check configuration, precise approval scope, and sensitive-data/side-effect declarations.
3. Resolve DNS.
4. Require exact access approval for loopback, private, link-local, documentation, benchmark, reserved, multicast, and mapped private addresses; deny management-port access.
5. Pin the actual connection to the checked address to reduce DNS-rebinding risk.

A private-network hop still needs approval even when it redirects to a public site. Approval binds the origin, including port, and resolved IPs. Downloads also bind the final URL and destination. Old domain approvals do not grant the new permissions.

Each browser Run uses a separate profile. CDP Fetch routes controlled pages' HTTP(S) requests through the same policy and DNS-pinned transport, then supplies the response. A default-deny egress proxy blocks uncontrolled background/new-window traffic; Chrome disables QUIC/WebRTC leaks and native downloads. Ordinary search input/query submission needs no separate approval. Sensitive input, high-risk actions, and actual sensitive/side-effect transfers are checked separately. Only controlled-page features are supported; opaque file-form uploads and WebSocket are unsupported.

Remote Git uses independent download/push approvals and a smart-HTTP relay, while Git itself remains in an offline namespace. Transfer does not load workspace Git configuration or hooks; relay capability is revoked before local worktree handling. Push binds the commit and reachable history, which must be checked for secrets before approval. Download approval does not authorize push or Shell networking.

Sensitive-data detection relies on declarations, source paths, credential/field patterns, and configured terms; it is not complete DLP. The model must accurately declare unknown business side effects. Protocol checks cannot understand every project secret or business meaning.

Chrome uses `--no-sandbox` only inside mandatory outer bubblewrap isolation. If that isolation is unavailable, BrowserAdapter fails closed.

## Authentication and API

- New configurations bind to `0.0.0.0` (all IPv4 interfaces). `service.host`, `--host`, or `PI_WORK_HOST` can select another literal IPv4/IPv6 address, including local-only `127.0.0.1` / `::1`. Existing explicit bindings are preserved on upgrade.
- Generated file Tokens are random 256-bit base64url strings and persist in a `0600` file, never configuration YAML. `serve --set-token` accepts a 12–4096-character bearer Token for the current process only, overriding but never rewriting that file. Longer random values are recommended. The next launch without an override uses the original file Token.
- Tokens are hashed and compared in constant time.
- The internal Agent API binds a per-Run random token, the unique active lease, and role/Goal/Work Item.
- The remotely served UI uses same-origin API calls; CORS adds no wildcard or arbitrary cross-origin access. The existing loopback-origin exceptions remain. CSP disallows external scripts, frames, and arbitrary connection sources.
- All mutation endpoints require Idempotency-Key; critical state uses revision/ETag.
- Request bodies, Context, tool outputs, and Managed Process logs have hard limits. Background console reads are bounded; the appended console log itself requires operator-managed retention.

The Token grants control of the single-user workbench; it is not a multi-user access-control system. Static UI assets, health, and OpenAPI remain anonymous; project/control APIs require authentication and internal Agent endpoints still require their separate per-Run token. Non-loopback listening does not weaken these checks, but increases exposure. HTTP does not encrypt Tokens or project data: use HTTPS termination, a VPN, or an SSH tunnel on untrusted networks and restrict reachable clients with a firewall. No TLS server, login lockout, or rate limiter is bundled. Protect against both untrusted remote clients and local users.

Both foreground and background startup print the effective Token by default; use `--hide-token` when saving their output. In background mode the child returns it over private startup IPC for launcher display, never through daemon argv/environment/log output. `--set-token` values can still enter shell history and launch arguments; protect both. Temporary Tokens stay only in memory. Local CLI retrieves them through a private same-user Unix socket (`0600` beneath the private stateDir), verifying socket type, owner, permissions, and Controller PID/start identity before and after retrieval. Runtime JSON records only the socket path/source, never the Token. Normal shutdown removes the socket; crash recovery refuses live, changed, or unowned socket paths. There is no HTTP endpoint to retrieve it, no fallback accepting the historical file Token while a different override is active, and no effect on other instances sharing that file.

Background launch uses a new process session, detached stdio, ignored SIGHUP, and no persistent parent IPC after readiness; safe stopping/uninstall still verifies the original PID/start identity. This is not an operating-system service and cannot bypass OS logout policies, shutdown, reboot, or resource management.

## Approval semantics

Approval grants **future permission**, not permission to resume the current call:

- The original operation ends when an approval request is created.
- Human decisions never expire; the effective waiting TTL is fixed at zero. Equivalent pending requests are always deduplicated atomically within a Goal, even with a legacy opt-out configuration.
- Approval is either one protected attempt by the next newly created Worker, or reusable exact-scope permission for this Goal. No period/duration grant. A one-shot is bound and consumed on disk before its attempt; failure, cancellation, concurrency, and restart cannot reuse it, and unused permission never passes to a later Worker.
- Rejection reasons guide both Agent roles and never grant permission. New Workers receive pending scopes and IDs, reusing only same-Goal approval references in Handoffs.
- Permanent global grants and wildcard domains are forbidden.
- Approval produces a new immutable permission snapshot.
- The old Worker does not resume or replay; the Supervisor decides on a new Work Item.

This prevents duplicate side effects from retried browser clicks, network POSTs, or file writes.

## State, processes, and recovery

- Atomic JSON/Markdown, append-only JSONL, directory locks, and fsync reduce partial-write risk.
- Core Goals are bound by revision and SHA-256.
- Agent leases and service PID records include Linux start time, not just PID.
- Managed Processes record PID, PGID, and start time; stop targets the entire group. Identity mismatch enters `NEEDS_REVIEW`.
- Ordinary Shell completion forcibly cleans the process group.
- Crashes do not automatically replay potentially non-idempotent side effects.

## Installation and deletion protections

The installer never uses sudo. It records pre-install Pi settings/profile and performs bounded rollback on failure. `--purge-data` deletes only exact data/state/cache directories with valid `.pi-workbench-owned.json` markers. Root directories, HOME, symlinks, nonempty unclaimed directories, and overlaps are rejected. Regular uninstall preserves persistent data.

`pi-work uninstall` first acquires an exclusive deletion barrier within the package, so new CLI/Controller startups fail closed. It scans `/proc` for the canonical, exact npm package path, reconstructs each Controller's configuration including environment overrides, verifies PID/start time against `service.json`, and obtains all safe-stop authorizations before stopping any service. `--stop-service` authorizes service/AI Run stopping; `--stop-process` additionally authorizes Managed Process stopping; `--yes` authorizes neither.

Other CLI/TUI processes, unverifiable services, or orphan Managed Processes using the package block uninstallation before modification. After an authorized stop, bounded waiting ensures marked group members disappear; a timeout blocks package removal. Reinstallation acquires a prefix installation barrier and reuses the same uninstall flow without bypassing authorization.

API Tokens do not enter events or process-scan output. For interactive connection, `serve` prints the Token by default. If stdout is retained, use `serve --hide-token`; do not share token-bearing terminal logs.

`--restore-pi-profile --yes` is a strong cleanup option for isolated acceptance tests. It removes paths added to the recorded Pi profile after installation. Never use it on a production profile containing concurrent user data.

## Reporting security issues

See the root [Security policy](../SECURITY.md). Do not include API tokens, model credentials, complete Sessions, or unredacted private code in reports.
