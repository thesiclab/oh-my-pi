# Release Trailcam

Only publishing a GitHub release starts the npm publish. Merges, upstream sync, tags, and drafts alone do not. The `trailcam` npm package takes its release version from `trailcam.version.json`, independently of upstream package versions.

## One-time npm setup (Dan)

1. Sign in as the `thesiclab` publisher and claim the unscoped `trailcam` package. If npm requires a first publish before package settings are available, bootstrap a non-release version such as `0.0.0` on a separate dist-tag from your authenticated npm CLI with MFA. Do not add an npm credential to GitHub.
2. Under the package’s trusted publishers, select **GitHub Actions**: owner `thesiclab`, repository `trailcam`, workflow `trailcam-release.yml` (filename only). Leave the environment unset. The repository and package must be public for provenance. See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers).
3. After verifying the workflow can publish, consider disallowing traditional publishing tokens in npm’s package settings.

## Each release

1. Bump `trailcam.version.json` to the next stable `X.Y.Z` in a PR and merge it. Leave upstream package versions intact.
2. After Dan approves, publish the GitHub release tagged `vX.Y.Z` at the merged commit.
3. Check **Publish Trailcam to npm**. It checks the tag, verifies Bun’s release checksum, builds and runs the upstream smoke check, then publishes the same `dist/trailcam-X.Y.Z.tgz` produced by [the local packer](packaging.md), with npm OIDC and provenance.

Install with `npm install --global trailcam` and keep Bun on `PATH`. `trailcam --version` reports both versions; `trailcam update` updates the npm global installation. The daily [startup notice](network.md#daily-cli-update-notice) never installs anything.
