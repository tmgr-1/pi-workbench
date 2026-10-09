# Security Policy

English | [简体中文](SECURITY.zh-CN.md) · [Documentation](docs/README.md)

## Supported versions

Only Pi Workbench `0.3.x` is currently supported. Use the exact runtime baseline documented in the [installation guide](docs/installation.md#prerequisites).

## Reporting a vulnerability

Do not open a public issue containing an exploit, API token, model credential, private Session, or private workspace content. Contact the repository owner through a private channel and include:

- affected Pi Workbench commit/version;
- Linux, Node, Pi, bubblewrap and browser versions;
- the violated security invariant;
- minimal reproduction using synthetic data;
- whether filesystem, network, browser, Approval, Agent slot, Process slot, installer or uninstaller behavior is involved;
- sanitized event/error output.

Revoke any exposed token or provider credential before reporting. The local API token can be rotated by stopping the service, securely replacing the configured token file with a new random value at mode `0600`, and restarting.

## Scope

High-priority reports include:

- escaping the Work Item filesystem or bubblewrap boundary;
- raw Shell/Managed Process obtaining network access;
- bypassing exact-domain/private-address checks;
- executing an Approval-gated action before a future permission snapshot;
- Worker access to Core Goal or Supervisor-only operations;
- two simultaneous Agent Runs or Managed Processes;
- unsafe PID reuse handling;
- uninstall/purge deleting an unowned or broader directory;
- exposure of token/credentials through API, event logs or model context.

The product is intentionally single-user and loopback-only. Attacks that already require arbitrary code execution as the same Unix user may fall outside the isolation claim, but we still welcome reports showing how that produces a surprising Workbench security failure.

See [docs/security.md](docs/security.md) for the complete trust and threat model.
