import { version } from "../../../../trailcam.version.json" with { type: "json" };
import { version as upstreamPackageVersion } from "../../package.json" with { type: "json" };

export const TRAILCAM_VERSION = version;

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function isSemver(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const match = SEMVER.exec(value);
	return match?.[0] === value && !match[4]?.split(".").some(part => /^0\d+$/.test(part));
}

function recordedUpstreamTag(): unknown {
	try {
		// Optional in source checkouts; Bun inlines the marker when building the release.
		const marker: { tag?: unknown } = require("../../../../.trailcam/upstream.json");
		return marker.tag;
	} catch {
		return undefined;
	}
}

export function formatTrailcamVersion(tag: unknown = recordedUpstreamTag()): string {
	const recorded = typeof tag === "string" ? tag.replace(/^v/, "") : undefined;
	return `trailcam ${TRAILCAM_VERSION} (oh-my-pi ${isSemver(recorded) ? recorded : upstreamPackageVersion})`;
}
