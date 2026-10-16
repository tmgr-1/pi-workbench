# Known limitations

English | [简体中文](known-limitations.zh-CN.md) · [Documentation index](README.md)

This page describes the current implementation's boundaries. Configuration cannot enable a capability that has not been implemented.

[Project home](../README.md) · [Installation](installation.md) · [Security model](security.md)

## Environment and deployment

- Intended for single-user Linux use with one Controller per instance. The same user's UI may be reached remotely through the configured listener and Token; this is not a multi-tenant or team control plane. HTTP is not encrypted; protect network exposure.
- Only the toolchain listed in [Prerequisites](installation.md#prerequisites) is validated. Pi is not upgraded automatically, and there is no in-place `pi-work upgrade` command.
- No default systemd user unit, startup service, tray application, or automatic browser launch. `pi-work open` only prints the URL.
- `serve` is detached by default and survives CLI/terminal closure; `--front` / `-f` opts into the foreground. It does not provide crash restart, boot startup, or an exemption from OS user-session cleanup policies. Background console history is readable with `logs --console [--follow]` but not automatically rotated.
- The Web UI exposes runtime OpenAPI but does not bundle a third-party Swagger UI, keeping the frontend offline-capable and free of frontend supply-chain dependencies.
- No daily report, diagnostic-bundle export, Goal export/import, or automatic consistent-backup command.
- File storage is designed for one host. NFS/distributed locks, database replication, and multiple concurrent writer processes are unsupported.

## Tools and processes

- Raw Shell and Managed Processes are always offline. Network access uses controlled Web/browser tools and separate Git tools. An approval never opens Shell networking; see [Network policy](network-policy.md).
- `web-cli-search` uses DuckDuckGo HTML search by default and also supports an explicit HTTP(S) endpoint. It is not a provider SDK with API credentials; results are untrusted web content.
- The browser supports controlled navigation, structure inspection, screenshots, CSS-selector clicks, and input. File downloads must use `web_download`. Opaque file-form uploads, WebSocket, background Worker/new-window networking, arbitrary JavaScript, keyboard macros, and reuse of a user's signed-in profile are unsupported.
- Remote Git tools currently support only unauthenticated HTTP(S) smart-HTTP with SHA-1 ordinary working repositories. SSH, URL credentials, linked worktrees, bare working directories, LFS, recursive submodules, force pushes, and remote branch deletion are unsupported. Pull requires a clean worktree and fast-forward; fetch updates only FETCH_HEAD.
- Sensitive-data and business-side-effect detection is not complete DLP. It relies on Worker declarations, source paths, patterns, and configured terms; unknown business semantics and encoded secrets cannot always be recognized.
- Approvals for high-risk browser actions authorize future Runs only. The UI cannot resume the previous click immediately.
- There is one Managed Process, with a read-only workspace and one artifact directory. There is no queue, preemption, aggregate cgroup accounting, or force-release command for `NEEDS_REVIEW`.

## State and workspaces

- Abandoned Goals can be permanently cleaned up from their detail page. Cleanup is not an atomic transaction across directories; failed deletion keeps progress for retry. It neither tracks/deletes external user files nor guesses ownership of old, unmarked shared temporary directories. Deleting only the workspace folder does not stop tasks or clear internal Workbench records.
- After a Direction reaches its failure limit, only a MAINTAINER recovery Work Item is allowed, if recovery is possible. There is no automatic Git rollback, and uncommitted changes are not deleted on the user's behalf.
- State schemas have no general migration framework. Back up and follow release-specific migration instructions before restoring across versions.
- Design drafts can be initialized lazily from old saved Core Goals/candidates, but existing overlapping workspaces are not migrated automatically. A historical shared or overlapping directory blocks research startup and is reported in the UI. Create a new Goal in an independent directory and copy the reviewed draft.
- Workspace ownership checks cover all Goals in the same dataDir. Separate configuration instances need independent, non-overlapping workspaceRoot directories. Using different dataDir values does not make it safe to write to a shared project folder.
- Context search is bounded local text matching, not a vector database. Binary Context objects expose metadata only.

## Isolation and residual risks

- Controller file tools use canonicalization, `O_NOFOLLOW`, and atomic parent-directory rechecks. A malicious concurrent process under the same Unix user may still cause residual TOCTOU races. The controlled Shell's actual OS boundary is bubblewrap.
- Resource limits use `prlimit` and namespaces, not full cgroup isolation. Kernel OOM and host disk exhaustion still need operational monitoring.
- Doctor's Core Goal gate includes source-contract checks; it is not formal verification.

Improvements must not relax fail-closed behavior. Do not bypass Approval, DNS/address checks, PID identity checks, or ownership markers for raw networking, browser convenience, or easier recovery.
