import trailcam from "../../../../trailcam.version.json" with { type: "json" };

export const TRAILCAM_PACKAGE = "@thesiclab/trailcam";
export const TRAILCAM_VERSION = trailcam.version;

const SEMVER =
	/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function isSemver(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const match = SEMVER.exec(value);
	return match?.[0] === value && !match[1]?.split(".").some(part => /^0\d+$/.test(part));
}

export function formatTrailcamVersion(): string {
	return `trailcam ${TRAILCAM_VERSION}`;
}
