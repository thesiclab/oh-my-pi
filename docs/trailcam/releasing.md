# Release Trailcam

Only publishing a GitHub release starts the npm publish. Merges, upstream sync, tags, and drafts alone do not. The `trailcam` npm package takes its release version from `trailcam.version.json`, independently of upstream package versions.

## One-time publishing setup (Dan)

1. Sign in as the `thesiclab` publisher and claim the unscoped `trailcam` package. If npm requires a first publish before package settings are available, bootstrap a non-release version such as `0.0.0` on a separate dist-tag from your authenticated npm CLI with MFA. Do not add an npm credential to GitHub.
2. In [GitHub environment settings](https://github.com/thesiclab/trailcam/settings/environments), create or configure `npm`. Under **Deployment branches and tags**, choose **Selected branches and tags**. Add one rule: **Tag**, pattern `v*`. Leave no **Branch** rules. Do not rely on automatic environment creation: it creates an unprotected environment. See [GitHub's environment instructions](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
3. In [the package settings](https://www.npmjs.com/package/trailcam/access), configure its **GitHub Actions** trusted publisher: organization `thesiclab`, repository `trailcam`, workflow filename `trailcam-release.yml`, environment name `npm`. Allow direct `npm publish`. Replace any existing entry for this workflow that leaves the environment blank; do not keep both. The repository and package must be public for provenance. See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers).
4. Complete both settings before merging the workflow change or publishing another release. Once npm requires `npm`, jobs without that environment cannot publish. Do not add tokens to get around a mismatch. After verifying publication, consider disallowing traditional publishing tokens in npm's package settings.

## Stable releases (`latest`)

1. Bump `trailcam.version.json` to the next stable `X.Y.Z` in a PR and merge it. Leave upstream package versions intact.
2. After Dan approves, publish the GitHub release tagged `vX.Y.Z` at the merged commit. Do not mark it as a prerelease.
3. Check **Publish Trailcam to npm**. It checks the tag, verifies Bun’s release checksum, builds and runs the upstream smoke check, then publishes the same `dist/trailcam-X.Y.Z.tgz` produced by [the local packer](packaging.md), with npm OIDC and provenance.

Install with `npm install --global trailcam` and keep Bun on `PATH`. `trailcam --version` reports both versions; `trailcam update` updates the npm global installation. The daily [startup notice](network.md#daily-cli-update-notice) never installs anything.

## Nightly prereleases (`nightly`)

Publish a GitHub **prerelease** tagged `vX.Y.Z-nightly.YYYYMMDD`, using the checked-in `X.Y.Z` and the UTC date (for example, `v1.0.0-nightly.20261210`). Do not bump `trailcam.version.json`. The workflow rejects a nightly tag without the prerelease flag, or a stable tag with it.

Nightlies use the same verified Bun build, smoke check, license gate, and npm provenance as stable releases. Only the packed npm version and the npm dist-tag differ. To pack a nightly locally, set `TRAILCAM_PACK_VERSION` to the full version without the leading `v` when running the [packer](packaging.md).

Install or update the nightly with `npm install -g trailcam@nightly`. To switch back, run `npm install -g trailcam@latest`. Publishing a nightly does not move `latest`.
