# Chrome MCP frontend QA

English | [简体中文](README.zh-CN.md)

[中文工作台导航](../../docs/user-guide.zh-CN.md#工作台导航) · [Workbench navigation](../../docs/user-guide.md#workbench-navigation)

Use this isolated fixture for actual Chrome MCP interaction, not a production Goal:

```bash
node test/manual/web-fixture.mjs
```

The fixture reads the fixed `127.0.0.1:43118` setting from [browser-qa.config.json](../browser-qa.config.json). It prints a temporary API token and creates its own data/workspaces beneath `/tmp/pi-workbench-test-*`. It runs the real HTTP controller, store, and process manager, but no Scheduler or Pi/model calls. Two small local Node processes supply process history and stdout/stderr; one remains running for stop-button checks.

1. Open the printed URL using Chrome MCP in a separate browser context. Leave any real workbench tab alone. Enter the fixture token.
2. Click Goal cards, all five Goal sections, Back, and primary navigation. Verify that only one Goal panel is mounted, and that browser back/forward and reload retain the route.
3. Run the expression in [web-regression.js](web-regression.js) through Chrome MCP `evaluate_script`. It refuses other ports and checks fixture identity before writes. Its 26 assertions cover section isolation, dirty input/focus preservation during live refresh, keyboard navigation, translated document titles, stale response suppression, a simulated section failure, log stream ownership/cancellation, grouping, and System. It adds only a test feedback message and page-local draft edits. The simulated 404 is intentional.
4. In the UI, test new Goal creation, saving/editing Core Goal revisions without implicit activation, design send-disabled and interrupt behavior, all four approval choices including rejection guidance, and reading both stdout/stderr. No queued design round will call a real model in this fixture.
5. Test deletion only on the abandoned fixture Goal. Confirm that the other Goal's Managed Process remains active. Test that process's stop action; it should move to history under the same Goal.
6. Use Chrome MCP device emulation at `390x844x1,mobile,touch`, not only browser-window resize (some hosts enforce a 500px minimum window). Verify Chinese and English navigation, no document-wide horizontal overflow, usable section scrolling, dialogs and token access. Reset emulation afterward.
7. Inspect console/network errors. Reload clears the intentional failure-injection diagnostic. Take a screenshot to inspect the actual layout, not only DOM assertions.
8. Press Ctrl+C in the fixture terminal. The fixture stops its verified Managed Process, closes the controller and removes its own temporary root. Verify that root is absent and port 43118 is no longer listening. Never stop the user's 43117 service.

Also run `npm run check`, `npm run test:e2e`, and `npm run package:check`. The E2E installation/replacement test checks that the new navigation asset is available after upgrade while preserving existing Goal data, then uninstalls the isolated package and restores its Pi profile baseline.
