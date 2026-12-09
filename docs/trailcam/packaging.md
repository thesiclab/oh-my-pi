# Trailcam CLI

Build the npm tarball from a checkout with its workspace dependencies installed:

```sh
bun scripts/trailcam/pack.ts
```

The script runs the upstream export-viewer and CLI bundle builds, then packs the bundled CLI as `dist/trailcam-<version>.tgz`. The staging manifest exposes only the `trailcam` launcher, not the upstream SDK entrypoints. The workspace manifest and bin map are unchanged. The tarball carries the upstream license, authors, contributors and third-party notices.

Offline options:

- `--skip-export-viewer` reuses `packages/coding-agent/src/export/html/viewer.generated.json` from a successful viewer build. It still builds the CLI and requires its installed build dependencies. The manifest must match the viewer hosted for the packaged version; no placeholder is generated.
- `--from-dist` skips both builds and repacks an existing `packages/coding-agent/dist/cli.js` and its sidecars. Build that payload from the same checkout and version; the script does not turn an upstream bundle into Trailcam. Packing itself does not contact a registry.

Install the tarball with Bun (`bun add -g ./dist/trailcam-<version>.tgz`). Dependencies must be available to the installer. Then run `trailcam --help` or run `bun scripts/trailcam/smoke.ts` in the checkout (pass a bundled `dist/cli.js` path to check that entrypoint instead).

The fork's npm tarball does not change upstream update feeds or publish a standalone executable. Upgrade Trailcam by installing a newer Trailcam tarball; don't use the upstream self-updater for this package.
