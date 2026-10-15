# Documentation

English | [简体中文](README.zh-CN.md) · [Project home](../README.md)

## Start here

1. Follow [installation and removal](installation.md) to prepare Pi, install the package, and start the service.
2. Work through the [complete tutorial](user-guide.md#tutorial-complete-a-goal-from-start-to-finish), then use the command reference when you need an option.
3. Read [Web and Git approvals](network-policy.md) to understand which actions run automatically and how future permissions work.

## Guides

| Document | Contents |
| --- | --- |
| [Installation and removal](installation.md) | Requirements, Pi discovery, configuration, updates, and uninstall |
| [User guide](user-guide.md) | Every CLI command, a complete tutorial, runtime concepts, and FAQ |
| [Operations and recovery](operations.md) | Logs, safe stopping, backups, cleanup, and recovery |
| [Review scheduling](review-scheduling.md) | Notification batching, new information during a Review, and upgrade compatibility |
| [Security model](security.md) | Roles, permissions, sandboxing, networking, and approval boundaries |
| [Web and Git approvals](network-policy.md) | Automatic requests, sensitive transfers, downloads, and Git operations |
| [Known limitations](known-limitations.md) | Unsupported features and remaining risks |
| [Development and testing](development.md) | Architecture, checks, and isolated E2E tests |
| [Changelog](../CHANGELOG.md) | Changes and upgrade notes |
| [Release notes](release-notes-0.3.1.md) | Historical workflow and validation for that release |
| [Contributing](../CONTRIBUTING.md) | Issue reports, pull requests, and bilingual documentation conventions |
| [Security policy](../SECURITY.md) | Private vulnerability reports |
| [Third-party notices](../THIRD_PARTY_NOTICES.md) | Licensing and dependency inventory |
| [OpenAPI reference](../openapi/openapi.yaml) | Machine-readable local control API, shared by both languages |

## Examples

- [Core Goal](../examples/core-goal.example.md)
- [Work Item Brief](../examples/work-item-brief.example.md)
- [Worker Handoff](../examples/handoff.example.md)
- [Configuration](../examples/config.example.yaml) (shared values with bilingual comments)
- [Managed Process spec](../examples/process-spec.example.json)

Example budgets and project requirements are illustrative; effective runtime settings come from the configuration and each Work Item's frozen Brief.

The [original design archive](../design/README.md) remains in Chinese as historical input protected by a checksum manifest. For current behavior, use these guides, the source, and the runtime API.
