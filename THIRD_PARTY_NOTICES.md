# Third-Party Notices

Pi Workbench 0.3 contains no bundled runtime npm dependencies.

It integrates with, or invokes when installed:

- `@earendil-works/pi-coding-agent` version `0.85.1` as an optional peer dependency;
- `typebox` version `1.3.7` as an optional peer dependency used by the Pi Extension API environment;
- Node.js 24;
- npm;
- bubblewrap (`bwrap`);
- Linux `prlimit` and `/proc` interfaces;
- Google Chrome or Chromium when browser automation is enabled;
- Git for recording a Direction base commit when the workspace is a repository.

These components are not redistributed by the Pi Workbench package. They remain subject to their own licenses and installation terms. Generate the package dependency inventory with:

```bash
npm run sbom
```

The repository's own package is currently marked `UNLICENSED`; no redistribution license is granted.
