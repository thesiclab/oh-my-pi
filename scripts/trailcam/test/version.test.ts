import { expect, test } from "bun:test";
import { tag } from "../../../.trailcam/upstream.json" with { type: "json" };
import { version as upstreamPackageVersion } from "../../../packages/coding-agent/package.json" with { type: "json" };
import { formatTrailcamVersion } from "../../../packages/coding-agent/src/trailcam/version";
import { version } from "../../../trailcam.version.json" with { type: "json" };

test("reports both versions in the public CLI format", () => {
	expect(formatTrailcamVersion()).toBe(`trailcam ${version} (oh-my-pi ${tag.slice(1)})`);
});

test("preserves the recorded upstream version even when it differs from the workspace", () => {
	expect(formatTrailcamVersion("v42.17.3-rc.1")).toBe(`trailcam ${version} (oh-my-pi 42.17.3-rc.1)`);
});

test("falls back to the upstream package version if the marker has no usable tag", () => {
	expect(formatTrailcamVersion(null)).toBe(`trailcam ${version} (oh-my-pi ${upstreamPackageVersion})`);
});
