import upstreamPackage from "../../package.json" with { type: "json" };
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

function upstreamTag(): unknown {
	try {
		// Bun inlines the marker into the release bundle.
		const marker: { tag?: unknown } = require("../../../../.trailcam/upstream.json");
		return marker.tag;
	} catch {
		return undefined;
	}
}

export function formatTrailcamVersion(tag: unknown = upstreamTag()): string {
	const recorded = typeof tag === "string" ? tag.replace(/^v/, "") : undefined;
	return `trailcam ${TRAILCAM_VERSION} (oh-my-pi ${isSemver(recorded) ? recorded : upstreamPackage.version})`;
}
