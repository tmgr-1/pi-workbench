# Chrome MCP frontend QA

English | [简体中文](README.zh-CN.md)

[中文工作台导航](../../docs/user-guide.zh-CN.md#工作台导航) · [Workbench navigation](../../docs/user-guide.md#workbench-navigation)

Use this isolated fixture for actual Chrome MCP interaction, not a production Goal:

```bash
node test/manual/web-fixture.mjs
```

The fixture reads the fixed `127.0.0.1:43118` setting from [browser-qa.config.json](../browser-qa.config.json). It prints a temporary API token and creates its own data/workspaces beneath `/tmp/pi-workbench-test-*`. It runs the real HTTP controller, store, and process manager, but no Scheduler or Pi/model calls. Two small local Node processes supply process history and stdout/stderr; one remains running for stop-button checks. Each of the two working Goals has four pending requests and one synthetic expired historical record; current human requests do not expire.

1. Open the printed URL using Chrome MCP in a separate browser context. Leave any real workbench tab alone. Enter the fixture token.
2. Click Goal cards, all six Goal sections, Back, and primary navigation. Verify that only one Goal panel is mounted, browser back/forward and reload retain the route, and Goal metadata stays above the left sidebar rather than above the right panel. Section 02 must contain only the selected Goal's approvals. The System badge/overview supplies aggregate counts and links into individual Goals, not global decision buttons.
3. Run the expression in [web-regression.js](web-regression.js) through Chrome MCP `evaluate_script`. It refuses other ports and checks fixture identity before writes. Assertions cover section isolation, dirty input/focus preservation during live refresh, keyboard navigation, translated document titles, stale responses, a simulated section failure, log stream ownership/cancellation, Goal-scoped approvals even with an injected mixed response, expired-history disclosure, rejection-dialog ownership, the System summary, legacy bookmarks, and three themes without draft replacement. Every section also checks for document-wide horizontal overflow against the layout viewport (mobile `innerWidth` can itself grow with overflowing content). Run it on a fresh fixture before manual approval decisions, at both desktop and mobile widths. It adds only a test feedback message and page-local draft edits. The simulated 404 is intentional.
4. In the UI, test new Goal creation, saving/editing Core Goal revisions without implicit activation, design send-disabled and interrupt behavior, all four approval choices including rejection guidance, and reading both stdout/stderr. After a decision, verify that only its owning Goal changes and that its section badge, the System badge and overview all update. No queued design round will call a real model in this fixture.
5. Test deletion only on the abandoned fixture Goal. Confirm that the other Goal's Managed Process remains active. Test that process's stop action; it should move to history under the same Goal.
6. Select Light, Dark and System; emulate both OS color schemes. Explicit choices must override the OS, while System must react without reloading. Verify reload persistence and same-origin tab synchronization. Inspect editors, approval cards, logs and dialogs in both palettes. Use Chrome MCP device emulation at `390x844x1,mobile,touch`, not only browser-window resize (some hosts enforce a 500px minimum window); also check an intermediate desktop width. Verify Chinese and English navigation, no document-wide horizontal overflow, usable section scrolling, dialogs and token access. Both header menus must fit within the viewport and support touch/click without hover; controls have 44px touch targets. Reset emulation afterward.
7. Inspect console/network errors. Reload clears the intentional failure-injection diagnostic. Take a screenshot to inspect the actual layout, not only DOM assertions.
8. Press Ctrl+C in the fixture terminal. The fixture stops its verified Managed Process, closes the controller and removes its own temporary root. Verify that root is absent and port 43118 is no longer listening. Never stop the user's 43117 service.

For the header, actually hover and click both circular icon menus. Check matching pill heights, moving from trigger to options without premature dismissal, pinning a hovered menu with one click, outside-click/Escape dismissal, the current-choice check, persistence, and retained SVG icons after translation. Exercise ArrowUp/Down, Home/End, Enter/Space, Tab/Shift+Tab and Escape; focus must not be trapped, and hover must not steal editor focus.

Also run `npm run check`, `npm run test:e2e`, and `npm run package:check`. The E2E installation/replacement test checks that the six-section navigation, Goal-scoped approval entry, theme assets, and custom menu module/markup are available after upgrade while preserving existing Goal data, then uninstalls the isolated package and restores its Pi profile baseline.
