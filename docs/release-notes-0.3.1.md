# 0.3.1: collaborative Goal Design and safe reinstallation

English | [简体中文](release-notes-0.3.1.zh-CN.md) · [Documentation index](README.md)

This historical page preserves this release's workflow changes, upgrade instructions, and validation record. See the [Changelog](../CHANGELOG.md) for later changes and the [User guide](user-guide.md) for current usage.

## Recommended workflow

1. Run `pi-work serve` and connect to the Web UI with the printed URL and API Token.
2. Create a Goal, entering only a project subdirectory beneath the workspace root. Missing directories are created safely.
3. Edit the Core Goal Markdown directly or send the AI a message. Each round displays the reply and updates the draft; discussion can continue across multiple rounds.
4. **Save draft** saves design material only. After confirming scope, deliverables, acceptance criteria, and stop conditions, choose **Complete design and start research**.
5. Formal revisions are immutable. After research starts, you can save and explicitly activate a new revision. Design conversations remain in collapsible history.

Pi's default model can be inherited directly. If the model is missing or credentials fail, the page shows the specific error and preserves drafts/messages for retry after configuration is fixed. Late AI replies do not overwrite a newer saved revision; event refreshes do not clear unsaved input.

In this release, permanent abandonment was an irreversible terminal state, not completion or pause. The workspace, saved drafts, history, and artifacts remained as read-only records, and the directory could not be assigned to another Goal. Later releases added permanent deletion of abandoned Goals; consult the current guide for that workflow.

## Updating from an older version

Run from the new source tree:

```bash
./scripts/install.sh
```

If an old version is found, the installer asks to uninstall before reinstalling. It uses the **new shared uninstaller**, so an old CLI lacking these protections does not bypass the checks. All services using the same installation are verified, with separate authorization to stop services/current AI Runs and Managed Processes. Active CLI/TUI, orphan, or unverifiable processes must be safely exited first.

Use `--replace` in non-interactive environments. It approves replacement, not stopping. Add `--stop-service` or `--stop-process` as needed. `--yes` does not approve stopping. Configuration, Token, Goals, and workspaces are preserved by default; safely interrupted work may need review.

`pi-work uninstall` still works from any directory. Residual symlinks, including dangling links, are checked and cleaned up; links to other installations and ordinary files are not deleted. Explicit profile restoration for isolated acceptance tests retains the first-installation baseline across repeated reinstalls. Do not use it to clean personal Pi data.

Pre-existing overlapping workspaces are not automatically migrated or deleted. The UI blocks research startup. Create a new Goal in an independent subdirectory and copy the reviewed draft.

## Validation record

Unit/integration tests, build, package checks, and real Pi 0.85.1 E2E tests under isolated HOME/npm prefix/Pi profile all passed for this release. E2E used a local deterministic model and covered two design rounds, user finalization, the Worker loop, unauthorized two-instance rejection, authorized safe reinstallation, and final byte-for-byte restoration. The real user's Pi profile digest stayed unchanged before and after testing.

Chrome testing covered multi-turn discussion, draft saving, input/focus preservation, formal-revision prefilling, failure/retry, read-only abandoned history, and responsive layouts. Test tabs, services, and temporary data were cleaned up; the user's existing installation was not replaced.

Full guides: [Installation](installation.md) and [Command reference and tutorial](user-guide.md).
