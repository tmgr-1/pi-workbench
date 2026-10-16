# Pi Workbench

English | [简体中文](README.zh-CN.md)

[English documentation](docs/README.md) · [中文文档](docs/README.zh-CN.md)

A local AI workbench for **unattended, long-running tasks and open-ended research**, built on [Pi Coding Agent](https://github.com/badlogic/pi-mono).

Define the goal with AI, then let the workbench repeatedly plan, execute, review findings, and choose the next step without supervising every model turn. The research path can evolve as evidence emerges; you do not need to prescribe every step in advance. Return to inspect results, refine the direction, or make decisions that need your input.

Pi Workbench adds project scheduling, persistent state, and controlled execution for a single local Linux user. Your existing `pi` workflow remains available.

## Key features

- **Goal-driven research** — Discuss the Core Goal, scope, deliverables, and acceptance criteria with AI. Execution starts only after you confirm and activate the goal.
- **Continuous planning and review** — The Supervisor plans tasks, reviews Worker findings, and adjusts the next step. Supervisor and Worker runs are serial, forming an iterative research loop rather than a fixed script.
- **Fresh task contexts and structured handoffs** — Each Work Item gets a separate Worker Session with task-specific context. Workers return a Handoff for review; subsequent tasks receive selected context instead of inheriting the entire previous conversation.
- **Persistent, traceable progress** — Keep goal revisions, plans, runs, evidence references, approvals, and logs. Inspect how conclusions were reached, pause and resume work, and investigate failures.
- **Goal-focused Web UI and CLI** — Manage Goals in separate workspaces. Navigate each Goal's design, approvals, status, directions, work history, and logs; send feedback without supervising every execution step.
- **Controlled execution and scoped approvals** — File, Shell, Web, Git, and browser operations follow permission policies. Approve a specific action for the next Worker or its exact scope throughout the Goal, with configurable execution budgets and stopping conditions.
- **Project cleanup** — Permanently delete an abandoned Goal and its owned files, records, and temporary data.
- **Installation and removal** — Discover an existing Pi installation automatically, check other instances before uninstalling, and retain project data by default.

Unattended operation remains bounded by configured budgets and permissions. When progress requires human input, the workbench stops automatic execution and waits for you.

Shell commands and long-running processes use bubblewrap and have no direct network access. Web access goes through controlled tools. Read the [security model](docs/security.md) and [known limitations](docs/known-limitations.md) before use.

## Installation

Prepare Linux, Node.js, npm, Pi, bubblewrap, and `prlimit` as described in the [installation requirements](docs/installation.md#prerequisites). Browser tools also require Chrome or Chromium. Supported versions are listed in that guide.

```bash
git clone https://github.com/tmgr-1/pi-workbench.git
cd pi-workbench
./scripts/install.sh
```

The installer discovers npm-installed Pi and its agent profile, checks the environment, builds the package, registers it with Pi, and initializes the workbench. A standard installation needs no Pi directory arguments or separate `pi-work init` step. The installer does not modify Pi's source or copy model credentials.

When an older installation exists, the installer asks to uninstall it first. Running instances require separate consent to stop safely. See [installation and removal](docs/installation.md) for custom paths, unattended installation, and updates.

## Quick start

Configure a working default model and credentials in ordinary Pi, then start the workbench:

```bash
pi-work serve
```

1. The command starts in the background and returns after readiness. Open the printed local Web URL and connect with the printed `apiToken`. `--set-token 'YOUR_LONG_RANDOM_TOKEN'` selects a temporary Token (at least 12 characters) for this process only; without it, the original Token file is used. The page header lets you select English or Chinese.
2. Click **New Goal**, enter your goal, and choose a project subdirectory such as `demo`. The page displays the workspace root and creates a missing subdirectory.
3. Discuss the design with AI or edit the Core Goal draft directly. **Save draft** saves your changes without starting execution.
4. Once the scope and acceptance criteria are ready, click **Complete design and start research** to start planning, execution, handoff, and review.
5. Follow progress, handle approvals, or pause the task. Give each Goal its own workspace without overlapping another Goal's directory.

New configurations listen on `0.0.0.0:43117`; remote browsers use the server's IP or hostname. Existing explicit host settings are preserved; `--host 0.0.0.0` overrides one launch, and `--host 127.0.0.1` keeps it local-only. The Token grants control of the workbench. HTTP is unencrypted: use HTTPS, a VPN, or an SSH tunnel on untrusted networks.

Use `pi-work logs --console --follow` to view background stdout/stderr and `pi-work stop --keep-process` to stop safely. Use `pi-work serve --front` / `-f` for foreground execution. Both modes print the effective Token by default; `--hide-token` hides it from startup output. A temporary Token never overwrites the original file or enters daemon logs; the next launch without `--set-token` uses the file again. Background mode survives CLI/terminal closure without installing a startup service or automatically restarting after a crash.

See the [complete tutorial](docs/user-guide.md#tutorial-complete-a-goal-from-start-to-finish) for a worked example.

## Command line

Workbench management commands use `pi-work`; ordinary Pi uses `pi`. You can perform everyday operations in the Web UI.

```bash
pi-work --help                 # Browse all commands
pi-work init --help            # Learn one command and its options
pi-work help goal new          # Read nested subcommand help
pi-work doctor                 # Check the environment
pi-work status --json          # Inspect the running service
pi-work goal list              # List Goals
pi-work uninstall              # Uninstall from any directory; keep data by default
```

The [user guide](docs/user-guide.md) covers every command, option, and service requirement.

## Documentation

| Topic | English | 简体中文 |
| --- | --- | --- |
| Installation and removal | [Guide](docs/installation.md) | [安装与卸载](docs/installation.zh-CN.md) |
| Commands and tutorial | [User guide](docs/user-guide.md) | [用户指南](docs/user-guide.zh-CN.md) |
| Operations and recovery | [Guide](docs/operations.md) | [运维与恢复](docs/operations.zh-CN.md) |
| Security model | [Guide](docs/security.md) | [安全模型](docs/security.zh-CN.md) |
| Web and Git approvals | [Policy](docs/network-policy.md) | [Web 与 Git 审批](docs/network-policy.zh-CN.md) |
| Known limitations | [Limitations](docs/known-limitations.md) | [已知限制](docs/known-limitations.zh-CN.md) |
| Development and testing | [Guide](docs/development.md) | [开发与测试](docs/development.zh-CN.md) |
| Changes and upgrades | [Changelog](CHANGELOG.md) | [变更记录](CHANGELOG.zh-CN.md) |
| Contributing | [Guide](CONTRIBUTING.md) | [贡献指南](CONTRIBUTING.zh-CN.md) |
| Reporting vulnerabilities | [Security policy](SECURITY.md) | [安全报告政策](SECURITY.zh-CN.md) |

The [OpenAPI reference](openapi/openapi.yaml) is shared by both languages. The [original design archive](design/README.md) is historical input in Chinese, protected by its checksum manifest; current behavior is defined by the source, user documentation, and runtime API.

## Contributing

Issues and pull requests are welcome. Read the [contributing guide](CONTRIBUTING.md) before starting. Report vulnerabilities privately using the [security policy](SECURITY.md); keep credentials and private project data out of public issues.

## License

Pi Workbench is licensed under the [MIT License](LICENSE). External components retain their own licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).
