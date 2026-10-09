# Contributing

English | [简体中文](CONTRIBUTING.zh-CN.md) · [Documentation](docs/README.md)

Issues and pull requests are welcome. Read the [user guide](docs/user-guide.md) and [known limitations](docs/known-limitations.md) first to check the intended behavior.

## Reporting an issue

Include:

- the problem, expected result, and actual result;
- minimal reproduction steps using non-private example data;
- `pi-work --version`, your operating system, and relevant component versions;
- sanitized errors and logs. Export configuration with `pi-work config effective --redact`, then check it manually before sharing.

Keep API Tokens, model credentials, complete Sessions, personal Pi profiles, and private workspaces out of reports. Follow [SECURITY.md](SECURITY.md) for vulnerabilities and keep exploit details private.

## Development environment

See the [installation requirements](docs/installation.md#prerequisites) for the supported toolchain. From the repository root:

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm run package:check
```

Read [development and testing](docs/development.md) for the architecture, test types, and E2E isolation requirements. Tests must use isolated profiles and workspaces.

## Pull requests

1. Keep the change focused and explain the problem, resulting behavior, and validation.
2. Update relevant tests, user documentation, configuration examples, or API definitions when behavior changes.
3. Permission, installation, removal, PID, path, and network changes need negative tests and isolated E2E validation.
4. Run `npm run check`, `npm run package:check`, and `git diff --check` before submission.
5. Exclude generated `dist/`, temporary test directories, logs, credentials, and personal data.

`design/` contains the frozen original design, protected by `design/MANIFEST.sha256`. Describe implementation changes in the current documentation rather than rewriting the historical design.

## Documentation conventions

- Keep `README.md` in English and `README.zh-CN.md` in Simplified Chinese. The README explains the purpose, installation, and basic workflow and links to detailed guides; release version numbers belong in release documentation.
- Keep English `.md` documents paired with `.zh-CN.md` translations and include a language switch on each page. Update both languages when behavior changes.
- Keep command names, configuration keys, state codes, and API fields identical across languages. Maintain local links and heading anchors when renaming sections.
- Put compatible versions and environment requirements in the installation guide, and release changes in the [changelog](CHANGELOG.md).
- Preserve the complete command reference and tutorial in both user guides, with copyable examples and GitHub-compatible Markdown links.
- Preserve licenses and attribution when adding or distributing third-party material, and update [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Project code and documentation use the [MIT License](LICENSE).
