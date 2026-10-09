# Third-Party Notices

English | [简体中文](THIRD_PARTY_NOTICES.zh-CN.md) · [Documentation](docs/README.md)

## Project license

Pi Workbench's own code and documentation are provided under the [MIT License](LICENSE). This does not change the licenses of third-party software used with it.

## External components

Pi Workbench contains no bundled runtime npm dependencies.

It integrates with, or invokes when installed:

- `@earendil-works/pi-coding-agent` as an optional peer dependency;
- `typebox` as an optional peer dependency used by the Pi Extension API environment;
- Node.js;
- npm;
- bubblewrap (`bwrap`);
- Linux `prlimit` and `/proc` interfaces;
- Google Chrome or Chromium when browser automation is enabled;
- Git for recording Direction base commits and controlled remote operations.

These components are not redistributed by the Pi Workbench package. They remain subject to their own licenses and installation terms. Supported versions are recorded in the [installation guide](docs/installation.md) and [package metadata](package.json).

## Dependency inventory

Generate the package dependency inventory with:

```bash
npm run sbom
```

When adding or redistributing third-party material, preserve its applicable copyright notices, licenses and attribution requirements, and update this file.
