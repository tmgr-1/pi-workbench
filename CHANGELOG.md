# Changelog

English | [简体中文](CHANGELOG.zh-CN.md) · [Documentation](docs/README.md)

User-facing changes are recorded here. Run `pi-work --version` to inspect your installation; see [installation and removal](docs/installation.md) for updates.

## Unreleased

### Added

- English-first GitHub documentation, complete English and Simplified Chinese guides, paired language links, and documentation indexes.
- Permanent deletion in abandoned Goal details: remove the workspace, Goal records, and attributable internal data while protecting other Goals and system configuration. Existing Goals are supported; unsafe paths and unfinished tasks block cleanup.
- MIT License, with npm metadata, API licensing information, and third-party notices.
- Contributing guide and reorganized README and documentation navigation.
- English/Chinese language switching in the Web UI.

### Changed

- `PAUSED` and `WAITING_HUMAN` both display as stopped in the UI, with a stop reason and one resume action that checks prerequisites.
- The default Worker `tokenLimit` is `null`, replacing the former 50,000-token cap. Reinstallation migrates recognized old defaults.
- Input projection budget `context.hardInputBudgetTokens` is 1,000,000 and output reserve `context.reserveOutputTokens` is 128,000. These are Workbench projection settings, not model capabilities or server quotas.
- The Supervisor reads and summarizes the complete Handoff instead of truncating the summary input to its first 16,000 characters.
- Pi automatic context compaction is enabled by default for both Supervisor and Worker, alongside task context injection. Reinstallation migrates the old disabled default combination and preserves an explicit opt-out.

### Fixed

- Idle or locked queues wait for the next scheduled poll, avoiding a busy loop that could monopolize the queue lock and cause Goal deletion to time out.
- A successful Pi compaction or retry no longer leaves a Run incorrectly marked failed because of an earlier recovered model error.

## 0.3.1

### Added and fixed

- Collaborative Goal Design with multiple AI conversation rounds, an editable Core Goal draft, saving, and explicit activation.
- Drafts and feedback survive model configuration errors, with design retries after configuration is repaired.
- Unsaved input and newer drafts are protected from asynchronous replies and refreshes.
- Reinstallation uses the shared uninstaller, checks other instances using the same package, and requests each required stop authorization.
- Safe workspace subdirectory creation, exclusive ownership checks, uninstall protection, and Pi profile restoration.

See the [release notes](docs/release-notes-0.3.1.md) for workflow changes, upgrade considerations, and the validation recorded for that release.
