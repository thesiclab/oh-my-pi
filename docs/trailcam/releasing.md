# Release Trailcam

A human publishing a GitHub release approves the npm publish. Upstream sync, merges, and tags alone do not release Trailcam. The `trailcam` package uses its own version from `trailcam.version.json`; upstream `package.json` versions are not bumped for a Trailcam release.

## One-time npm setup (Dan)

1. Sign in to npmjs.com with the `thesiclab` publishing account and create or claim the **unscoped** `trailcam` package. If npm requires a first publish before the package settings are available, bootstrap the name with a non-release version such as `0.0.0` on a separate dist-tag, using your authenticated npm CLI and MFA. Do not put an npm credential in GitHub.
2. In the package's trusted publisher settings, choose **GitHub Actions**. Enter organization/user `thesiclab`, repository `trailcam`, and workflow filename `trailcam-release.yml` (no path). Leave the environment unset. See [npm trusted publishers](https://docs.npmjs.com/trusted-publishers).
3. After confirming the workflow can publish, consider setting the npm package's publishing access to disallow traditional tokens.

## Each release

1. Bump `trailcam.version.json` to the next `X.Y.Z` in a PR and merge it. Do not change upstream package versions.
2. When Dan approves, publish a GitHub release tagged `vX.Y.Z` at the merged commit. A draft does not publish to npm.
3. Check the **Publish Trailcam to npm** run. It checks the tag, installs SHA-256-verified Bun, builds and smoke-tests the CLI, bundles the npm package, then publishes publicly with OIDC and provenance. No GitHub npm secret is used.

Install with `npm install --global trailcam` and have Bun available on `PATH` (the minimum is the upstream CLI's Bun requirement). `trailcam --version` shows both the Trailcam release and the upstream build. `trailcam update` updates the npm global install when you request it; the startup notice does not install anything.
