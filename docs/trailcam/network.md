# Trailcam network defaults

Trailcam does not check for OMP releases, upload Auto QA reports, or query the Stencil model catalog on a default launch. It uses the bundled model catalog and retains provider-specific discovery and inference for configured providers. It is not an offline sandbox: imported config, project config, extensions, or an explicit command can request network access.

| Upstream service or feature | Trailcam default |
| --- | --- |
| OMP update: npm metadata for `@oh-my-pi/pi-coding-agent` and its successors, `build.stencil.so`, and the `omp.sh` installer | Self-update and startup update checks are disabled, including if an imported config enabled them. `trailcam update` (also `--check`) prints `update with: npm i -g trailcam`. `update --plugins` still explicitly updates configured plugins. |
| Auto QA: `https://qa.omp.sh/v1/grievances` | Off; there is no default endpoint. Enable `dev.autoqa` (or `PI_AUTO_QA=1`), configure `dev.autoqaPush.endpoint` (or `PI_AUTO_QA_PUSH_URL`), and grant consent. `PI_AUTO_QA_PUSH=1` remains the headless consent override; it doesn't supply an endpoint. |
| Remote model catalog: `https://catalog.stencil.so/models.json.zstd` | Off in the CLI. To use a remote catalog, explicitly set `PI_MODELS_CATALOG_URL` to a compatible JSON or zstd URL before launch. A blank value disables it. |
| OpenTelemetry OTLP | Off, no collector configured by Trailcam. Enable `telemetry.otlpExportEnabled` and supply your own `OTEL_*` endpoints to export. |
| Plugin marketplace refresh | Off on startup. Explicit marketplace/plugin commands and `marketplace.autoUpdate` can contact configured registries. |
| Stencil Spotlight (`cloud.stencil.so`), Stencil auth/inference (`auth.stencil.so`, `api.stencil.so`) | Spotlight is an opt-in experiment or explicit `spot` command. Stencil auth and inference require credentials and provider use. |
| Collab/share (`my.omp.sh`), streaming/clips (`live.omp.sh`), Skillshare (`skills.omp.sh`) | Explicit features, or enabled by user configuration. Collab auto-start is off by default. |
| `build.stencil.so` / `stencil.so` assets | An explicitly requested upstream-dependent asset install can download a build. Opening an explicitly generated HTML export may fetch its viewer or rendering assets in the browser. |

The `omp.sh` documentation, schema IDs, and provider attribution headers are not automatic requests to `omp.sh`. There is no Trailcam telemetry endpoint.
