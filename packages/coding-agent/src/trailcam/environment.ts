import * as path from "node:path";

export const TRAILCAM_HOME = ".trailcam";
export const UPDATE_MESSAGE = "Self-update is disabled; update with: npm i -g trailcam";

// cli.ts imports this first, before dependencies can snapshot the home.
// The build scripts define PI_BUNDLED/PI_COMPILED for their entry graphs.
// Importing source runCli as a library does not change the environment.
export const isTrailcamEntry =
	process.env.PI_BUNDLED === "true" ||
	process.env.PI_COMPILED === "true" ||
	Bun.main === path.resolve(import.meta.dir, "../cli.ts") ||
	Bun.main === path.resolve(import.meta.dir, "../trailcam-entry.ts");

if (isTrailcamEntry) {
	process.env.PI_CONFIG_DIR ??= TRAILCAM_HOME;
	process.env.PI_XDG_APP_NAME = "trailcam";
	process.env.PI_MODELS_CATALOG_URL ??= "";
}
