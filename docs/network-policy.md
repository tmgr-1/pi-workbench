# Web and Git approval policy

English | [简体中文](network-policy.zh-CN.md) · [Documentation index](README.md)

[User guide](user-guide.md) · [Security model](security.md) · [Known limitations](known-limitations.md)

These rules are implemented by **pi-work**, not Pi's built-in approval system. The tools below are Worker tools, not `pi-work` CLI subcommands. Describe the task you need and let the Worker call them. Handle approvals in the Web Approval page or with `pi-work approval`.

## What needs approval?

| Operation | Default handling |
| --- | --- |
| Ordinary GET, HEAD, search, and cross-origin reading on public websites | Automatically allowed; no domain allowlist required |
| POST queries with no sensitive information and no external-system changes | Automatically allowed |
| Sensitive information in the URL, query, headers, or body | Exact transfer approval required |
| External changes such as payment, sending, publishing, authorization, or remote-data deletion | Approval required regardless of HTTP method |
| IP/hostname resolving to private, local, link-local, or nonpublic addresses | Access approval for the origin and resolved addresses required |
| Saving a remote file to a specified path | Download approval required |
| Remote Git clone, fetch, or pull | Separate Git download approval required |
| Git push | Separate Git push approval, bound to commit and target branch |
| General Agent network tools accessing local pi-work management ports | Denied; cannot be approved |

Images and other resources needed to display a browser page, and text/JSON reads stored as Context Refs, are not file downloads. Explicitly saving a page, text, archive, executable, or other file uses the download tool. Download approval does not authorize execution. Native browser downloads remain disabled.

## Using Web tools

Worker call examples, not terminal commands:

```json
{"tool":"web-cli-fetch","input":{"url":"https://example.org/docs"}}
{"tool":"web-cli-fetch","input":{"url":"https://example.org/query","method":"POST","body":{"q":"public documentation"},"effect":"read"}}
{"tool":"web_download","input":{"url":"https://example.org/releases/tool.zip","path":"downloads/tool.zip"}}
```

- `web-cli-search`: requires `query`; optional `endpoint`, defaulting to DuckDuckGo HTML search. Never put project secrets in search terms.
- `web-cli-fetch`: requires `url`; `method` defaults to GET and also supports HEAD, OPTIONS, POST, PUT, PATCH, and DELETE. Supply `headers`, a string/object `body`, or `bodyPath` for a text request body; `body` and `bodyPath` are mutually exclusive. Results are bounded text/JSON and Context Refs. Use `web_download` for attachments or binary responses.
- `sensitive: true`: declares sensitive request data. `sourcePaths` identifies source files; `bodyPath` is automatically included in source checks. `effect: "external-change"` declares a change to an external system. Declaring `read` cannot override detected sensitive data or high-risk actions.
- `web_download`: requires `url` and `path`; supports request headers and sensitive-data declarations. Paths are relative to the current workspace or use the tool's private `/tmp`. Parent directories are created automatically, but existing files are never overwritten and downloaded content is never executed.
- Ordinary browser search input/query submission no longer always requires approval. Passwords, sensitive input, high-risk buttons, and actual transfers are still checked. Input authorization and transfer authorization have different scopes, so two approvals may be required.

Request bodies, complete URLs, and sensitive values are not directly written into these tools' audit summaries or new network approval scopes. Approvals identify the origin, request hash, and risk reasons. Authorization binds method, full URL, headers, body, and effect. A different body/target or expired grant requires a new approval.

### Redirects, DNS, and management ports

Every hop resolves DNS again, checks addresses, and pins the actual connection to a checked IP. A private-network hop requires approval even if it redirects back to a public site. Cross-origin redirects do not retain credential headers such as Authorization or Cookie.

Download approval binds the **final URL and destination**, not the initial short link or an entire domain. A GET is first issued to inspect final address and response headers; before download approval, the file body is neither consumed nor written. If the GET itself changes an external system, declare that change first.

General network tools cannot access local port `43117`, the current instance's management port, or verified management ports of other running instances using the same installed package. Additional protected ports can be configured. Checks cover local interface addresses, loopback, hostname aliases, and IPv4-mapped IPv6. Ports belonging to other installation copies or proxies forwarding to management services must be explicitly configured. Normal internal tool RPC, CLI, and user Web UI access are unaffected.

## Git has a separate policy

```json
{"tool":"git_clone","input":{"repository":"https://example.org/team/project.git","directory":"vendor/project","branch":"main"}}
{"tool":"git_clone","input":{"repository":"https://example.org/team/project.git","directory":"vendor/release","branch":"v1.2.3","commit":"0123456789abcdef0123456789abcdef01234567"}}
{"tool":"git_fetch","input":{"repository":"https://example.org/team/project.git","directory":"vendor/project","branch":"main"}}
{"tool":"git_pull","input":{"repository":"https://example.org/team/project.git","directory":"vendor/project","branch":"main"}}
{"tool":"git_push","input":{"repository":"https://example.org/team/project.git","directory":"vendor/project","branch":"main"}}
```

All four tools require an explicit `repository`, `directory` inside the workspace, and `branch`. For clone/fetch, `branch` selects a branch or tag; use `refs/heads/<name>` or `refs/tags/<name>` when both exist. An ambiguous plain name is rejected, not guessed. Pull selects branches only; push still takes an ordinary local branch name.

- `git_clone`: the destination must not exist. Downloads only the selected branch/tag and its history, without recursive submodules. A tag clone has detached HEAD; lightweight and annotated tags are supported.
- `git_fetch`: updates only local `FETCH_HEAD`, not the worktree or other remote-tracking branches.
- `git_pull`: requires the selected branch and a clean worktree. Fast-forward only; no automatic conflict resolution, overwriting changes, or merge commits.
- `git_push`: pushes the selected local branch's specific commit to the same-named remote branch. No force, deletion, mirror, arbitrary refspec, or other tags. Approval covers reachable commit history, not just the current diff; check that history for secrets before pushing.

Git download approval covers **repository URL, operation, directory, branch/tag selector, and commit pin**. Downloads accept optional `commit`: a full lowercase 40-character SHA-1, or `null` for an unpinned transfer. A pin must equal the selected reference's peeled commit (not an annotated tag object's SHA). Verification occurs in the temporary repository before creating the destination or changing the workspace's `FETCH_HEAD`/worktree; a moved reference fails without dropping the pin or requesting broader approval. A clone approval cannot authorize fetch, another repository, another selector, or push. Push always binds the **commit**; commits added while waiting need new approval. A Git redirect to another repository requires that repository's approval; private-network hops also need network access approval.

When `commit` is omitted, the broker reuses a unique eligible pinned approval for the otherwise identical operation in the current Worker's frozen snapshot. If none exists, it selects `null`; multiple eligible pins require an explicit choice. Explicit `null` never uses a pinned grant. Selection does not consume a one-shot; its actual protected attempt does. Existing pinned approvals retain their original scope and work after upgrade without reapproval. No old Worker acquires new permissions retroactively.

Execution uses a clean temporary Git repository and a relay permitting only smart-HTTP protocol endpoints. Git stays in an offline sandbox. After transfer, relay capability is revoked before local worktree operations. Raw Shell networking stays disabled; user credential helpers, SSH agent, global Git configuration, and hooks are not inherited.

Only unauthenticated HTTP(S) smart-HTTP and SHA-1 ordinary working repositories are supported. Credentialed remotes, SSH, `git://`, linked worktrees, bare working directories, Git LFS, and recursive submodules are out of scope. Authorization does not enable unimplemented capabilities.

Local `git status/diff/add/commit` and local-path clone still run through offline `bash`. They need no extra Git-network approval but remain subject to existing file permissions. A remote `git clone` run directly in `bash` is not converted into an approval tool; it remains offline.

## Configuration and compatibility

```yaml
network:
  mode: public                # public (default), allowlist, or off
  allowedDomains: []          # Exact domains in allowlist mode; no automatic subdomain grants
  protectedLocalPorts: [43117]
  sensitivePaths: [".env", ".env.*", "**/.env", "**/.env.*", "**/*.key", "**/*.pem", "**/secrets/**"]
  sensitiveTerms: []          # Project-sensitive identifiers; never real passwords in shared config
web:
  maxResponseBytes: 2097152    # Ordinary reads: 2 MiB
  maxDownloadBytes: 104857600  # Per file: 100 MiB
  maxRequestBytes: 2097152
  timeoutMs: 30000
git:
  maxTransferBytes: 268435456  # Cumulative transfer/local push-object snapshot limit
  timeoutMs: 300000
```

`mode: off` disables controlled network tools. `allowlist` requests precise access approval for public domains outside the list. Allowlisting never bypasses private-network, sensitive-data, external-change, download, or management-port rules. Size/time limits protect tool resources; they are not token limits.

Old configurations missing these fields automatically merge the new defaults, without reinstalling. Legacy `browser.allowedDomains`, `browser.allowPublicReadNavigation`, `sandbox.network.mode`, Brief `network:domain` entries, and old domain-only `network` approvals no longer grant controlled Web/Git access. They cannot widen the new policy. Old fields remain readable for compatibility; use `network` to control networking. Shell and Managed Processes stay offline.

Approvals enter only **future Runs' permission snapshots**; they never replay the original call automatically. After approval, the Supervisor schedules subsequent work, and a Worker retries with a new snapshot. The current Worker should continue independent work and document pending actions in its Handoff.

For a Goal stopped by the old Git commit/tag mismatch: upgrade and restart through the normal installation workflow, answer its current question with “reuse the existing approved commit pin,” then resume. Do not recreate the Goal or approve a broader scope merely to work around the old limitation. An erroneous old `commit:null` pending request remains unchanged for audit; it does not block a separately authorized pinned action and can be rejected with that explanation. Current Agent instructions explicitly supersede stale summaries claiming the tools cannot accept `commit`.

Human decisions wait indefinitely (`defaultTtlMinutes: 0`). **This time** binds one protected attempt to the next newly created Worker; use is persisted before attempting access and is not replayable after failure or restart. **Always in this Goal** is reusable only for the exact approved scope and Goal, not every request to a domain or every future push. **Reject because** supplies planning guidance to both Agent roles without granting access. Pending scopes and IDs enter new Worker context and are atomically deduplicated across Work Items. See [approval usage and examples](user-guide.md#pi-work-approvals-and-pi-work-approval).

## Detection limits

Sensitive-data checks combine model declarations, source-file rules, credential patterns, sensitive fields, and configured terms. External-change checks combine declared effects, HTTP methods, path/action terms, and GraphQL mutation detection. This is not a complete data-loss-prevention system: arbitrary encoded secrets, business semantics, or write operations disguised as reads may escape recognition. Prompts require avoiding uploads of project-sensitive information and not bypassing checks; Workers must accurately declare unknown business actions.

The browser relays only controlled pages' HTTP(S) requests. Uncontrolled new windows, background Workers, and WebSocket traffic fail closed; sites relying on them may not fully work. Opaque file-form uploads are unsupported. Use explicit text `bodyPath` where appropriate, not implicit browser file uploads.
