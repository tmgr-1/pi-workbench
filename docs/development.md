# Development and testing

English | [简体中文](development.zh-CN.md) · [Documentation index](README.md)

This guide covers the development environment, checks, isolated tests, and architecture entry points. See [Contributing](../CONTRIBUTING.md) for issue and pull request conventions.

[Project home](../README.md) · [Installation](installation.md) · [Changelog](../CHANGELOG.md)

## Supported toolchain

The development and release baseline is recorded in the [capability probe results](pi-capabilities.json): Node 24, the npm lockfile, Pi `0.85.1`, bubblewrap, `prlimit`, and optional Chrome. There are no runtime npm dependencies. Pi and TypeBox are optional peer dependencies supplied by the target Pi environment.

## Setup

```bash
npm ci --ignore-scripts --no-audit --no-fund
```

Do not point test configuration at your real HOME, Pi profile, or production workspaces. Fixtures and E2E tests must use temporary absolute paths.

## Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run package:check
npm run sbom
```

Run the complete local gate with:

```bash
npm run check
```

Tests use Node's built-in test runner. If an additional restrictive sandbox prevents Node from spawning a runner for each test file, the following commands are available for diagnosis only:

```bash
node --test --test-isolation=none test/unit/*.test.js
node --test --test-isolation=none test/integration/*.test.js
```

Release acceptance still requires the normal `npm run check` and real-host E2E tests.

## Real E2E tests

```bash
npm run test:e2e
```

The tests pin the Pi executable found by the capability probe and create isolated:

- `HOME` and `PI_CODING_AGENT_DIR`;
- npm prefix;
- config, data, state, cache, and workspace directories;
- Controller port and Chrome profile.

Coverage includes PATH/npm Pi discovery, installation, ordinary Pi remaining unaffected, inheriting Pi's default model, real Pi RPC/Extension integration, multi-turn Goal Design → user finalization → Plan → Worker → Handoff → Review, the single Agent slot, real bubblewrap mounts and child-process cleanup, Managed Process logs/stopping, DNS-pinned web fetch, Chrome/CDP/egress proxy, Approval, two Controllers sharing one package with unauthorized-uninstall rejection and authorized safe stopping, replacement of an old installation, `pi-work uninstall`, and byte-for-byte profile restoration after repeated reinstalls. The real `~/.pi/agent` hash is checked before and after testing, with cleanup in `finally`.

E2E tests spawn real processes, open loopback ports, and launch Chrome. Run them on a controlled development host. Never use actual configuration directories as test paths.

## Chrome MCP frontend checks

Frontend changes also require real browser interaction, including screenshots, not only API tests. Use the [isolated frontend fixture and checklist](../test/manual/README.md) on the fixed QA port 43118. It supplies Goals, approvals, process history, and real local process output without model calls. Never reuse the user's live Controller or Goal data. The browser regression expression checks panel navigation, async races, dirty input, scoped event streams, Goal-owned approvals, System counts, and themes; manual steps cover creation/editing, approval decisions, interruption, deletion, process stopping, OS theme changes, persistence, and responsive layouts.

## Build and package contents

`npm run build` clears and rebuilds `dist/`, copies the Web UI and runtime OpenAPI, and writes `dist/build-info.json`. Use `npm pack --dry-run` to review release files. Tests, temporary directories, browser profiles, Sessions, and credentials are excluded from the package `files` list.

Release packages must contain `LICENSE` and `THIRD_PARTY_NOTICES.md`. The project license in `package.json`, `package-lock.json`, and `npm-shrinkwrap.json` must remain `MIT`. This does not change the licenses of external components.

Keep current English and Simplified Chinese documentation synchronized. The default `.md` files are English; their `.zh-CN.md` counterparts are Chinese. Commands, configuration keys, API fields, and protocol identifiers must match across languages.

`design/` is a historical input baseline, not the runtime contract. Changing a design document requires regenerating and verifying `design/MANIFEST.sha256`; implementation changes should update the root `openapi/`, current `docs/`, examples, and tests.

## Architecture entry points

| Module | Responsibility |
| --- | --- |
| `src/app.js` | Component assembly, service lock, and lifecycle |
| `src/store/state-store.js` | Entities, atomic state, events, revisions, and recovery |
| `src/scheduler/scheduler.js` | Single Agent Run and serial Supervisor/Worker loop |
| `src/pi/` | Exact-version Pi RPC/Session adapter |
| `extensions/index.ts` | Role tools, system prompt, and context hook |
| `src/context/` | Resident projections, object storage, chunks, and pins |
| `src/permissions/` | Path, command, network, and Approval decisions |
| `src/sandbox/` | bubblewrap, resource limits, and process groups |
| `src/browser/` | Chrome CDP, isolated profiles, and egress proxy |
| `src/process/` | Single long-running Process Slot |
| `src/controller/` | Loopback HTTP, SSE, authentication, and static UI |
| `src/web/` | Vanilla JavaScript UI, hash routes, per-Goal panels/approvals, grouped processes, translations, and Light/Dark/System themes |
| `src/tools/` | Controlled file/Shell/Web/Browser/Process tools |

## Design invariants

Code changes must not relax these invariants:

- `maxActiveAgentRuns = 1` and `maxActiveWorkers = 1`;
- at most one Work Item per Supervisor Cycle;
- Workers cannot spawn agents;
- only the user can save/activate the Core Goal;
- `sandbox.failOpen = false`;
- raw Shell and Managed Processes never receive uncontrolled network access;
- Approval does not replay the original operation;
- there is only one Managed Process Slot;
- purge targets only exact, non-broad paths with ownership markers.

Changes involving permissions, installation, uninstallation, PIDs, paths, or networking require negative tests and real E2E evidence.

## Git workflow

Use small, reviewable commits. Separate design baselines, features, hardening, and documentation/release changes. Do not commit `dist/`, temporary test state, real tokens, or user profiles. Before committing:

```bash
git status --short
npm run check
npm run package:check
git diff --check
```
