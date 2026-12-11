# Trailcam CLI

Build the npm tarball from a checkout with its workspace dependencies installed:

```sh
bun scripts/trailcam/pack.ts
```

The script builds the export viewer and the CLI with the Trailcam trust entry, then packs `dist/trailcam-<version>.tgz` using `trailcam.version.json`. The staging manifest exposes only the `trailcam` launcher and declares the dependencies needed by the bundle. The workspace manifest and bin map are unchanged. The archive keeps the upstream licensing, authors, contributors and third-party notices.

Packing checks the [dependency inventory and release holds](license-scan.md) before building. Prepare the verified archives with `bun scripts/trailcam/license-scan.ts --fetch --check`; the packer then works offline. A held dependency blocks the release even when CI passes. The tarball includes the complete lockfile notices alongside the CLI and native component notices.

The published manifest declares `@thesiclab/essence` as a pinned optional dependency. Publish that version of the separate package before releasing Trailcam. Its AGPL code is not copied into the Trailcam archive. First-run setup is offline; export `TRAILCAM_NO_ESSENCE=1` to leave it off.

The `extensions/item17/` directory contains the optional operator extension. Trailcam does not load it automatically. The [native Item 17 installer](https://github.com/thesiclab/trailcam/blob/main/docs/trailcam/item17.md) is a separate, explicit Linux/systemd operation. Neither first launch nor a normal npm install downloads the framework or enables system services.

Offline options:

- `--skip-export-viewer` reuses `packages/coding-agent/src/export/html/viewer.generated.json` from a successful viewer build. It still builds the CLI and requires its installed build dependencies. The manifest must match the viewer hosted for the packaged version; no placeholder is generated.
- `--from-dist` skips both builds and packs the CLI and sidecars already in `packages/coding-agent/dist/trailcam/`. Build them from the same checkout and version with `bun run gen:bundle --trailcam` in `packages/coding-agent/`; repacking does not rewrite built code. Packing itself does not contact a registry.

Install the tarball with Bun (`bun add -g ./dist/trailcam-<version>.tgz`). Dependencies must be available to the installer. Then run `trailcam --help` or run `bun scripts/trailcam/smoke.ts` in the checkout (pass a bundled `dist/cli.js` path to check that entrypoint instead).

The tarball does not publish an upstream package or include a standalone Bun executable. Upgrade an npm global installation with `trailcam update`, or install a newer local tarball. See [Releasing](releasing.md).
