# Pi Workbench

English | [简体中文](README.zh-CN.md)

[English documentation](docs/README.md) · [中文文档](docs/README.zh-CN.md)

A local AI workbench built on [Pi Coding Agent](https://github.com/badlogic/pi-mono) for projects that need repeated planning, execution, and review.

Work with AI to define a goal, then let a Supervisor plan bounded tasks and Workers carry them out. Use the Web UI to follow progress, refine the goal, and handle approvals, or manage the workbench with the `pi-work` CLI.

Pi Workbench adds project scheduling, persistent state, and controlled execution for a single local Linux user. Your existing `pi` workflow remains available.

## Features

- **Collaborative goal design** — Discuss and edit a Core Goal with AI. Execution starts only after you confirm and activate it.
- **Execution and review** — The Supervisor and Workers run serially. Each Work Item gets a separate Worker Session and returns a Handoff for review.
- **Persistent project records** — Inspect goal revisions, plans, runs, context references, and approvals; pause, resume, and investigate failures.
- **Controlled tools** — File, Shell, network, and browser access follow explicit permissions and approval policies.
- **Project cleanup** — Permanently delete an abandoned Goal and its owned files, records, and temporary data.
- **Installation and removal** — Discover an existing Pi installation automatically, check other instances before uninstalling, and retain project data by default.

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

1. Open the local Web URL printed in the terminal and connect with the printed API Token. The page header lets you select English or Chinese.
2. Click **New Goal**, enter your goal, and choose a project subdirectory such as `demo`. The page displays the workspace root and creates a missing subdirectory.
3. Discuss the design with AI or edit the Core Goal draft directly. **Save draft** saves your changes without starting execution.
4. Once the scope and acceptance criteria are ready, click **Complete design and start research** to start planning, execution, handoff, and review.
5. Follow progress, handle approvals, or pause the task. Give each Goal its own workspace without overlapping another Goal's directory.

The service listens on loopback. Its API Token grants access to the local API; keep it private. Use `pi-work serve --hide-token` when saving startup output to a log.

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
