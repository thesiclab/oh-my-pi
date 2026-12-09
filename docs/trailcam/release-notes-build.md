# Verification limits

- The offline checkout has no installed workspace dependencies or Node/npm. The full CLI and native build, end-to-end npm package install, and interactive TUI rendering could not be verified locally. The release workflow runs the upstream build and smoke checks before publishing.
- The one-time npm package and trusted-publisher registration, GitHub Release publication, and live npm provenance exchange require the maintainer's accounts. None was attempted in this offline checkout.
