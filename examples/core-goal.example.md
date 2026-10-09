# Core Goal

English | [简体中文](core-goal.example.zh-CN.md) · [Documentation index](../docs/README.md)

> Candidate revision: 3<br>
> Only the user can save and activate this document.<br>
> Natural language cannot loosen hard permissions.

## Original goal

Build an autonomous AI work system for long-term, single-user use without changing Pi core. It should continuously research, implement, and verify abstract goals, making safe progress while the user is offline.

## Background

The user cannot monitor Agents in real time and wants to review progress, Approvals, and feedback in the evening. The system must preserve original evidence and recoverable context rather than relying only on model memory.

## Scope

- Linux first;
- integration through Pi Package, Extension, RPC, and Session APIs;
- one Supervisor and one serial Worker;
- custom context, permission gates, Approval, browser, and local UI;
- one Managed Process slot shared across Worker Runs;
- documentation, OpenAPI, installation, and tests.

## Out of scope

- Multi-user and cloud control planes;
- parallel Workers;
- multiple Managed Processes or a Process queue;
- automatic Git merges;
- macOS and Windows;
- automatic production deployment.

## Expected deliverables

- An installable Pi Package;
- the `pi-work` entry point;
- local Web UI and OpenAPI;
- replayable Goal, Direction, Work Item, Handoff, Approval, and event records;
- human-readable user, operations, and development documentation.

## Success and stop signals

- An abstract goal can complete the Goal Design, Plan, Worker, Handoff, and Review loop;
- at most one Agent Run and one Managed Process at any time;
- Workers cannot leave their workspace, `/tmp`, or approved paths;
- the service can recover from disk after restart without blindly replaying external side effects;
- Context Refs can be unloaded and expanded on demand without losing original Sessions;
- automatic progress stops for user input if the pinned Pi version lacks required public APIs, the sandbox cannot fail closed, or a hard budget is exhausted.

## Supervisor discretion

The Supervisor may create and switch research, implementation, verification, or recovery Directions. It may create only one Work Item at a time and cannot modify project code, the Core Goal, hard configuration, or Approval decisions.

## Worker behavior

Workers execute only the current Brief and do not create follow-up tasks. When an action needs Approval, skip that action and continue independent work. Submit a Handoff only when all remaining work is blocked. Long-running tasks must use Managed Process tools.

## When to ask the user

- Expanding read/write permissions beyond the workspace;
- signing in, uploading, sending, publishing, deleting, purchasing, or granting access;
- changing the overall goal, scope, or hard budget;
- merging protected branches or making production changes;
- irreversible or uncertain side effects.

## Research, implementation, and verification preferences

Prefer official Pi documentation and the pinned version's source code. Complete a minimal vertical loop first. Verify high-impact claims with an independent Verifier Work Item.

## Resource preferences

This example project chooses limits of 30 minutes, 15 turns, or 50k tokens per Worker, and 20 automatic cycles per day. Long-running Processes have a hard timeout of 24 hours. These are illustrative project requirements, not Workbench defaults; the current default Worker `tokenLimit` is `null`.

## Workspace conventions

The workspace is one user-selected directory. Record `baseCommit` when creating a code Direction; commit on success. After the failure limit, the Supervisor arranges recovery to the baseline. Never merge automatically into a protected branch.
