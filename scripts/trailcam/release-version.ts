import { isSemver, TRAILCAM_VERSION } from "../../packages/coding-agent/src/trailcam/version.ts";

/** Only the checked-in stable version and its dated nightlies can be packed. */
export function releaseChannel(version: string): "latest" | "nightly" {
	if (!isSemver(TRAILCAM_VERSION) || /[-+]/.test(TRAILCAM_VERSION)) {
		throw new Error("trailcam.version.json must contain a stable X.Y.Z version");
	}
	if (version === TRAILCAM_VERSION) return "latest";
	const prefix = `${TRAILCAM_VERSION}-nightly.`;
	if (version.startsWith(prefix)) {
		const match = /^([1-9]\d{3})(\d{2})(\d{2})$/.exec(version.slice(prefix.length));
		if (match) {
			const iso = `${match[1]}-${match[2]}-${match[3]}T00:00:00.000Z`;
			if (new Date(iso).toJSON() === iso) return "nightly";
		}
	}
	throw new Error(`Expected ${TRAILCAM_VERSION} or ${prefix}YYYYMMDD, got ${version}`);
}

if (import.meta.main) {
	const tag = process.env.GITHUB_REF_NAME;
	if (!tag?.startsWith("v")) throw new Error("Release tag must start with v");
	const version = tag.slice(1);
	const channel = releaseChannel(version);
	if (process.env.PRERELEASE !== String(channel === "nightly")) {
		throw new Error("Only nightly tags must be marked as GitHub prereleases");
	}
	console.log(`TRAILCAM_PACK_VERSION=${version}\nNPM_DIST_TAG=${channel}\nTRAILCAM_TARBALL=dist/trailcam-${version}.tgz`);
}
