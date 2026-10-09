# Work Item Brief

English | [简体中文](work-item-brief.example.zh-CN.md) · [Documentation index](../docs/README.md)

> Work Item: `work_01JEXAMPLE`<br>
> Direction: `dir_01JEXAMPLE`<br>
> Role: `VERIFIER`<br>
> Goal State Revision: `23`

## Purpose

Verify that, with Pi automatic compaction and the context hook both enabled, the compacted model view still includes the current task and project state while the original Session is retained.

## Known context

- `ctx_pi_context_api_extract`
- `ctx_previous_handoff_claims`
- Pinned workspace version: `git:4d3c2b1`

## In scope

- Read official source and type definitions for the pinned Pi version;
- write a minimal probe;
- record the model's view and the on-disk Session;
- report VERIFIED, REFUTED, or INCONCLUSIVE.

## Exclusions

- Do not change the business implementation;
- do not read another Worker's full Session;
- do not install unrelated dependencies;
- do not access paths outside the workspace;
- do not start a Managed Process.

## Available tools and permissions

- Read-only workspace;
- writable `/tmp/pi-work/work_01JEXAMPLE`;
- local probes and tests allowed;
- access to specified context by reference;
- `allowManagedProcessStart=false`.

## Local exit criteria

- A replayable probe and output are available; or
- current permissions/APIs are proven insufficient for verification; or
- this Run's budget is reached; or
- all remaining work depends on user Approval.

## Return contract

- One atomically published Handoff;
- evidence levels and references for findings;
- probe paths, commands, exit codes, and bound version;
- pending Approval IDs;
- unresolved uncertainties and external side effects.

## Effective budget

These are this illustrative Work Item's chosen limits, not Workbench defaults.

- 30 minutes
- 30k tokens
- 10 turns
- 50 tool calls
